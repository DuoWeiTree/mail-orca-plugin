// 试验用的插件后台：每个请求做一件事，把结果原样交回去。跑在 Orca 自带的后台程序里。
import type { OrcaWorkerApi } from 'orca/worker'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, mkdirSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import tls from 'node:tls'

type Conn = { host: string; port: number; secure: boolean; user: string; pass: string; ca?: string; starttls?: boolean; timeout?: number }
let lib: any = null
const mail = async () => lib ??= await import('./vendor/mail.mjs')
/** 摊开错误：message 之外的代号、底层原因、服务器的原话都要。 */
const flat = (e: any, depth = 0): any => !e || typeof e !== 'object' ? String(e) : { name: e.name, message: String(e.message).slice(0, 200), ...Object.fromEntries(['code', 'originalCode', 'errno', 'syscall', 'address', 'port', 'command', 'responseCode', 'response', 'responseStatus', 'responseText', 'serverResponseCode', 'authenticationFailed', 'tlsFailed', 'reason', 'details'].filter((k) => e[k] !== undefined).map((k) => [k, typeof e[k] === 'object' ? JSON.stringify(e[k]).slice(0, 200) : e[k]])), ...(depth < 4 && e.cause ? { cause: flat(e.cause, depth + 1) } : {}), ...(depth < 4 && e.errors ? { errors: e.errors.map((x: any) => flat(x, depth + 1)) } : {}) }
const timed = async (f: () => Promise<unknown>) => { const t = Date.now(); try { return { ok: true, ms: Date.now() - t, value: await f(), took: Date.now() - t } } catch (e) { return { ok: false, took: Date.now() - t, error: flat(e) } } }
const events: any[] = [], open = new Map<string, any>()

