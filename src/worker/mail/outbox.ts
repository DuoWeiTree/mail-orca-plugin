// 发信。只有界面能叫到这里；AI 的命令入口（agent/commands.ts）拿不到它。
// 先把整封信写成一个文件，再从文件边读边发、边读边存「已发送」，所以多大的附件都不进内存。
import { createReadStream, createWriteStream } from 'node:fs'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Fail, SavedAccount, Sent } from '../../protocol.ts'
import { isAddress } from '../config.ts'
import { MailError, toFail } from '../fail.ts'
import { describeError, type Log } from '../log.ts'
import type { Store } from '../store.ts'
import type { Times } from '../times.ts'
import { appendStream } from './append.ts'
import type { Connect } from './connect.ts'
import { attachedOf, list, revOf, type DraftRow, type Drafts } from './drafts.ts'
import type { Files } from './files.ts'
import { usesOf } from './folders.ts'
import { mailLib, type SendInfo, type Smtp } from './lib.ts'
import { messageId } from './people.ts'
import type { Sessions } from './sessions.ts'
import { collect } from './sync.ts'

const TOTAL = 25 * 1024 * 1024
/** 在「已发送」里往回看这么多封，找服务器自己存的那份。有的服务器按编号搜不准，所以直接看信头。 */
const LOOK_BACK = 30
type SentRow = { draft: string; account: string; at: number; msgid: string; tos: string; subject: string; rejected: string; copy: Sent['copy']; tries: number; bccs: string }
export type Phase = 'sending' | 'sent' | 'failed' | 'unsure' | 'partly'

