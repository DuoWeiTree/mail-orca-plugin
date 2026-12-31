// 单独打开面板和本机网页看效果，不用 Orca。用法：node dev/ui/serve.mjs [端口] [empty|full|many]
// /panel 是面板（window.orca 由下面这段代替），/ 是设置网页，/mail.html 是看原样的那一页。正式的服务端在 src/worker/web/server.ts，这里只照它的约定回答，没有那些安全检查。
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { ALLOWED, MAIL_CSP, WEB_CSP } from '../../src/worker/web/server.ts'
import { createFake } from './fake.mjs'

const UI = path.join(import.meta.dirname, '../../src/ui')
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' }
const PANEL = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'"
const SHIM = `
const on = {}
const events = new EventSource('/events'); events.onmessage = (m) => { const { name, data } = JSON.parse(m.data); for (const f of on[name] ?? []) f(data) }
window.orca = { plugin: {
  request: async (name, input) => { const r = await fetch('/rpc/' + name, { method: 'POST', body: JSON.stringify(input ?? {}) }); if (!r.ok) throw Object.assign(new Error('没有送到'), { code: 'worker_unavailable' }); return r.json() },
  on: (name, f) => { (on[name] ??= []).push(f) } } }
const q = new URLSearchParams(location.search); document.documentElement.classList.add(q.get('theme') === 'dark' ? 'dark' : 'light')
`
export async function serve({ port = 0, scene = 'full', back = createFake(scene) } = {}) {
  const passes = new Set(), keys = new Set(), streams = new Set()
  /** 后台打开网页时会在地址里带一把只能用一次的钥匙。 */
  const key = () => { const k = randomBytes(16).toString('hex'); keys.add(k); return k }
  const stop = back.listen((name, data) => { for (const s of streams) s.write(`data: ${JSON.stringify({ name, data })}\n\n`) })
  /** hits 是信里的东西真的来要过哪些；隔离框里的请求页面那边看不全，在这里数。 */
  const box = { down: false, idleMs: 1_200_000, hits: /** @type {string[]} */ ([]) }
  const server = http.createServer(async (req, res) => {
    const at = new URL(req.url, 'http://x').pathname, say = (code, type, text, more = {}) => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...more }); res.end(text) }
    const json = (v, code = 200) => say(code, 'application/json', JSON.stringify(v))
    try {
      if (at === '/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(':\n\n'); streams.add(res); req.on('close', () => streams.delete(res)); return }
      if (req.method === 'POST') {
        if (box.down) { say(503, 'text/plain', ''); return }
        const parts = []; for await (const d of req) parts.push(d); const text = Buffer.concat(parts).toString('utf8') // 先拼再解码：一段一段解会把切在中间的字弄坏
        const input = text ? JSON.parse(text) : {}
        if (at.startsWith('/rpc/')) { json(await back.run(at.slice(5), input)); return }
        if (at === '/login') { if (!keys.delete(input.key)) { json({}, 401); return } const pass = randomBytes(16).toString('hex'); passes.add(pass); json({ pass, idleMs: box.idleMs }); return }
        if (at === '/bye') { passes.delete(req.headers['x-pass']); json({}); return }
        if (at.startsWith('/api/')) { if (!passes.has(req.headers['x-pass'])) { json({}, 401); return } if (![...ALLOWED.settings, ...ALLOWED.mail].includes(at.slice(5))) { json({}, 403); return } json(await back.run(at.slice(5), input, String(req.headers['x-pass']).slice(0, 6))); return }
      }
      if (at.startsWith('/hit/')) { box.hits.push(at); say(404, 'text/plain', ''); return }
      if (at === '/shim.js') { say(200, TYPES['.js'], SHIM); return }
      if (at === '/panel') { say(200, TYPES['.html'], fs.readFileSync(path.join(UI, 'panel.html'), 'utf8').replace('<script type="module"', '<script src="/shim.js"></script>\n  <script type="module"'), { 'content-security-policy': PANEL }); return }
      if (at === '/orca-plugin.json') { if (back.uiVersion === null) say(404, 'text/plain', ''); else say(200, 'application/json', JSON.stringify({ version: back.uiVersion })); return } // 界面自己那份文件的版本，测试可以改成和后台不一样
      const file = path.join(UI, path.basename(at === '/' ? 'web.html' : at))
      if (!fs.existsSync(file) || !TYPES[path.extname(file)]) { say(404, 'text/plain', ''); return }
      say(200, TYPES[path.extname(file)], fs.readFileSync(file), { 'content-security-policy': at === '/mail.html' ? MAIL_CSP : WEB_CSP })
    } catch (e) { console.error(`开发服务器 ${at} 出错`, e); if (!res.headersSent) say(500, 'text/plain', '') }
  })
  await new Promise((ok, no) => { server.once('error', no); server.listen(port, '127.0.0.1', ok) })
  const url = `http://127.0.0.1:${server.address().port}`
  return { url, /** 同一个地方，换成不在本机的名字，装作外网的图片。 */ out: url.replace('127.0.0.1', 'img.pic.example'), back, key, passes, box, web: (more = '') => `${url}/#key=${key()}${more}`, close: () => { stop(); for (const s of streams) s.end(); server.closeAllConnections(); return new Promise((ok) => server.close(ok)) } }
}
if (process.argv[1] === import.meta.filename) {
  const s = await serve({ port: Number(process.argv[2] ?? 5273), scene: process.argv[3] ?? 'full' })
  s.back.web = (to) => { console.log(`要打开网页 ${to.page}：${to.page === 'mailbox' ? `${s.url}/mail.html#key=${s.key()}&mail=${to.mail}` : s.web(`&page=${to.page}`)}`); return true }
  console.log(`面板：${s.url}/panel（加 ?theme=dark 看深色）\n设置网页：${s.web()}`)
}
