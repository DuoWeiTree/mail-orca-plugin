// 草稿：人写的和 AI 写的都存本机。这里没有「发送」。
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Draft, DraftInput, Fail, Person, SavedAccount } from '../../protocol.ts'
import { isAddress } from '../config.ts'
import { MailError } from '../fail.ts'
import type { Log } from '../log.ts'
import { filesOf, people, type MailRow, type Store } from '../store.ts'
import { oneLine } from './decode.ts'
import { joined, lang, t } from '../../ui/lang.js'
import { withPerson, wroteTo } from './people.ts'

/** 附件：电脑上的文件（path），或者原信里的（mail + part），发送时再取。 */
export type Attached = { id: string; name: string; size: number; path?: string; mtime?: number; mail?: string; part?: string }
export type DraftRow = {
  id: string; account: string; ai: string; touched: number; replyTo: string; conv: string; tos: string; ccs: string; bccs: string; subject: string; text: string; files: string; at: number
  msgid: string; irt: string; refs: string; phase: string; /** 发到哪一步了：data 表示内容已经开始交出去。 */ stage: string; fail: string; rejected: string
}
const COLUMNS = ['id', 'account', 'ai', 'touched', 'replyTo', 'conv', 'tos', 'ccs', 'bccs', 'subject', 'text', 'files', 'at', 'msgid', 'irt', 'refs', 'phase', 'stage', 'fail', 'rejected'] as const
const AI_LIMIT = 50
const TEXT_LIMIT = 512 * 1024
/** 一次回答最多 1 MB，草稿列表留一点余地。 */
const LIST_LIMIT = 900_000
const DROP_LIMIT = 20 * 1024 * 1024

const addresses = (list: string[]) => [...new Map(list.map((s) => { const t = oneLine(String(s)); return (/<([^<>]+)>\s*$/.exec(t)?.[1] ?? t).trim() }).filter(Boolean).map((a) => [a.toLowerCase(), a])).values()]
export const attachedOf = (d: Pick<DraftRow, 'files'>) => JSON.parse(d.files) as Attached[]
export const list = (json: string) => JSON.parse(json) as string[]

/** 发出去的内容只要变一点，这个就变。 */
export const revOf = (r: DraftRow) => createHash('sha256').update(JSON.stringify([r.account, r.tos, r.ccs, r.bccs, r.subject, r.text, r.files, r.irt])).digest('hex').slice(0, 16)

