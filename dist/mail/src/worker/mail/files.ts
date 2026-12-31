// 下载附件：一块一块取、解码、写盘，断了从断的地方接着取。存进「下载」，不盖掉同名的。
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Transfer } from '../../protocol.ts'
import { MailError, toFail, worthRetry } from '../fail.ts'
import { describeError, type Log } from '../log.ts'
import { filesOf, type MailRow, type Store } from '../store.ts'
import { localName, withNumber } from '../system/local-name.ts'
import type { Times } from '../times.ts'
import type { Structure } from './lib.ts'
import type { Sessions } from './sessions.ts'
import { collect } from './sync.ts'

// 一块越大越快，也越占内存：512 KB 时 Bun 峰值 116 MB，128 KB 时 97 MB
const CHUNK = 128 * 1024
const REMEMBER = 50
/** 服务器说的大小常常差一点点；差得比这个比例多，就是没取全。 */
const SHORT = 0.03
const TELL_EVERY = 500

/** 边收边解码：凑不满一组的留到下一块。 */
export function decoder(encoding: string): (chunk: Buffer, last: boolean) => Buffer {
  const e = encoding.toLowerCase()
  let rest = ''
  if (e === 'base64') return (chunk, last) => {
    const s = rest + chunk.toString('latin1').replace(/[^A-Za-z0-9+/]/g, '')
    const n = last ? s.length : s.length - (s.length % 4)
    rest = s.slice(n)
    return Buffer.from(s.slice(0, n), 'base64')
  }
  if (e === 'quoted-printable') return (chunk, last) => {
    const s = rest + chunk.toString('latin1')
    const eq = s.lastIndexOf('=')
    const n = last || eq < 0 || eq < s.length - 2 ? s.length : eq
    rest = s.slice(n)
    return Buffer.from(s.slice(0, n).replace(/=\r?\n/g, '').replace(/=([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1')
  }
  return (chunk) => chunk
}

type Fetching = { mail: MailRow; part: string; signal?: AbortSignal; /** 收完了但比服务器说的少，差多少（没解码的字节）。 */ onShort?: (n: number, of: number) => void; lane?: 'file' | 'copy'; onBytes?: (n: number) => void }
export type Files = ReturnType<typeof createFiles>
export function createFiles(d: { log: Log; times: Times; store: Store; sessions: Sessions; downloads: () => Promise<string>; onChange: () => void; /** 下完一个，或者没下成。 */ onDone: () => void }) {
  const { log, times, store, sessions } = d
  const items: (Transfer & { halt: AbortController; done: Promise<void> })[] = []
  let told = 0
  const tell = (now = false) => { if (now || Date.now() - told > TELL_EVERY) { told = Date.now(); d.onChange() } }

  /** 把一个附件写进 to（已经存在的空文件或新文件）。转发带原附件时也用它。 */
  async function fetchTo(to: string, f: Fetching): Promise<number> {
    const out = await fs.promises.open(to, 'w', 0o600)
    let from = 0
    let bytes = 0
    let encoding: string | null = null
    let push: ReturnType<typeof decoder> | null = null
    let size = 0 // 服务器说有多大，不一定准
    try {
      for (let tries = 0; ; tries++) {
        const before = from
        try {
          await sessions.run(f.mail.account, f.lane ?? 'file', '下载附件', async (x) => {
            const box = await x.mailboxOpen(f.mail.folder, { readOnly: true })
            if (String(box.uidValidity) !== f.mail.validity) throw new MailError('not-found', 'UIDVALIDITY', '文件夹变过了')
            if (encoding === null) {
              const [m] = await collect(x.fetch(String(f.mail.uid), { uid: true, bodyStructure: true }, { uid: true }))
              const find = (p: Structure | undefined): Structure | undefined => (!p ? undefined : (p.part ?? '1') === f.part && !p.type.startsWith('multipart/') ? p : p.type === 'message/rfc822' ? undefined : p.childNodes?.map(find).find(Boolean))
              const mine = find(m?.bodyStructure)
              if (!mine) throw new MailError('not-found', 'MAIL_GONE', '服务器上已经没有这封信或这个附件')
              encoding = mine.type === 'message/rfc822' ? '' : mine.encoding ?? ''
              push = decoder(encoding)
              size = mine.size ?? 0
            }
          }).then(async () => {
            for (let more = true; more;) {
              if (f.signal?.aborted) throw new MailError('local', 'CANCELLED', '取消了')
              // 每一块单独排队：下载大附件时，这条连接断了只丢这一块
              const raw = await sessions.run(f.mail.account, f.lane ?? 'file', '下载附件', async (x) => {
                if (!x.mailbox || x.mailbox.path !== f.mail.folder) await x.mailboxOpen(f.mail.folder, { readOnly: true })
                if (!x.mailbox || String(x.mailbox.uidValidity) !== f.mail.validity) throw new MailError('not-found', 'UIDVALIDITY', '文件夹变过了')
                const [m] = await collect(x.fetch(String(f.mail.uid), { uid: true, bodyParts: [{ key: f.part, start: from, maxLength: CHUNK }] }, { uid: true }))
                if (!m) throw new MailError('not-found', 'MAIL_GONE', '服务器上已经没有这封信')
                return m.bodyParts?.get(f.part) ?? Buffer.alloc(0)
              })
              from += raw.length
              // 有的服务器一次给不满：没到它说的大小就接着要，要到给空的为止
              more = raw.length === CHUNK || (raw.length > 0 && from < size)
              if (!more && size - from > size * SHORT) throw new MailError('server', 'FILE_SHORT', `附件只取到 ${from} 字节，服务器说有 ${size}`)
              const data = push!(raw, !more)
              if (data.length > 0) await out.write(data)
              bytes += data.length
              f.onBytes?.(bytes)
            }
          })
          if (size > 0 && from !== size) log.warn('file.size_differs', { mail: f.mail.id, said: size, got: from, then: from < size ? '少了一点，存下来并告诉人' : '以实际收到的为准' })
          if (from < size) f.onShort?.(size - from, size)
          if (tries > 0) log.info('file.resumed_ok', { mail: f.mail.id, tries, bytes })
          await out.sync()
          return bytes
        } catch (e) {
          const fail = toFail(e, 'imap')
          const wait = times.retry[from > before ? 0 : tries] // 有进展就重新数
          if (f.signal?.aborted || !worthRetry(fail) || wait === undefined || tries > 20) throw e
          log.warn('file.retry', { mail: f.mail.id, tries: tries + 1, from, kind: fail.kind, code: fail.code, waitMs: wait, error: describeError(e) })
          await new Promise((ok) => setTimeout(ok, wait))
        }
      }
    } finally {
      await out.close()
    }
  }

  /** 先占住名字再改名过去，两个同名的一起下也不会互相盖掉。 */
  const settle = (from: string, dir: string, name: string): string => {
    for (let n = 1; ; n++) {
      const to = path.join(dir, n === 1 ? name : withNumber(name, n))
      try {
        fs.closeSync(fs.openSync(to, 'wx', 0o600))
      } catch (e) {
        if ((e as { code?: string }).code === 'EEXIST' && n < 1000) continue
        throw e
      }
      try { fs.renameSync(from, to) } catch (e) { fs.rmSync(to, { force: true }); throw e }
      return to
    }
  }
  const forgetPart = (temp: string) => { try { store.putNote(`part:${temp}`, null) } catch (e) { log.warn('file.part_note_left', { error: describeError(e) }) } }
  const work = async (t: (typeof items)[number], mail: MailRow, part: string) => {
    const started = Date.now()
    let temp = ''
    let short = 0
    try {
      const dir = await d.downloads()
      await fs.promises.mkdir(dir, { recursive: true })
      temp = path.join(dir, `.orca-mail-${randomBytes(6).toString('hex')}.part`)
      store.putNote(`part:${temp}`, '1') // 中途被强行关掉的话，下次启动时照这个清
      t.got = await fetchTo(temp, { mail, part, signal: t.halt.signal, onBytes: (n) => { t.got = n; tell() }, onShort: (n, of) => { short = n / of } })
      t.path = settle(temp, dir, localName(t.name, process.platform))
      t.size = t.got
      t.short = short === 0 ? 0 : Math.max(1, Math.round(t.got * short / (1 - short)))
      t.status = 'done'
      log.info('file.saved', { id: t.id, mail: mail.id, part, bytes: t.got, short: t.short || undefined, ms: Date.now() - started })
    } catch (e) {
      t.status = t.halt.signal.aborted ? 'cancelled' : 'failed'
      t.fail = t.status === 'failed' ? toFail(e, 'imap') : null
      log[t.status === 'failed' ? 'error' : 'info'](`file.${t.status}`, { id: t.id, mail: mail.id, part, got: t.got, ms: Date.now() - started, kind: t.fail?.kind, code: t.fail?.code, error: describeError(e) })
      if (temp) fs.rm(temp, { force: true }, (bad) => { if (bad) log.warn('file.part_left', { error: describeError(bad) }) })
    } finally {
      if (temp && !t.halt.signal.aborted) forgetPart(temp)
    }
    tell(true)
    d.onDone()
  }
  const plain = ({ halt: _h, done: _d, ...t }: (typeof items)[number]): Transfer => t
  return {
    /** 启动时清掉上次没下完就被关掉的。 */
    sweep() {
      for (const { k } of store.all<{ k: string }>(`SELECT k FROM kv WHERE k LIKE 'part:%'`)) {
        const temp = k.slice(5)
        if (!/^\.orca-mail-[0-9a-f]{12}\.part$/.test(path.basename(temp))) continue
        try { const was = fs.existsSync(temp); fs.rmSync(temp, { force: true }); store.putNote(k, null); if (was) log.info('file.part_swept', { file: path.basename(temp) }) } catch (e) { log.warn('file.part_left', { error: describeError(e) }) }
      }
    },
    fetchTo,
    save(mailId: string, part: string): Transfer {
      const mail = store.mail(mailId)
      if (!mail) throw new MailError('not-found', 'MAIL', '没有这封信')
      const file = filesOf(mail.files).find((f) => f.part === part)
      if (!file) throw new MailError('bad-input', 'PART', '没有这个附件')
      const same = items.find((t) => t.mail === mailId && t.part === part && t.status === 'running')
      if (same) return plain(same) // 连点两下只下一份
      const t = { id: `t_${randomBytes(4).toString('hex')}`, mail: mailId, part, name: file.name, size: file.size, got: 0, status: 'running' as const, path: null, fail: null, short: 0, at: Date.now(), halt: new AbortController(), done: Promise.resolve() } as (typeof items)[number]
      items.unshift(t)
      if (items.length > REMEMBER) { const i = items.findLastIndex((x) => x.status !== 'running'); if (i > 0) items.splice(i, 1) }
      t.done = work(t, mail, part)
      tell(true)
      return plain(t)
    },
    /** 等它下完；最多等 ms 毫秒。 */
    async wait(id: string, ms: number): Promise<Transfer | null> {
      const t = items.find((x) => x.id === id)
      if (!t) return null
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([t.done, new Promise((ok) => { timer = setTimeout(ok, ms) })])
      clearTimeout(timer)
      return plain(t)
    },
    /** 刚下好、文件还在的那份。AI 等不及再来问时用，免得又下一份。 */
    had(mailId: string, part: string): Transfer | null {
      const t = items.find((x) => x.mail === mailId && x.part === part && x.status === 'done' && Date.now() - x.at < 600_000 && x.path !== null && fs.existsSync(x.path))
      return t ? plain(t) : null
    },
    list: () => items.map(plain),
    cancel(id: string) { const t = items.find((x) => x.id === id && x.status === 'running'); t?.halt.abort(); return t !== undefined },
    forget() { for (const t of items) t.halt.abort(); items.length = 0 },
    stop() { for (const t of items) t.halt.abort() }
  }
}
