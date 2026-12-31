// 开一个没有界面的 Chrome，用真的点击和按键操作页面。资料放临时目录，用完删。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms))
export async function openChrome({ scale = 2 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-ui-'))
  const chrome = spawn(process.env.CHROME ?? 'google-chrome', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-proxy-server', '--hide-scrollbars', '--disable-background-networking', '--host-resolver-rules=MAP *.pic.example 127.0.0.1', ...(process.env.CHROME_MORE?.split(' ') ?? []), `--force-device-scale-factor=${scale}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  const kill = () => chrome.kill('SIGKILL'); process.once('exit', kill)
  const ws = await new Promise((ok, no) => { let text = ''; chrome.stderr.on('data', (d) => { text += d; const m = /ws:\/\/\S+/.exec(text); if (m) ok(m[0]) }); chrome.once('error', no); chrome.once('exit', (code) => no(new Error(`Chrome 退出 ${code}：${text.slice(-300)}`))) })
  const host = new URL(ws).host
  async function page() {
    const t = await (await fetch(`http://${host}/json/new?about:blank`, { method: 'PUT' })).json(), socket = new WebSocket(t.webSocketDebuggerUrl); await new Promise((ok) => { socket.onopen = ok })
    let n = 0; const waiting = new Map(), logs = [], asked = []
    socket.onmessage = (m) => {
      const d = JSON.parse(m.data), w = waiting.get(d.id); waiting.delete(d.id)
      if (d.method === 'Runtime.exceptionThrown') logs.push(`页面报错：${d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text}`)
      if (d.method === 'Runtime.consoleAPICalled') logs.push(`${d.params.type}：${d.params.args.map((a) => a.value ?? a.description).join(' ')}`)
      if (d.method === 'Log.entryAdded') logs.push(`${d.params.entry.source} ${d.params.entry.level}：${d.params.entry.text} ${d.params.entry.url ?? ''}`)
      if (d.method === 'Network.requestWillBeSent') asked.push(d.params.request.url)
      if (d.error) w?.[1](new Error(d.error.message)); else w?.[0](d.result)
    }
    const send = (method, params = {}) => new Promise((ok, no) => { waiting.set(++n, [ok, no]); socket.send(JSON.stringify({ id: n, method, params })) })
    for (const x of ['Page', 'Runtime', 'Log', 'Network']) await send(`${x}.enable`)
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    const run = async (code) => { const r = await send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value }
    const until = async (code, what = code, ms = 6000) => { const end = Date.now() + ms; for (;;) { const v = await run(code).catch(() => null); if (v) return v; if (Date.now() > end) throw new Error(`等不到：${what}\n页面：${(await run('document.body.innerText').catch(() => '')).slice(0, 600)}\n记录：${logs.slice(-6).join('\n')}`); await wait(25) } }
    /** 找元素：选择器，或者「选择器|文字」。 */
    const find = (q) => { const [css, text] = q.split('|'); return `[...document.querySelectorAll(${JSON.stringify(css)})].find((e) => e.getClientRects().length > 0 ${text ? `&& e.textContent.includes(${JSON.stringify(text)})` : ''})` }
    const mouse = async (x, y, count = 1) => { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); for (let i = 1; i <= count; i++) for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: i }) }
    const point = async (q) => { await until(`!!${find(q)}`, `「${q}」出现`); return run(`(() => { const e = ${find(q)}; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`) }
    return {
      send, run, until, logs, asked, find,
      go: async (url) => { await send('Page.navigate', { url: 'about:blank' }); await send('Page.navigate', { url }); await until(`location.href !== 'about:blank' && document.readyState === 'complete'`) },
      size: (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false }),
      click: async (q, count) => { const [x, y] = await point(q); await mouse(x, y, count) },
      hover: async (q) => { const [x, y] = await point(q); await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }) },
      away: () => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 }),
      type: (text) => send('Input.insertText', { text }),
      key: async (key, code = key) => { const v = { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40 }[key]; for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: v, ...(key === 'Enter' && type === 'keyDown' && { text: '\r' }) }) },
      text: () => run('document.body.innerText'),
      shot: async (file) => { await run('document.fonts.ready.then(() => new Promise((ok) => setTimeout(ok, 220)))'); fs.writeFileSync(file, Buffer.from((await send('Page.captureScreenshot', file.endsWith('.webp') ? { format: 'webp', quality: 88 } : { format: 'png' })).data, 'base64')) },
      close: () => { socket.close(); return fetch(`http://${host}/json/close/${t.id}`).then(() => undefined) }
    }
  }
  return { page, close: async () => { process.off('exit', kill); const gone = new Promise((ok) => chrome.once('exit', ok)); kill(); await gone; fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } }
}