type Seen = { id: string; was: Draft | null }
export type Drafts = ReturnType<typeof createDrafts>
export function createDrafts(d: { log: Log; store: Store; dir: string; accounts: () => SavedAccount[]; onChange: () => void }) {
  const { log, store } = d
  const put = (r: DraftRow) => { store.run(`INSERT OR REPLACE INTO draft(${COLUMNS.join(',')}) VALUES(${COLUMNS.map(() => '?').join(',')})`, ...COLUMNS.map((c) => r[c])); d.onChange() }
  const row = (id: string) => store.get<DraftRow>('SELECT * FROM draft WHERE id=?', id)
  const get = (id: string): DraftRow => { const r = row(id); if (!r) throw new MailError('not-found', 'DRAFT', '草稿已经不在了'); return r }
  const owner = (id: string): SavedAccount => { const a = d.accounts().find((x) => x.id === id); if (!a) throw new MailError('not-found', 'ACCOUNT', '没有这个邮箱'); return a }
  const mailOf = (id: string): MailRow => { const m = store.mail(id); if (!m) throw new MailError('not-found', 'MAIL', '没有这封信'); return m }
  const folder = (id: string) => path.join(d.dir, id)
  const staged = new Map<string, string[]>()
  /** 人自己改出来的这一版，当然是看过的。 */
  const mine = (r: DraftRow) => { if (r.ai) store.putNote(`seen:${r.id}`, JSON.stringify(show(r))) }

  const show = (r: DraftRow): Draft => {
    const all = [...list(r.tos), ...list(r.ccs), ...list(r.bccs)]
    const me = d.accounts().map((a) => a.addr.toLowerCase())
    return {
      id: r.id, account: r.account, by: r.ai ? { bot: r.ai } : 'me', replyTo: r.replyTo || null, to: list(r.tos), cc: list(r.ccs), bcc: list(r.bccs), subject: r.subject, text: r.text,
      files: attachedOf(r).map(({ id, name, size }) => ({ id, name, size })), at: r.at,
      rev: revOf(r),
      send: r.phase ? { phase: r.phase as NonNullable<Draft['send']>['phase'], fail: r.fail ? (JSON.parse(r.fail) as Fail) : null, rejected: list(r.rejected) } : null,
      strangers: all.filter((a) => !me.includes(a.toLowerCase()) && !wroteTo(store, r.account, a))
    }
  }
  const blank = (account: SavedAccount): DraftRow => ({
    id: `d_${randomBytes(4).toString('hex')}`, account: account.id, ai: '', touched: 0, replyTo: '', conv: '', tos: '[]', ccs: '[]', bccs: '[]', subject: '', text: '', files: '[]', at: Date.now(),
    msgid: `<${randomUUID()}@${account.addr.split('@')[1]!.toLowerCase()}>`, irt: '', refs: '', phase: '', stage: '', fail: '', rejected: '[]'
  })
  const threaded = (r: DraftRow, m: MailRow): DraftRow => ({ ...r, replyTo: m.id, conv: m.conv, irt: m.msgid, refs: [...new Set([...m.refs.split(' '), m.replies, m.msgid].filter(Boolean))].slice(-20).join(' ') })
  /** 回给谁：先看 Reply-To，没有就是发件人；回自己发出的信，就还发给原来的收件人。 */
  const answerTo = (m: MailRow, all: boolean, me: string) => {
    const mine = (p: Person) => p.addr === me
    const first = m.out ? people(m.tos) : [m.replyTo ? (JSON.parse(m.replyTo) as Person) : { name: '', addr: m.fromAddr }]
    const to = all && !m.out ? [...first, ...people(m.tos).filter((p) => !mine(p))] : first
    const tos = addresses(to.map((p) => p.addr))
    return { to: tos, cc: all ? addresses(people(m.ccs).filter((p) => !mine(p)).map((p) => p.addr)).filter((a) => !tos.includes(a)) : [] }
  }
  const prefixed = (subject: string, kind: 'Re' | 'Fwd') => ((kind === 'Re' ? /^\s*(re|回复|答复)\s*[:：]/i : /^\s*(fwd?|转发)\s*[:：]/i).test(subject) ? subject : `${kind}: ${subject}`)
  const people2 = (json: string) => joined(people(json).map((p) => (p.name ? `${p.name} <${p.addr}>` : p.addr)))

  return {
    show, row, get, put, folder,
    list: () => store.all<DraftRow>('SELECT * FROM draft ORDER BY at DESC').map(show),
    /** 给界面看的：放不下的先不给，说有几份没给。最新的一份总会给。 */
    page(): { items: Draft[]; left: number } {
      const items: Draft[] = []
      let size = 0
      let left = 0
      for (const r of store.all<DraftRow>('SELECT * FROM draft ORDER BY at DESC')) {
        const x = show(r)
        const n = Buffer.byteLength(JSON.stringify(x))
        if (items.length > 0 && size + n > LIST_LIMIT) { left++; continue }
        size += n
        items.push(x)
      }
      if (left > 0) log.warn('draft.list_cut', { shown: items.length, left, bytes: size })
      return { items, left }
    },
    /** 太长的正文先一段一段放在内存里，存草稿时再合起来。 */
    text(i: { upload: string; seq: number; text: string }): number {
      if (!/^[\w-]{8,40}$/.test(i.upload) || typeof i.text !== 'string') throw new MailError('bad-input', 'UPLOAD', '编号不对')
      const had = i.seq === 0 ? [] : staged.get(i.upload)
      if (!had || had.length !== i.seq) throw new MailError('bad-input', 'UPLOAD', '前面的几段不在了')
      had.push(i.text)
      if (had.reduce((n, s) => n + Buffer.byteLength(s), 0) > TEXT_LIMIT) { staged.delete(i.upload); throw new MailError('too-big', 'TEXT', '正文太长') }
      staged.delete(i.upload)
      staged.set(i.upload, had)
      while (staged.size > 3) staged.delete(staged.keys().next().value!) // 传到一半不传了的
      return had.length
    },
    /** 人看过的是哪一版：记下现在这一版的样子，AI 再改时好比给人看。对不上说明刚变过，不记。 */
    seen(id: string, rev: string): boolean {
      const r = get(id)
      if (revOf(r) !== rev) return false
      store.putNote(`seen:${id}`, JSON.stringify(show(r)))
      return true
    },
    /** 看过的那几版；was 是 null 说明后来没变过。顺手清掉草稿已经不在的。 */
    allSeen(): Seen[] {
      let room = LIST_LIMIT
      return store.all<{ k: string; v: string }>(`SELECT k, v FROM kv WHERE k LIKE 'seen:%'`).flatMap(({ k, v }): Seen[] => {
        const id = k.slice(5)
        const now = row(id)
        if (!now) { store.putNote(k, null); return [] }
        const was = JSON.parse(v) as Draft
        if (was.rev === revOf(now)) return [{ id, was: null }]
        room -= Buffer.byteLength(v)
        if (room < 0) { log.warn('draft.seen_cut', { id, then: '太长，不给以前的样子，这份要当没看过' }); return [] }
        return [{ id, was }]
      })
    },

    count: () => store.get<{ n: number; ai: number; out: number }>(`SELECT count(*) n, coalesce(sum(ai<>'' AND phase=''),0) ai, coalesce(sum(phase<>''),0) out FROM draft`)!,

    start(i: { account?: string; kind: 'new' | 'reply' | 'reply-all' | 'forward'; mail?: string }, text: (m: MailRow) => string | null): Draft {
      if (i.kind === 'new') {
        const r = blank(owner(i.account ?? d.accounts()[0]?.id ?? ''))
        put(r)
        return show(r)
      }
      const m = mailOf(i.mail ?? '')
      const me = owner(m.account)
      let r = blank(me)
      if (i.kind === 'forward') {
        const when = new Date(m.at)
        const head = `${[t('fwd.head'), t('fwd.from', { s: m.fromName ? `${m.fromName} <${m.fromAddr}>` : m.fromAddr }), t('fwd.at', { s: when.toLocaleString(lang() === 'zh' ? 'zh-CN' : 'en-US', lang() === 'zh' ? { hour12: false } : { dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23' }) }), t('fwd.subject', { s: m.subject }), t('fwd.to', { s: people2(m.tos) }), ...(m.ccs === '[]' ? [] : [t('fwd.cc', { s: people2(m.ccs) })])].join('\n')}\n\n`
        r = { ...r, subject: prefixed(m.subject, 'Fwd'), text: `\n\n${head}${text(m) ?? m.snippet}`, files: JSON.stringify(filesOf(m.files).map((f): Attached => ({ id: `f_${randomBytes(4).toString('hex')}`, name: f.name, size: f.size, mail: m.id, part: f.part }))) }
      } else {
        const { to, cc } = answerTo(m, i.kind === 'reply-all', me.addr.toLowerCase())
        r = threaded({ ...r, tos: JSON.stringify(to), ccs: JSON.stringify(cc), subject: prefixed(m.subject, 'Re') }, m)
      }
      put(r)
      return show(r)
    },

    /** 人存的。写到一半的地址也先存着，发送时才检查。 */
    save(i: DraftInput): Draft {
      const old = i.id ? get(i.id) : null
      if (old?.phase === 'sending') throw new MailError('bad-input', 'SENDING', '正在发送，改不了')
      const me = owner(i.account)
      const body = i.textFrom ? staged.get(i.textFrom)?.join('') : i.text
      if (body === undefined) throw new MailError('bad-input', 'UPLOAD', '正文没有传完')
      if (Buffer.byteLength(body) > TEXT_LIMIT) throw new MailError('too-big', 'TEXT', '正文太长')
      let r = old ?? blank(me)
      if (i.replyTo && i.replyTo !== r.replyTo) r = threaded(r, mailOf(i.replyTo))
      const to = addresses(i.to)
      // 换了发件的邮箱，信的编号跟着换；「不确定」的不换，对方才认得出是同一封
      if (old && old.account !== me.id && old.phase !== 'unsure') r = { ...r, msgid: blank(me).msgid }
      const keep = i.files
      const files = attachedOf(r).filter((f) => !keep || keep.includes(f.id))
      r = { ...r, account: me.id, touched: 1, tos: JSON.stringify(to), ccs: JSON.stringify(addresses(i.cc)), bccs: JSON.stringify(addresses(i.bcc)), subject: oneLine(i.subject).slice(0, 900), text: body, files: JSON.stringify(files), at: Date.now() }
      if (!r.replyTo) r.conv = to[0] ? withPerson(me.id, { name: '', addr: to[0].toLowerCase() }).conv : ''
      put(r)
      mine(r)
      if (i.textFrom) staged.delete(i.textFrom)
      return show(r)
    },

    /** AI 存的。只有文字；同一封信的回信，人还没动过就换成新的，不越堆越多。 */
    fromAi(i: { by: string; account?: string; reply?: string; all?: boolean; to?: string[]; cc?: string[]; subject?: string; text: string }): Draft {
      if (!i.text.trim()) throw new MailError('bad-input', 'EMPTY', '没有正文')
      const m = i.reply ? mailOf(i.reply) : null
      const me = owner(m?.account ?? i.account ?? (d.accounts().length === 1 ? d.accounts()[0]!.id : ''))
      const same = m ? store.get<DraftRow>(`SELECT * FROM draft WHERE replyTo=? AND ai<>'' AND touched=0 AND phase='' LIMIT 1`, m.id) : null
      if (!same && store.get<{ n: number }>(`SELECT count(*) n FROM draft WHERE ai<>'' AND touched=0`)!.n >= AI_LIMIT) throw new MailError('bad-input', 'FULL', 'AI 草稿太多了')
      const auto = m ? answerTo(m, i.all === true, me.addr.toLowerCase()) : { to: [], cc: [] }
      const to = m ? auto.to : addresses(i.to ?? [])
      const cc = addresses([...auto.cc, ...(i.cc ?? [])])
      if (to.length === 0) throw new MailError('bad-input', 'NO_TO', '没有收件人')
      if (![...to, ...cc].every(isAddress)) throw new MailError('bad-input', 'TO', '地址写得不对')
      let r: DraftRow = { ...blank(me), ...(same ? { id: same.id } : {}), ai: oneLine(i.by).slice(0, 40) || 'AI', tos: JSON.stringify(to), ccs: JSON.stringify(cc), subject: oneLine(i.subject ?? (m ? prefixed(m.subject, 'Re') : '')).slice(0, 900), text: i.text }
      r = m ? threaded(r, m) : { ...r, conv: withPerson(me.id, { name: '', addr: to[0]!.toLowerCase() }).conv }
      put(r)
      log.info('draft.by_ai', { id: r.id, account: me.id, reply: m?.id ?? null, replaced: same !== null, to: to.length, cc: cc.length, chars: i.text.length })
      return show(r)
    },

    drop(id: string): boolean {
      const r = row(id)
      if (!r) return false
      if (r.phase === 'sending') throw new MailError('bad-input', 'SENDING', '正在发送，删不了')
      store.run('DELETE FROM draft WHERE id=?', id)
      store.putNote(`seen:${id}`, null)
      fs.rmSync(folder(id), { recursive: true, force: true })
      log.info('draft.dropped', { id, ai: r.ai !== '', phase: r.phase || null })
      d.onChange()
      return true
    },

    /** 选好的文件：只记位置，发送时才读。 */
    async attach(id: string, paths: string[]): Promise<void> {
      const added: Attached[] = []
      for (const p of paths) {
        const s = await fs.promises.stat(p)
        if (s.isFile()) added.push({ id: `f_${randomBytes(4).toString('hex')}`, name: path.basename(p), size: s.size, path: p, mtime: s.mtimeMs })
        else log.warn('draft.not_a_file', { id })
      }
      const r = get(id)
      if (r.phase === 'sending') throw new MailError('bad-input', 'SENDING', '正在发送，改不了')
      if (added.length === 0) return
      const next: DraftRow = { ...r, touched: 1, files: JSON.stringify([...attachedOf(r), ...added]), at: Date.now() }
      put(next)
      mine(next) // 人加了附件就算动过，AI 重写时另存一份，不会清掉它
      log.info('draft.attached', { id, count: added.length, bytes: added.reduce((n, f) => n + f.size, 0) })
    },
    /** 拖进来的：一块一块到，写进插件自己的文件夹。 */
    chunk(i: { id: string; upload: string; name: string; seq: number; data: string; last: boolean }): number {
      const r = get(i.id)
      if (r.phase === 'sending') throw new MailError('bad-input', 'SENDING', '正在发送，改不了')
      if (!/^[\w-]{1,40}$/.test(i.upload)) throw new MailError('bad-input', 'UPLOAD', '编号不对')
      fs.mkdirSync(folder(r.id), { recursive: true, mode: 0o700 })
      const at = path.join(folder(r.id), i.upload)
      const data = Buffer.from(i.data, 'base64')
      const had = i.seq === 0 ? 0 : fs.statSync(at).size
      const dropped = attachedOf(r).filter((f) => f.path?.startsWith(folder(r.id) + path.sep)).reduce((n, f) => n + f.size, 0)
      if (dropped + had + data.length > DROP_LIMIT) { fs.rmSync(at, { force: true }); throw new MailError('too-big', 'DROP', '拖进来的合计不能超过 20 MB') }
      fs.writeFileSync(at, data, { flag: i.seq === 0 ? 'w' : 'a', mode: 0o600 })
      const size = had + data.length
      if (i.last) {
        const next: DraftRow = { ...r, touched: 1, files: JSON.stringify([...attachedOf(r), { id: `f_${randomBytes(4).toString('hex')}`, name: oneLine(i.name).replace(/[\\/]/g, '_') || t('file.usual'), size, path: at, mtime: fs.statSync(at).mtimeMs } satisfies Attached]), at: Date.now() }
        put(next)
        mine(next)
      }
      return size
    }
  }
}
