// 本机网页：设置页和「看原样」那一页。平时不开，人从面板点了才开，用完就关。
// 两种页面各开各的端口：浏览器按端口分家，信里的东西就算逃出了隔离框，也碰不到设置页。
// 进来的每个请求都要过这几关：Host 对（挡 DNS 重绑定）→ 不是别的网页发来的 → 路径里那段随机的字对 → 改东西的要带 Origin 和口令。
// 只放行网页用得到的那几个请求。发信、删信、取附件、看别的信都不在里面，口令被偷了也调不了。
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import path from 'node:path'
import type { Id } from '../../protocol.ts'
import { describeError, type Log } from '../log.ts'
import { ownerOf } from './peer.ts'
import { CALLS } from './rules.ts'
import type { Times } from '../times.ts'
import { lang } from '../../ui/lang.js'

export type Kind = 'settings' | 'mail'
const JS = 'text/javascript; charset=utf-8', CSS = 'text/css; charset=utf-8', HTML = 'text/html; charset=utf-8', JSON_TYPE = 'application/json; charset=utf-8'
/** 每种页面能取哪些文件：网址里的名字 → 磁盘上的名字。写死的，网址里填别的一律没有。 */
/** 说的话，两个网页都要。 */
const LANG: Record<string, [file: string, type: string]> = Object.fromEntries(['lang.js', 'lang-zh.js', 'lang-en.js'].map((f) => [f, [f, JS]]))
export const FILES: Record<Kind, Record<string, [file: string, type: string]>> = {
  settings: { 'orca-plugin.json': ['../../orca-plugin.json', JSON_TYPE], 'version.js': ['version.js', JS], '': ['web.html', HTML], 'web.js': ['web.js', JS], 'web-view.js': ['web-view.js', JS], 'web-call.js': ['web-call.js', JS], 'common.js': ['common.js', JS], 'words.js': ['words.js', JS], ...LANG, 'theme.css': ['theme.css', CSS], 'web.css': ['web.css', CSS] },
  mail: { 'version.js': ['version.js', JS], 'mail.html': ['mail.html', HTML], 'mail.js': ['mail.js', JS], 'mail-view.js': ['mail-view.js', JS], 'web-call.js': ['web-call.js', JS], 'common.js': ['common.js', JS], 'words.js': ['words.js', JS], ...LANG, 'theme.css': ['theme.css', CSS], 'web.css': ['web.css', CSS] }
}
/** 每种页面能调哪些请求。设置页的就是 rules.ts 里归过类的那些。加一个以前先想：口令要是落到 bot 手里，它能拿这个做什么。 */
export const ALLOWED: Record<Kind, ReadonlySet<string>> = {
  settings: new Set(Object.keys(CALLS)),
  mail: new Set(['mail.full', 'mail.html', 'ui.error'])
}
export const WEB_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
/** 看原样的那页里嵌着信。里面那层继承外层的规则，所以外层要放行图片和样式；脚本仍然只有自己的。 */
export const MAIL_CSP = "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src data: http: https:; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"

const BODY_LIMIT = 64 * 1024
const BODY_WAIT = 10_000
const CONNECTIONS = 32
/** 同时等着用的钥匙、开着的网页，各最多这么多，多了先作废最早的。 */
const MOST = 8
/** 被挡下的一分钟最多记这么多条，免得有人拿它灌满硬盘。 */
const REFUSED_LOGS = 30
/** 一个口令一分钟最多调这么多次。页面自己每两秒问一次，人再怎么点也到不了。 */
const CALLS_MINUTE = 600

const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const secret = () => randomBytes(32).toString('base64url')

/** mail 是「看原样」的那一封，口令只管这一封。 */
/** 哪个网页来的请求。valid 是口令现在还有没有效：做到一半可能作废。 */
export type From = { by: string; valid: () => boolean }
type Key = { until: number; mail: Id | null }
type Pass = { mail: Id | null; born: number; seen: number; by: string; /** 这一分钟调了几次。 */ minute: number; calls: number }
type Open = {
  host: string; prefix: string; server: http.Server; sockets: Set<Socket>
  /** 都只存算过的样子，不存原文。 */
  keys: Map<string, Key>; used: Map<string, string>; passes: Map<string, Pass>
  /** 没人用了是从什么时候开始的。 */
  empty: number; timer: ReturnType<typeof setTimeout> | undefined
}