export default function activate(orca: OrcaWorkerApi): void {
  const imap = async (c: Conn, more: object = {}) => {
    const { ImapFlow } = await mail()
    const x = new ImapFlow({ host: c.host, port: c.port, secure: c.secure, ...(c.starttls === undefined ? {} : { doSTARTTLS: c.starttls }), auth: { user: c.user, pass: c.pass }, tls: { ...(c.ca ? { ca: c.ca } : {}) }, logger: false, connectionTimeout: c.timeout ?? 8000, greetingTimeout: c.timeout ?? 8000, clientInfo: { name: 'mail-orca-spike', version: '0.0.1' }, ...more })
    x.on('error', (e: unknown) => events.push({ at: Date.now(), ev: 'error', error: flat(e) })); return x
  }
  const smtp = async (c: Conn, more: object = {}) => (await mail()).createTransport({ host: c.host, port: c.port, secure: c.secure, ...(c.secure ? {} : { requireTLS: c.starttls !== false }), auth: { user: c.user, pass: c.pass }, tls: { ...(c.ca ? { ca: c.ca } : {}) }, connectionTimeout: c.timeout ?? 8000, greetingTimeout: c.timeout ?? 8000, disableUrlAccess: true, ...more })
  const h = (name: string, f: (i: any) => unknown) => orca.panels.handle(name as string & {}, async (i: any) => JSON.parse(JSON.stringify((await f(i)) ?? null)))

  h('info', () => ({ bun: process.versions.bun, node: process.versions.node, electron: process.versions.electron, openssl: process.versions.openssl, platform: os.platform() }))
  h('load', async () => { await mail(); return true })
  h('gc', () => { const b = (globalThis as any).Bun; if (b) b.gc(true); return true })
  // 不用任何库，直接连
  h('raw', ({ host, port, tlsOn, ca }) => timed(() => new Promise((ok, no) => { const s: any = tlsOn ? tls.connect({ host, port, ca, servername: 'localhost' }) : net.connect({ host, port }); s.setTimeout(5000, () => s.destroy(new Error('5 秒没回应'))); s.once('error', no); s.once('data', (d: Buffer) => { ok({ said: d.toString().trim().slice(0, 120), tls: s.getProtocol?.() }); s.destroy() }) })))
  h('login', (c: Conn) => timed(async () => { const x = await imap(c); try { await x.connect(); return { secure: x.secureConnection, tls: x.tls && typeof x.tls === 'object' ? { version: x.tls.version, name: x.tls.name } : x.tls, caps: [...x.capabilities.keys()], serverInfo: x.serverInfo, folders: (await x.list()).map((f: any) => ({ path: f.path, use: f.specialUse, flags: [...f.flags] })) } } finally { x.close() } }))
  /** 取信头：只要列表和过滤用得到的那几样，不取正文。each：每封怎么处理，默认只数数。 */
  h('headers', ({ c, n, keep }) => timed(async () => {
    const x = await imap(c); await x.connect(); try { const box = await x.mailboxOpen('INBOX', { readOnly: true }); const got: any[] = []; let count = 0, bytes = 0
      for (let top = box.exists; top > Math.max(0, box.exists - n); top -= 100) for await (const m of x.fetch(`${Math.max(1, top - 99, box.exists - n + 1)}:${top}`, { uid: true, flags: true, envelope: true, internalDate: true, size: true, bodyStructure: true, headers: ['list-unsubscribe', 'list-id', 'precedence', 'auto-submitted', 'x-auto-response-suppress', 'return-path', 'references', 'authentication-results'] })) { count++; bytes += m.headers?.length ?? 0; if (keep || got.length < 3) got.push({ uid: m.uid, subject: m.envelope.subject, from: m.envelope.from?.[0], id: m.envelope.messageId, size: m.size, headers: m.headers?.toString().slice(0, 400) }) }
      return { count, exists: box.exists, uidValidity: String(box.uidValidity), uidNext: box.uidNext, modseq: String(box.highestModseq ?? ''), sample: got.slice(0, 3) } } finally { await x.logout().catch(() => x.close()) }
  }))
  /** 找一封信，按结构只取文字那一段，流式解码。 */
  h('body', ({ c, subject, id }) => timed(async () => {
    const x = await imap(c); await x.connect(); try { await x.mailboxOpen('INBOX', { readOnly: true }); const uids = await x.search(id ? { header: { 'message-id': id } } : { subject }, { uid: true }); const m = await x.fetchOne(String(uids.at(-1)), { uid: true, envelope: true, flags: true, bodyStructure: true }, { uid: true })
      const parts: any[] = []; const walk = (p: any) => { parts.push({ part: p.part ?? '1', type: p.type, charset: p.parameters?.charset, enc: p.encoding, size: p.size, disp: p.disposition, name: p.dispositionParameters?.filename ?? p.parameters?.name }); p.childNodes?.forEach(walk) }; walk(m.bodyStructure)
      const text = parts.find((p) => p.type === 'text/plain') ?? parts.find((p) => p.type === 'text/html'), { content, meta } = await x.download(String(m.uid), text.part, { uid: true, maxBytes: 200_000 }); let s = ''; content.setEncoding('utf8'); for await (const d of content) s += d
      return { subject: m.envelope.subject, from: m.envelope.from, flags: [...m.flags], parts, meta: { charset: meta.charset, encoding: meta.encoding, contentType: meta.contentType }, text: s.slice(0, 300), length: s.length } } finally { await x.logout().catch(() => x.close()) }
  }))
  /** 取一个大附件：stream 直接写进硬盘；whole 是对照，整封读进内存。 */
  h('attachment', ({ c, subject, how, to }) => timed(async () => {
    const x = await imap(c); await x.connect(); try { await x.mailboxOpen('INBOX', { readOnly: true }); const uid = String((await x.search({ subject }, { uid: true })).at(-1))
      if (how === 'whole') { const m = await x.fetchOne(uid, { source: true }, { uid: true }); return { bytes: m.source.length } }
      mkdirSync(path.dirname(to), { recursive: true }); const { content, meta } = await x.download(uid, '2', { uid: true }), hash = createHash('sha256'); let bytes = 0; content.on('data', (d: Buffer) => { hash.update(d); bytes += d.length }); await pipeline(content, createWriteStream(to, { mode: 0o600 })); return { bytes, sha: hash.digest('hex'), name: meta.filename } } finally { await x.logout().catch(() => x.close()) }
  }))
  h('send', ({ c, m, file, appendTo }) => timed(async () => {
    const t = await smtp(c); try { const msg = { from: `小明 <${c.user}>`, to: m.to, cc: m.cc, bcc: m.bcc, subject: m.subject, text: m.text, messageId: m.id, ...(m.reply ? { inReplyTo: m.reply, references: [m.reply] } : {}), ...(file ? { attachments: [{ filename: '报价单 1.bin', content: createReadStream(file) }] } : {}) }; const r = await t.sendMail(msg); let sent: any
      if (appendTo) { const x = await imap(appendTo); await x.connect(); try { const list = await x.list(), box = list.find((f: any) => f.specialUse === '\\Sent')?.path; if (!box) return { sent: '没有「已发送」文件夹' }; await x.mailboxOpen(box); const find = async () => (await x.search({ header: { 'message-id': m.id } }, { uid: true })).length; const before = await find(); if (!before) { const { MailComposer } = await mail(); const raw = await new Promise<Buffer>((ok, no) => new MailComposer({ ...msg, ...(file ? { attachments: [{ filename: '报价单 1.bin', content: createReadStream(file) }] } : {}) }).compile().build((e: Error, b: Buffer) => e ? no(e) : ok(b))); await x.append(box, raw, ['\\Seen']) } const last = (await x.search({ header: { 'message-id': m.id } }, { uid: true })).at(-1); sent = { box, before, after: await find(), bytes: (await x.fetchOne(String(last), { size: true }, { uid: true })).size } } finally { await x.logout().catch(() => x.close()) } }
      return { accepted: r.accepted, rejected: r.rejected, response: r.response, messageId: r.messageId, sent } } finally { t.close() }
  }))
  /** 老系统在信头里直接放 GBK 字节：库按 UTF-8 解会变乱码。拿原始字节自己认一遍。 */
  h('rawHeader', ({ c, id }) => timed(async () => { const x = await imap(c); await x.connect(); try { await x.mailboxOpen('INBOX', { readOnly: true }); const uid = String((await x.search({ header: { 'message-id': id } }, { uid: true })).at(-1)), m = await x.fetchOne(uid, { envelope: true, headers: ['subject'] }, { uid: true }), b: Buffer = m.headers; let s: string; try { s = new TextDecoder('utf-8', { fatal: true }).decode(b) } catch { s = new TextDecoder('gb18030').decode(b) } return { byLib: m.envelope.subject, byUs: s.trim() } } finally { await x.logout().catch(() => x.close()) } }))
  /** 对照：整封读进来再用解析库拆。 */
  h('parse', ({ c, subject, file, kind }) => timed(async () => { const L = await import(file), x = await imap(c); await x.connect(); try { await x.mailboxOpen('INBOX', { readOnly: true }); const uid = String((await x.search({ subject }, { uid: true })).at(-1)), m = await x.fetchOne(uid, { source: true }, { uid: true }), r = kind === 'mailparser' ? await L.simpleParser(m.source) : await new L.default().parse(m.source); return { attachments: r.attachments.length, bytes: r.attachments[0].content.length ?? r.attachments[0].content.byteLength } } finally { await x.logout().catch(() => x.close()) } }))
  /** 往 SQLite 里存 n 封信头，再按时间取 50 封、按词找一次。 */
  h('store', async ({ dir, n }) => { const { DatabaseSync } = await import('node:sqlite'); mkdirSync(dir, { recursive: true }); const db = new DatabaseSync(path.join(dir, `mail-${Date.now()}.db`)); db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; CREATE TABLE mail(account TEXT, folder TEXT, validity INTEGER, uid INTEGER, at INTEGER, sender TEXT, subject TEXT, snippet TEXT, PRIMARY KEY(account, folder, validity, uid)) WITHOUT ROWID; CREATE INDEX mail_at ON mail(account, folder, at)')
    const t0 = performance.now(), put = db.prepare('INSERT INTO mail VALUES(?,?,?,?,?,?,?,?)'); db.exec('BEGIN'); for (let i = 0; i < n; i++) put.run('a', 'INBOX', 1, i, i, `某人${i % 300}@out.test`, `第 ${i} 封的主题，关于报价和交期`, '正文开头的两百个字。'.repeat(20)); db.exec('COMMIT'); const t1 = performance.now(), page = db.prepare('SELECT * FROM mail WHERE account=? AND folder=? ORDER BY at DESC LIMIT 50').all('a', 'INBOX').length, t2 = performance.now(), hit = db.prepare("SELECT count(*) n FROM mail WHERE subject LIKE '%封的主题%' OR snippet LIKE '%找不到的词%'").get(), t3 = performance.now(), size = db.prepare('SELECT page_count*page_size s FROM pragma_page_count, pragma_page_size').get(); db.close(); return { put: +(t1 - t0).toFixed(1), page, pageMs: +(t2 - t1).toFixed(2), hit, likeMs: +(t3 - t2).toFixed(1), size } })
  /** 不登录，只看服务器怎么打招呼、支持什么。用的是这个后台自带的根证书。 */
  h('greet', ({ host, port, kind }) => timed(() => new Promise((ok, no) => { const t = Date.now(), s: any = tls.connect({ host, port, servername: host }); let got = '', step = 0, proto = ''; s.setTimeout(8000, () => s.destroy(Object.assign(new Error('8 秒没回应'), { code: 'TIMEOUT' }))); s.once('error', no); s.once('secureConnect', () => { proto = s.getProtocol() })
    s.on('data', (d: Buffer) => { got += d.toString('latin1'); if (step === 0 && /^(\* OK|220[ ]).*\r\n$/ms.test(got)) { step = 1; s.write(kind === 'imap' ? 'a CAPABILITY\r\n' : 'EHLO localhost\r\n') } else if (step === 1 && (kind === 'imap' ? /^a \w+/m : /^250 /m).test(got)) { step = 2; const issuer = s.getPeerCertificate()?.issuer?.CN; s.end(kind === 'imap' ? 'b LOGOUT\r\n' : 'QUIT\r\n'); ok({ proto, issuer, ms: Date.now() - t, says: got.replace(/\r\n/g, ' | ').slice(0, 700) }) } }) })))
  /** 增量取信：只要上次之后的；CONDSTORE 用来补已读未读的变化。 */
  h('since', ({ c, uid, modseq }) => timed(async () => { const x = await imap(c); await x.connect(); try { const box = await x.mailboxOpen('INBOX', { readOnly: true }); const raw: number[] = []; for await (const m of x.fetch(`${uid + 1}:*`, { uid: true }, { uid: true })) raw.push(m.uid); const changed: any[] = []; if (modseq) for await (const m of x.fetch('1:*', { uid: true, flags: true }, { uid: true, changedSince: BigInt(modseq) })) changed.push({ uid: m.uid, flags: [...m.flags] }); return { raw, fresh: raw.filter((u) => u > uid), changed, uidNext: box.uidNext, modseq: String(box.highestModseq) } } finally { await x.logout().catch(() => x.close()) } }))
  h('seen', ({ c, uid, on }) => timed(async () => { const x = await imap(c); await x.connect(); try { await x.mailboxOpen('INBOX'); return on ? await x.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true }) : await x.messageFlagsRemove(String(uid), ['\\Seen'], { uid: true }) } finally { await x.logout().catch(() => x.close()) } }))
  /** 存草稿：放进服务器的「草稿」文件夹，改一次就是存新的、删旧的。 */
  h('draft', ({ c, id, text, old }) => timed(async () => { const { MailComposer } = await mail(), x = await imap(c); await x.connect(); try { const box = (await x.list()).find((f: any) => f.specialUse === '\\Drafts')?.path; const raw = await new Promise<Buffer>((ok, no) => new MailComposer({ from: c.user, to: 'a@out.test', subject: '草稿', text, messageId: id }).compile().build((e: Error, b: Buffer) => e ? no(e) : ok(b))); const r = await x.append(box, raw, ['\\Draft', '\\Seen']); await x.mailboxOpen(box); if (old) await x.messageDelete(String(old), { uid: true }); return { box, uid: r.uid, left: await x.search({ all: true }, { uid: true }) } } finally { await x.logout().catch(() => x.close()) } }))
  h('verify', (c: Conn) => timed(async () => { const t = await smtp(c); try { return await t.verify() } finally { t.close() } }))
  h('watch', ({ c, key, box, more }) => timed(async () => { const x = await imap(c, more ?? {}); x.on('exists', (e: any) => events.push({ at: Date.now(), ev: 'exists', key, ...e })); x.on('close', () => events.push({ at: Date.now(), ev: 'close', key })); await x.connect(); await x.mailboxOpen(box ?? 'INBOX', { readOnly: true }); open.set(key, x); void x.idle().catch((e: unknown) => events.push({ ev: 'idle 结束', error: flat(e) })); await new Promise((r) => setTimeout(r, 300)); return { idling: x.idling, hasIdle: x.capabilities.has('IDLE'), exists: x.mailbox.exists, compress: x.capabilities.has('COMPRESS=DEFLATE') } }))
  h('unwatch', ({ key }) => { open.get(key)?.close(); open.delete(key); return true })
  h('events', () => events.splice(0))
}
export async function deactivate(): Promise<void> { for (const x of open.values()) x.close() }