export type Outbox = ReturnType<typeof createOutbox>
export function createOutbox(d: {
  log: Log; times: Times; store: Store; dir: string; drafts: Drafts; files: Files; sessions: Sessions; connect: Connect
  account: (id: string) => SavedAccount | null; password: (id: string) => Promise<string | null>
  /** 「已发送」里多了一封：去收一下。 */
  onCopied: (account: string) => void; onChange: () => void
}) {
  const { log, times, store, drafts } = d
  const queue = new Map<string, Promise<void>>()
  const open = new Set<Smtp>()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  let stopped = false
  let copying: Promise<void> = Promise.resolve()
  /** 正在发的那份；发出后改名成 kept，等着补存「已发送」。 */
  const spool = (id: string) => path.join(d.dir, `${id}.new`)
  const kept = (id: string) => path.join(d.dir, `${id}.eml`)
  const later = (ms: number, job: () => void) => { const t = setTimeout(() => { timers.delete(t); job() }, ms); timers.add(t) }
  const mark = (id: string, phase: string, fail: Fail | null, rejected: string[] = [], stage = '') => { store.run('UPDATE draft SET phase=?, fail=?, rejected=?, stage=? WHERE id=?', phase, fail ? JSON.stringify(fail) : '', JSON.stringify(rejected), stage, id); d.onChange() }

  /** 发之前的检查，不对就抛，什么都没发生。 */
  const check = async (r: DraftRow): Promise<{ me: SavedAccount; to: string[] }> => {
    const me = d.account(r.account)
    if (!me) throw new MailError('not-found', 'ACCOUNT', '没有这个邮箱')
    // 已经收下的人不再发一遍：只有一部分人没收下时，重发只给剩下的
    const done = list(store.get<{ tos: string }>('SELECT tos FROM sent WHERE draft=?', r.id)?.tos ?? '[]')
    const to = [...new Set([...list(r.tos), ...list(r.ccs), ...list(r.bccs)])].filter((a) => !done.includes(a))
    if (to.length === 0) throw new MailError('bad-input', 'NO_TO', '还没有收件人')
    if (!to.every(isAddress)) throw new MailError('bad-input', 'TO', '有收件人的地址写得不对')
    let total = 0
    for (const f of attachedOf(r)) {
      total += f.size
      if (!f.path) continue
      const s = await fs.promises.stat(f.path).catch((e: unknown) => { throw new MailError('bad-input', 'FILE_GONE', '附件找不到了', e) })
      if (s.size !== f.size || s.mtimeMs !== f.mtime) throw new MailError('bad-input', 'FILE_GONE', '附件的内容变了')
    }
    if (total > TOTAL) throw new MailError('too-big', 'FILES', '附件合计超过 25 MB')
    if ((await d.password(me.id)) === null) throw new MailError('no-password', 'NO_PASSWORD', '本机没有存密码')
    return { me, to }
  }
  /** 把整封信写成文件。原信里的附件先取下来。 */
  const write = async (r: DraftRow, me: SavedAccount): Promise<number> => {
    const { MailComposer } = await mailLib()
    await fs.promises.mkdir(d.dir, { recursive: true, mode: 0o700 })
    const temp: string[] = []
    try {
      const attachments = []
      for (const f of attachedOf(r)) {
        let at = f.path
        if (!at) {
          const mail = store.mail(f.mail ?? '')
          if (!mail) throw new MailError('not-found', 'MAIL', '原信已经不在了，附件取不到')
          at = path.join(d.dir, `${r.id}.${temp.length}.part`)
          temp.push(at)
          await d.files.fetchTo(at, { mail, part: f.part!, lane: 'copy' })
        }
        const from = at
        attachments.push({ filename: f.name, content: Readable.from((async function* () { yield* createReadStream(from) })()) }) // 轮到它时才打开
      }
      const mail = new MailComposer({
        from: me.sender ? { name: me.sender, address: me.addr } : me.addr, to: list(r.tos), cc: list(r.ccs), subject: r.subject, text: r.text, messageId: r.msgid, date: new Date(),
        ...(r.irt ? { inReplyTo: r.irt, references: r.refs.split(' ').filter(Boolean) } : {}), attachments, newline: 'windows', disableUrlAccess: true, disableFileAccess: true
      })
      await pipeline(mail.compile().createReadStream(), createWriteStream(spool(r.id), { mode: 0o600 }))
      return (await fs.promises.stat(spool(r.id))).size
    } finally {
      for (const t of temp) await fs.promises.rm(t, { force: true }).catch((e: unknown) => log.warn('outbox.temp_left', { error: describeError(e) }))
    }
  }

  const deliver = async (id: string, me: SavedAccount, to: string[], again: boolean): Promise<void> => {
    const r = drafts.get(id)
    const started = Date.now()
    const about = () => ({ draft: id, account: me.id, host: me.smtp.host, port: me.smtp.port, to: to.length, again, ms: Date.now() - started })
    let x: Smtp | undefined
    let given = 0
    /** 内容全部交出去了。这以后没等到回答，就说不准对方收没收到。 */
    let handed = false
    let accepted = false
    try {
      const size = await write(r, me)
      if (stopped) throw new MailError('local', 'STOPPED', '插件停下了')
      const password = await d.password(me.id)
      if (password === null) throw new MailError('no-password', 'NO_PASSWORD', '本机没有存密码')
      x = await d.connect.smtp(me, password, '发信')
      open.add(x)
      const smtp = x
      const info = await new Promise<SendInfo>((ok, no) => {
        smtp.on('error', no)
        smtp.once('end', () => no(new MailError('network', 'ECONNECTION', '服务器断开了连接')))
        const body = Readable.from((async function* () {
          store.run(`UPDATE draft SET stage='data' WHERE id=?`, id) // 先记下「开始交内容了」：这时被强行关掉，重开后就是「不确定」
          for await (const chunk of createReadStream(spool(id))) { yield chunk as Buffer; given += (chunk as Buffer).length }
          handed = true
        })())
        smtp.send({ from: me.addr, to, size }, body, (e, done) => (e || !done ? no(e ?? new Error('没有结果')) : ok(done)))
      })
      const rejected = info.rejected ?? []
      const before = store.get<SentRow>('SELECT * FROM sent WHERE draft=?', id)
      accepted = true
      if (!before) fs.renameSync(spool(id), kept(id))
      log.info('send.accepted', { ...about(), bytes: size, accepted: info.accepted.length, rejected: rejected.length, said: info.response.slice(0, 200) })
      store.together(() => {
        const took = to.filter((a) => !rejected.includes(a))
        if (before) store.run('UPDATE sent SET at=?, tos=?, rejected=? WHERE draft=?', Date.now(), JSON.stringify([...list(before.tos), ...took]), JSON.stringify(rejected), id)
        else store.run('INSERT INTO sent VALUES(?,?,?,?,?,?,?,?,?,?)', id, me.id, Date.now(), r.msgid, JSON.stringify(took), r.subject, JSON.stringify(rejected), 'pending', 0, r.bccs)
        if (rejected.length > 0) mark(id, 'partly', { kind: 'rejected', side: 'smtp', code: 'PARTLY' }, rejected)
        else store.run('DELETE FROM draft WHERE id=?', id)
      })
      if (rejected.length === 0) fs.rmSync(drafts.folder(id), { recursive: true, force: true })
      if (!before) copyLater(id, 0)
    } catch (e) {
      const fail = toFail(e, 'smtp')
      const answered = describeError(e).said?.responseCode !== undefined
      const unsure = (handed && !answered) || accepted // accepted：服务器收了，但本机没记下来
      log.error('send.failed', { ...about(), bytesGiven: given, kind: fail.kind, code: fail.code, then: unsure ? '不确定有没有发出，不自动重发' : '没有发出，留在草稿里', error: describeError(e) })
      mark(id, unsure ? 'unsure' : list(r.rejected).length > 0 ? 'partly' : 'failed', fail, list(r.rejected))
    } finally {
      fs.rmSync(spool(id), { force: true })
      if (x) { open.delete(x); x.on('error', () => {}); try { x.quit() } catch (e) { log.warn('smtp.quit_failed', { error: describeError(e) }); x.close() } }
      d.onChange()
    }
  }

  // ---------- 已发送 ----------
  const settle = (id: string, copy: Sent['copy']) => {
    store.run('UPDATE sent SET copy=? WHERE draft=?', copy, id)
    fs.rmSync(kept(id), { force: true })
    d.onChange()
  }
  /** 看服务器自己存了没有；看够几次还没有，才补一份。 */
  const copy = async (id: string, look: number): Promise<void> => {
    const s = store.get<SentRow>(`SELECT * FROM sent WHERE draft=? AND copy='pending'`, id)
    const me = s && d.account(s.account)
    if (!s || !me || stopped) return
    const started = Date.now()
    const last = look >= times.sentLook.length - 1
    try {
      const end = await d.sessions.run(me.id, 'copy', '看「已发送」', async (x): Promise<Sent['copy']> => {
        const folder = usesOf(await x.list(), me.sentFolder).get('sent')
        if (!folder) return 'no-folder'
        const box = await x.mailboxOpen(folder, { readOnly: true })
        if (box.exists > 0) for (const m of await collect(x.fetch(`${Math.max(1, box.exists - LOOK_BACK + 1)}:*`, { uid: true, envelope: true }))) if (messageId(m.envelope?.messageId) === s.msgid) return 'server'
        if (!last) return 'pending'
        const file = kept(id)
        if (!fs.existsSync(file)) { log.error('sent.spool_gone', { draft: id }); return 'failed' }
        // 密送的人只写在自己留的这份里，发出去的那份没有
        const bccs = list(s.bccs)
        const head = Buffer.from(bccs.length > 0 ? `Bcc: ${bccs.join(', ')}\r\n` : '')
        await appendStream(x, folder, ['\\Seen'], head.length + fs.statSync(file).size, () => Readable.from((async function* () { if (head.length > 0) yield head; yield* createReadStream(file) })()))
        return 'saved'
      })
      log[end === 'failed' || end === 'no-folder' ? 'warn' : 'info']('sent.copy', { draft: id, account: me.id, look, result: end, ms: Date.now() - started })
      if (end === 'pending') return copyLater(id, look + 1)
      settle(id, end)
      if (end === 'server' || end === 'saved') d.onCopied(me.id)
    } catch (e) {
      const fail = toFail(e, 'imap')
      const wait = times.copyRetry[s.tries]
      log[wait === undefined ? 'error' : 'warn']('sent.copy_failed', { draft: id, account: me.id, tries: s.tries + 1, kind: fail.kind, code: fail.code, then: wait === undefined ? '不再补存；信已经发出' : `${wait} 毫秒后再看`, ms: Date.now() - started, error: describeError(e) })
      if (stopped) return
      if (wait === undefined) return settle(id, 'failed')
      store.run('UPDATE sent SET tries=tries+1 WHERE draft=?', id)
      later(wait, () => enqueue(id, times.sentLook.length - 1)) // 重来时还是先看有没有，不会存两份
    }
  }
  const enqueue = (id: string, look: number) => { copying = copying.then(() => copy(id, look)).catch((e: unknown) => log.error('sent.copy_crashed', { error: describeError(e) })) } // 一次只补一封
  const copyLater = (id: string, look: number) => later((times.sentLook[look] ?? 0) - (look > 0 ? times.sentLook[look - 1] ?? 0 : 0), () => enqueue(id, look))

  return {
    /** 启动时：上次关掉的时候正在发的，按发到哪一步算「没发出」或「不确定」。 */
    start() {
      for (const r of store.all<DraftRow>(`SELECT * FROM draft WHERE phase='sending'`)) {
        const unsure = r.stage === 'data'
        log.warn('send.interrupted', { draft: r.id, account: r.account, stage: r.stage, then: unsure ? '不确定有没有发出' : '没有发出' })
        mark(r.id, unsure ? 'unsure' : list(r.rejected).length > 0 ? 'partly' : 'failed', { kind: 'network', side: 'smtp', code: 'INTERRUPTED' }, list(r.rejected))
      }
      const waiting = store.all<{ draft: string }>(`SELECT draft FROM sent WHERE copy='pending'`)
      for (const { draft } of waiting) copyLater(draft, 0)
      // 没人要的临时文件
      try {
        const keep = new Set(waiting.map((w) => `${w.draft}.eml`))
        for (const f of fs.existsSync(d.dir) ? fs.readdirSync(d.dir) : []) if (!keep.has(f)) fs.rmSync(path.join(d.dir, f), { force: true })
      } catch (e) {
        log.warn('outbox.sweep_failed', { error: describeError(e) })
      }
    },
    /** 检查通过就开始发，马上返回；结果看草稿和发送记录。同一份草稿点几次都只发一次。 */
    async send(id: string, rev: string, again = false): Promise<{ phase: Phase }> {
      const before = drafts.row(id)
      if (!before) {
        if (store.get('SELECT 1 x FROM sent WHERE draft=?', id)) { log.info('send.twice', { draft: id, then: '已经发出了，不再发' }); return { phase: 'sent' } }
        throw new MailError('not-found', 'DRAFT', '草稿已经不在了')
      }
      if (before.phase === 'sending') { log.info('send.twice', { draft: id, then: '正在发，不再发' }); return { phase: 'sending' } }
      /** 人看的是哪一版，就只发那一版。AI 可能在人看过以后换掉了内容或收件人。 */
      const same = (r: DraftRow | null) => {
        if (r && revOf(r) === rev) return
        log.warn('send.changed', { draft: id, ai: before.ai !== '', then: '内容和人看到的不一样，不发，请人重看' })
        throw new MailError('bad-input', 'CHANGED', '草稿的内容变了')
      }
      if (typeof rev !== 'string' || rev === '') { log.warn('send.no_rev', { draft: id, then: '不发。调用时没说明人看到的是哪一版' }); throw new MailError('bad-input', 'NO_REV', '没有说明人看到的是哪一版') }
      same(before)
      if (before.phase === 'unsure' && !again) throw new MailError('bad-input', 'DOUBT', '上次不确定有没有发出')
      const { me, to } = await check(before)
      same(drafts.row(id)) // 检查附件和密码要等一会儿，这期间内容可能又变了
      // 也可能又点了一次，所以在这里抢着改状态，抢到的才发
      if (store.run(`UPDATE draft SET phase='sending', stage='', fail='' WHERE id=? AND phase=?`, id, before.phase) !== 1) return { phase: 'sending' }
      log.info('send.start', { draft: id, account: me.id, to: to.length, files: attachedOf(before).length, was: before.phase || null })
      const job = (queue.get(me.id) ?? Promise.resolve()).then(() => deliver(id, me, to, before.phase !== '')).catch((e: unknown) => { log.error('send.crashed', { draft: id, error: describeError(e) }); mark(id, 'unsure', { kind: 'unknown', side: 'smtp', code: 'CRASHED' }) })
      queue.set(me.id, job)
      d.onChange()
      return { phase: 'sending' }
    },
    recent: (): Sent[] => store.all<SentRow>('SELECT * FROM sent ORDER BY at DESC LIMIT 20').map((s) => ({ draft: s.draft, account: s.account, at: s.at, to: list(s.tos), subject: s.subject, rejected: list(s.rejected), copy: s.copy })),
    stop() {
      stopped = true
      for (const t of timers) clearTimeout(t)
      for (const x of open) x.close()
    }
  }
}