export type Web = ReturnType<typeof createWeb>
export function createWeb(d: { log: Log; times: Times; ui: string; run: (name: string, input: unknown, from: From) => Promise<unknown>; /** 一把钥匙来了两次，先换到的口令也作废了。 */ onReused: (by: string) => void }) {
  const { log, times } = d
  const opened = new Map<Kind, Promise<Open>>()
  let stopped = false
  let minute = 0
  let refused = 0

  const close = (kind: Kind, o: Open, why: string) => {
    clearTimeout(o.timer)
    if (opened.has(kind)) opened.delete(kind)
    o.keys.clear()
    o.passes.clear()
    o.server.close()
    o.server.closeAllConnections()
    for (const s of o.sockets) s.destroy()
    tellRest()
    log.info('web.closed', { page: kind, host: o.host, why })
  }
  /** 过期的作废；一个能用的都没有了，再留一小会儿就关。 */
  const tidy = (kind: Kind, o: Open) => {
    clearTimeout(o.timer)
    const now = Date.now()
    for (const [k, v] of o.keys) if (v.until <= now) { o.keys.delete(k); log.info('web.key_expired', { page: kind }) }
    for (const [k, v] of o.passes) if (now - v.seen >= times.webIdle || now - v.born >= times.webLongest) { o.passes.delete(k); log.info('web.pass_expired', { page: kind, by: v.by }) }
    if (o.keys.size + o.passes.size > 0) o.empty = 0
    else if (o.empty === 0) o.empty = now
    else if (now - o.empty >= times.webLinger) return close(kind, o, '没有人在用了')
    const next = Math.min(...(o.empty > 0 ? [o.empty + times.webLinger] : []), ...[...o.keys.values()].map((v) => v.until), ...[...o.passes.values()].map((v) => Math.min(v.seen + times.webIdle, v.born + times.webLongest)))
    o.timer = setTimeout(() => tidy(kind, o), Math.max(20, next - now + 5))
  }
  const oldestOut = (m: Map<string, unknown>) => { while (m.size >= MOST) { const [first] = m.keys(); if (first === undefined) return; m.delete(first) } }

  const head = (type: string, more: Record<string, string> = {}) => ({
    'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'x-dns-prefetch-control': 'off',
    'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin', 'permissions-policy': 'camera=(), microphone=(), geolocation=(), clipboard-read=()', ...more
  })
  const json = (res: http.ServerResponse, status: number, v: unknown) => { res.writeHead(status, head('application/json; charset=utf-8')).end(JSON.stringify(v)) }
  /** 太多没逐条记的，补记一个总数。换了一分钟、关端口时都要补，不然人走了就再没机会记。 */
  const tellRest = () => { if (refused > REFUSED_LOGS) log.warn('web.refused_more', { count: refused - REFUSED_LOGS }); refused = 0 }
  const noteRefused = (what: Record<string, unknown>) => {
    const now = Math.floor(Date.now() / 60_000)
    if (now !== minute) { tellRest(); minute = now }
    if (++refused <= REFUSED_LOGS) log.warn('web.refused', what)
  }
  const peer = (s: { remoteAddress?: string | undefined; remotePort?: number | undefined }) => `${s.remoteAddress}:${s.remotePort}`
  const refuse = (kind: Kind, req: http.IncomingMessage, res: http.ServerResponse, status: number, why: string, more: Record<string, unknown> = {}) => {
    noteRefused({ page: kind, status, why, method: req.method, from: peer(req.socket), origin: req.headers.origin?.slice(0, 100), site: req.headers['sec-fetch-site'], ...more })
    json(res, status, { why })
    req.resume()
  }

  const read = (req: http.IncomingMessage) => new Promise<string | null>((ok, no) => {
    const parts: Buffer[] = []
    let size = 0
    const late = setTimeout(() => { no(Object.assign(new Error('请求的内容迟迟没有传完'), { code: 'SLOW_BODY' })); req.destroy() }, BODY_WAIT)
    req.on('data', (x: Buffer) => { size += x.length; if (size <= BODY_LIMIT) parts.push(x) })
    req.on('end', () => { clearTimeout(late); ok(size > BODY_LIMIT ? null : Buffer.concat(parts).toString('utf8')) })
    req.on('error', (e) => { clearTimeout(late); no(e) })
    req.on('close', () => { clearTimeout(late); no(Object.assign(new Error('请求没传完就断了'), { code: 'CUT' })) })
  })

  const login = (kind: Kind, o: Open, req: http.IncomingMessage, res: http.ServerResponse, input: unknown) => {
    // 钥匙在浏览器的启动参数里，Linux 上别的系统用户也读得到。来的不是本人就不认，也不算用过
    const who = ownerOf(req.socket.remoteAddress ?? '', req.socket.remotePort ?? 0, Number(o.host.split(':')[1]))
    if (who.refuse) return refuse(kind, req, res, 403, 'peer', { because: who.refuse })
    if (who.uid !== null && who.uid !== process.getuid?.()) return refuse(kind, req, res, 403, 'other-user', { uid: who.uid })
    if (who.uid === null && who.why) log.warn('web.peer_unknown', { page: kind, from: peer(req.socket), why: who.why, then: '查不出是哪个系统用户，照常认钥匙' })
    const given = digest(String((input as { key?: unknown } | null)?.key ?? ''))
    const key = o.keys.get(given)
    if (!key) {
      // 同一把钥匙来了两次：有一次不是人打开的，分不清是哪一次，两边都作废
      const pass = o.used.get(given)
      if (pass === undefined) return refuse(kind, req, res, 401, 'key')
      const had = o.passes.delete(pass)
      d.onReused(pass.slice(0, 6))
      log.error('web.key_reused', { page: kind, revoked: had, then: '第一次换来的口令也作废了，要从面板重新打开' })
      tidy(kind, o)
      return refuse(kind, req, res, 401, 'key-used')
    }
    o.keys.delete(given)
    const pass = secret()
    log.hide(pass)
    const now = Date.now()
    const mine = digest(pass)
    oldestOut(o.used)
    o.used.set(given, mine)
    oldestOut(o.passes)
    o.passes.set(mine, { mail: key.mail, born: now, seen: now, by: mine.slice(0, 6), minute: 0, calls: 0 })
    tidy(kind, o)
    log.info('web.login', { page: kind, by: mine.slice(0, 6) })
    json(res, 200, { pass, idleMs: times.webIdle })
  }

  const post = async (kind: Kind, o: Open, req: http.IncomingMessage, res: http.ServerResponse, at: string) => {
    // 浏览器发的 POST 一定带 Origin，而且网页改不了它
    if (req.headers.origin !== `http://${o.host}`) return refuse(kind, req, res, 403, 'origin')
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return refuse(kind, req, res, 415, 'type')
    let pass: Pass | undefined
    const given = digest(String(req.headers['x-pass'] ?? ''))
    if (at !== 'login') {
      pass = o.passes.get(given)
      if (!pass) return refuse(kind, req, res, 401, 'pass')
    }
    const text = await read(req)
    if (text === null) return refuse(kind, req, res, 413, 'size')
    let input: unknown
    try { input = text === '' ? {} : JSON.parse(text) } catch { return refuse(kind, req, res, 400, 'json') } // 不记出错的原话：里面会带出一截内容，可能就是密码
    if (at === 'login') return login(kind, o, req, res, input)
    if (!pass || !o.passes.has(given)) return refuse(kind, req, res, 401, 'pass') // 读内容的工夫里可能刚作废
    if (at === 'bye') { o.passes.delete(given); log.info('web.left', { page: kind, by: pass.by }); tidy(kind, o); return json(res, 200, {}) }
    const name = at.startsWith('api/') ? at.slice(4) : ''
    const now = Math.floor(Date.now() / 60_000)
    if (now !== pass.minute) { pass.minute = now; pass.calls = 0 }
    if (++pass.calls > CALLS_MINUTE) return refuse(kind, req, res, 429, 'too-many', { name: name.slice(0, 40), by: pass.by })
    if (!ALLOWED[kind].has(name)) return refuse(kind, req, res, 403, 'not-allowed', { name: name.slice(0, 40), by: pass.by })
    // 「看原样」的口令只能看打开的那一封
    if (kind === 'mail' && name !== 'ui.error' && (input as { id?: unknown } | null)?.id !== pass.mail) return refuse(kind, req, res, 403, 'other-mail', { name, by: pass.by })
    // 页面每两秒自己问一次 state，不算有动静；要算的话，忘了关的网页会一直开着
    const alive = name !== 'state' && name !== 'ui.error' && name !== 'ui.version'
    if (alive) pass.seen = Date.now()
    const started = Date.now()
    const answer = await d.run(name, input, { by: pass.by, valid: () => o.passes.has(given) })
    if (alive) pass.seen = Date.now()
    if (name !== 'state') log.info('web.call', { page: kind, name, by: pass.by, ms: Date.now() - started })
    json(res, 200, answer)
  }

  const get = (kind: Kind, req: http.IncomingMessage, res: http.ServerResponse, at: string) => {
    const file = Object.hasOwn(FILES[kind], at) ? FILES[kind][at] : undefined
    if (!file) return refuse(kind, req, res, 404, 'file', { file: at.slice(0, 40) })
    const data = fs.readFileSync(path.join(d.ui, file[0]))
    res.writeHead(200, head(file[1], { 'content-security-policy': kind === 'mail' ? MAIL_CSP : WEB_CSP })).end(data)
  }

  const start = (kind: Kind): Promise<Open> => new Promise((ok, no) => {
    const prefix = randomBytes(16).toString('hex')
    const sockets = new Set<Socket>()
    const server = http.createServer((req, res) => {
      void (async () => {
        if (req.headers.host !== o.host) return refuse(kind, req, res, 403, 'host', { host: String(req.headers.host).slice(0, 100) })
        // 别的网页（包括本机别的端口上的）发来的，浏览器会在这里写明
        const site = req.headers['sec-fetch-site']
        if (site !== undefined && site !== 'same-origin' && !(site === 'none' && req.method === 'GET')) return refuse(kind, req, res, 403, 'cross-site')
        const at = (req.url ?? '').split(/[?#]/)[0]!
        if (!at.startsWith(`/${prefix}/`)) return refuse(kind, req, res, 404, 'path')
        const rest = at.slice(prefix.length + 2)
        if (req.method === 'GET') return get(kind, req, res, rest)
        if (req.method === 'POST') return post(kind, o, req, res, rest)
        return refuse(kind, req, res, 405, 'method')
      })().catch((e: unknown) => {
        log.error('web.crashed', { page: kind, error: describeError(e) })
        if (!res.headersSent) json(res, 500, { why: 'crashed' })
        else res.destroy()
      })
    })
    const o: Open = { host: '', prefix, server, sockets, keys: new Map(), used: new Map(), passes: new Map(), empty: 0, timer: undefined }
    server.maxConnections = CONNECTIONS
    server.on('connection', (s: Socket) => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
    // 不成样子的请求和 CONNECT 走不到上面，不接就一点痕迹都没有
    server.on('clientError', (e: Error & { code?: string }, s: Socket) => {
      noteRefused({ page: kind, status: 400, why: 'bad-request', from: peer(s), code: e.code })
      if (s.writable) s.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); else s.destroy()
    })
    server.on('connect', (req: http.IncomingMessage, s: Socket) => { noteRefused({ page: kind, status: 405, why: 'connect', from: peer(s), host: String(req.url).slice(0, 100) }); s.end('HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n') })
    server.once('error', (e) => { opened.delete(kind); log.error('web.listen_failed', { page: kind, error: describeError(e) }); no(e) })
    server.listen(0, '127.0.0.1', () => {
      o.host = `127.0.0.1:${(server.address() as AddressInfo).port}`
      log.info('web.listening', { page: kind, host: o.host })
      ok(o)
    })
  })

  return {
    /** 开好（或者接着用已经开着的），返回带一次性钥匙的网址。网址里有钥匙，不要写进日志。 */
    async link(kind: Kind, to: { page?: string; mail?: Id; why?: string }): Promise<string> {
      if (stopped) throw Object.assign(new Error('插件正在停下'), { code: 'STOPPED' })
      if (!opened.has(kind)) opened.set(kind, start(kind))
      const o = await opened.get(kind)!
      const key = secret()
      log.hide(key)
      oldestOut(o.keys)
      o.keys.set(digest(key), { until: Date.now() + times.webKey, mail: to.mail ?? null })
      tidy(kind, o)
      return kind === 'mail' ? `http://${o.host}/${o.prefix}/mail.html#key=${key}&mail=${to.mail}&lang=${lang()}` : `http://${o.host}/${o.prefix}/#key=${key}&page=${to.page}&lang=${lang()}${to.why ? `&why=${to.why}` : ''}`
    },
    /** 清除所有数据、停用时：现在就全关掉。 */
    async stop(why: string, last = true): Promise<void> {
      if (last) stopped = true
      for (const [kind, o] of [...opened]) { opened.delete(kind); await o.then((x) => close(kind, x, why), () => undefined) }
    }
  }
}
