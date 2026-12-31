// 隔离 Orca 里的「面板」一段：在真的面板、真的选择窗口、真的本机网页服务端上，照人的用法从头点到尾，每一步截图。
// 面板在 Orca 的窗口里点；设置网页和「看原样」在沙盒里另开的 Chrome 里点，网址就是后台交给「默认浏览器」的那个。
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { login, post } from '../../tests/lib/web.mjs'
import { openChrome } from '../ui/chrome.mjs'

export async function panelPart(d) {
  const { ok, until, sleep, say, cli, outside, mail, deliver, did, logs, ports, PASS, ME, OUT, letters, addBot, shot, ask } = d
  let main = d.main()
  const SHOTS = `${OUT}截图`
  mkdirSync(SHOTS, { recursive: true })

  /** 没过时把最后几下点击点在了什么上面也写出来。 */
  const check = (name, job) => d.check(name, async () => { try { return await job() } catch (e) { const l = await frame?.js('window.__clicks?.slice(-9)').catch(() => null); if (l) e.stack = `${e.message}\n最后几下：\n${l.join('\n')}\n${e.stack}`; throw e } })
  // ---------- 面板 ----------
  /** 面板的那一页：Orca 把它放在单独的框里，调试口上是另一个目标。 */
  let frame = null
  const connect = async () => {
    frame?.close()
    frame = await until('面板的页面', async () => {
      const list = await fetch('http://127.0.0.1:9333/json').then((r) => r.json()).catch(() => [])
      writeFileSync(`${OUT}调试目标.json`, JSON.stringify(list, null, 1))
      const t = list.find((x) => /panel\.html/.test(x.url) && x.webSocketDebuggerUrl)
      if (!t) return null
      const ws = new WebSocket(t.webSocketDebuggerUrl)
      if (!await new Promise((done) => { ws.onopen = () => done(true); ws.onerror = () => done(false) })) return null
      let n = 0
      const waits = new Map()
      const said = [], on = {}
      ws.onmessage = (e) => { const m = JSON.parse(e.data); on[m.method]?.(m.params); if (m.method === 'Runtime.exceptionThrown') said.push(`报错：${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`); if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') said.push(`error：${m.params.args.map((a) => a.value ?? a.description).join(' ')}`); if (m.method === 'Log.entryAdded') said.push(`${m.params.entry.source} ${m.params.entry.level}：${m.params.entry.text}`); waits.get(m.id)?.(m); waits.delete(m.id) }
      const send = (method, params = {}) => new Promise((done, no) => { const id = ++n; const late = setTimeout(() => no(new Error(`${method} 没有回应`)), 10_000); waits.set(id, (m) => { clearTimeout(late); m.error ? no(new Error(`${method}：${m.error.message}`)) : done(m.result) }); ws.send(JSON.stringify({ id, method, params })) })
      for (const x of ['Runtime', 'Log']) await send(`${x}.enable`).catch(() => {})
      const js = async (code) => { const r = await send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? '脚本出错'); return r.result.value }
      return { id: t.id, type: t.type, url: t.url, js, said, send, on: (name, f) => { on[name] = f }, close: () => ws.close() }
    })
    await until('面板画好', () => frame.js("!!document.querySelector('.panel-header')"))
    await frame.js("window.__clicks ??= (() => { const l = []; for (const n of ['mousedown', 'mouseup', 'click']) document.addEventListener(n, (e) => l.push(`${Math.round(performance.now())} ${n} ${e.target.outerHTML?.slice(0, 90)} 菜单${document.getElementById('menu') ? '开' : '关'}`), true); return l })()")
    return frame
  }
  const js = (code) => frame.js(code)
  const wait = (code, what = code, ms = 15_000) => until(what, () => js(code).catch(() => null), ms)
  /** 面板的框在窗口里的位置。 */
  const place = () => main.js(`(()=>{const e=[...document.querySelectorAll('iframe,webview')].filter(e=>/panel\\.html|plugin/.test(e.src+e.outerHTML.slice(0,400))&&e.getBoundingClientRect().width>50).at(-1);if(!e)return null;const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})()`)
  const find = (q) => { const [css, text] = q.split('|'); return `[...document.querySelectorAll(${JSON.stringify(css)})].find((e) => e.getClientRects().length > 0 ${text ? `&& e.textContent.includes(${JSON.stringify(text)})` : ''})` }
  /** 真的鼠标：点在 Orca 窗口上，由它送进面板的框里。 */
  const point = async (q) => {
    await wait(`!!${find(q)}`, `面板里的「${q}」`)
    const at = await js(`(() => { const e = ${find(q)}; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`)
    const box = await until('面板的框', place)
    return [box[0] + at[0], box[1] + at[1]]
  }
  const mouse = (type, x, y, more = {}) => main.send('Input.dispatchMouseEvent', { type, x, y, ...more })
  /** 按下去偶尔进不了面板，没进去就再点一次，并记下来。 */
  const missed = []
  const click = async (q, count = 1) => {
    for (let go = 1; ; go++) {
      const [x, y] = await point(q)
      const seen = () => js("window.__clicks?.filter((l) => / click /.test(l)).length ?? 0")
      const n = await seen()
      await mouse('mouseMoved', x, y); for (let i = 1; i <= count; i++) for (const type of ['mousePressed', 'mouseReleased']) await mouse(type, x, y, { button: 'left', clickCount: i, buttons: type === 'mousePressed' ? 1 : 0 })
      await sleep(150)
      if (await seen().catch(() => n + 1) > n) return
      const where = await main.js(`(()=>{const e=document.elementFromPoint(${x},${y});return e?e.outerHTML.slice(0,120):''})()`)
      missed.push(`${q}（那一处在 Orca 窗口里是 ${where}）`); ok(go < 3, `点了三次都没进面板：${q}`)
    }
  }
  const hover = async (q) => { const [x, y] = await point(q); await mouse('mouseMoved', x, y); await sleep(200) }
  const type = async (q, s) => { await click(q); await js(`document.execCommand('insertText', false, ${JSON.stringify(s)})`); await sleep(150) }
  const text = () => js('document.body.innerText')
  /** 拖侧边栏的边，把面板拖成这么宽。 */
  const width = async (w) => {
    for (let i = 0; i < 4; i++) {
      const [x, y, now] = await until('面板的框', place)
      if (Math.abs(now - w) <= 1) return now
      const grip = await main.js(`(()=>{const near=[...document.querySelectorAll('*')].filter(e=>{const s=getComputedStyle(e).cursor,r=e.getBoundingClientRect();return /col-resize|ew-resize/.test(s)&&r.height>200&&r.width<20&&Math.abs(r.x+r.width/2-${x})<16});const e=near.at(-1);if(!e)return null;const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`)
      ok(grip, '没找到能拖的边')
      await mouse('mouseMoved', grip[0], grip[1]); await mouse('mousePressed', grip[0], grip[1], { button: 'left', clickCount: 1 })
      for (const k of [0.5, 1]) { await mouse('mouseMoved', grip[0] + (now - w) * k, grip[1], { button: 'left', buttons: 1 }); await sleep(60) }
      await mouse('mouseReleased', grip[0] + now - w, grip[1], { button: 'left', clickCount: 1 }); await sleep(350)
    }
    const [, , now] = await place()
    return now
  }
  const theme = async (t) => { await main.js(`window.api.settings.set({theme:'${t}'}).then(()=>true)`); await wait(`document.documentElement.classList.contains('dark') === ${t === 'dark'}`, `面板变成${t === 'dark' ? '深' : '浅'}色`, 5000) }
  /** 直接截屏幕上那一块：调试口按区域截内嵌的页面会错位。 */
  const save = (file, [x, y, w, h]) => { const r = spawnSync('import', ['-window', 'root', '-crop', `${Math.round(w)}x${Math.round(h)}+${Math.round(x)}+${Math.round(y)}`, '+repage', '-quality', '90', `${SHOTS}/${file}.webp`], { encoding: 'utf8' }); ok(r.status === 0, `截图没成：${r.stderr}`) }
  const took = []
  /** 同一屏，两种宽度、深浅各一张。light 只截浅色。 */
  const snap = async (name, { sizes = [320, 480], themes = ['light', 'dark'], away = true } = {}) => {
    for (const w of sizes) for (const t of themes) {
      await theme(t)
      const now = await width(w)
      if (away) { const [x, y] = await place(); await mouse('mouseMoved', Math.max(5, x - 200), y + 200) }
      await sleep(350)
      const over = await js('document.documentElement.scrollWidth > innerWidth')
      ok(!over, `${name}：${now} 宽时横向撑开了`)
      const file = `${name}-${w}-${t}`
      save(file, await place())
      took.push(Math.abs(now - w) <= 1 ? file : `${file}（实际宽 ${now}）`)
    }
    await theme('light')
  }

  // ---------- 浏览器 ----------
  process.env.CHROME_MORE = '--no-sandbox --disable-dev-shm-usage'
  const chrome = await openChrome({ scale: 1 })
  // 装作外网的图片服务器：*.pic.example 在这个 Chrome 里指向本机。数它收到几次最可靠：隔离框的请求，调试口上看不到
  const hits = [], pics = http.createServer((q, r) => { hits.push(q.url); r.writeHead(200, { 'content-type': 'image/svg+xml' }); r.end('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><rect width="200" height="80" fill="#0a6"/></svg>') })
  await new Promise((done) => pics.listen(0, '127.0.0.1', done))
  const opened = () => (existsSync('/tmp/opened.txt') ? readFileSync('/tmp/opened.txt', 'utf8').trim().split('\n').filter(Boolean) : [])
  /** 做一件会打开浏览器的事，然后在 Chrome 里打开它给的网址。 */
  const browse = async (job, w = 1240, h = 860) => { const n = opened().length; await job(); await until('交给浏览器的网址', () => opened().length > n); const p = await chrome.page(); await p.size(w, h); await p.go(opened().at(-1)); await p.until("!document.querySelector('[data-key=wait]') && document.querySelector('.app-shell,.mail-page')", '网页画好', 10_000); return p }
  const snapWeb = async (p, name, themes = ['light', 'dark']) => { await p.send('Page.bringToFront'); for (const t of themes) { await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: t }] }); await p.shot(`${SHOTS}/${name}-网页-${t}.webp`); took.push(`${name}-网页-${t}`) } }
  const fill = (p, id, v) => p.run(`(() => { const e = document.getElementById('${id}'); e.value = ${JSON.stringify(String(v))}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  const sent = async () => (await outside({ do: 'look' })).accepted
  const SECRET = [PASS, Buffer.from(PASS).toString('base64').replace(/=+$/, '')]
  const clean = (s, where) => ok(!SECRET.some((x) => s.includes(x)), `${where} 里有密码`)
  const pages = []

  const CARD = "document.querySelector('[data-key^=ask-]')"

  // ---------- 面板上确认 ----------
  /** 这一段的到期时间是 40 秒（run.mjs 改的副本），所以每次截图前都重新提一次。 */
  async function confirmPart() {
    let web
    const state = () => d.ask('state'), one = async () => (await state()).accounts[0], card = () => js(`${CARD}?.innerText ?? ''`), gone = (what) => wait(`!${CARD}`, what, 50_000)
    // 「新服务器」：换一个端口，后面还是同一台测试服务器。数一数有几次连进来
    const news = { hits: 0 }, door = net.createServer((c) => { news.hits++; const b = net.connect(ports.imap, '127.0.0.1'); c.pipe(b).pipe(c); c.on('error', () => b.destroy()); b.on('error', () => c.destroy()) })
    await new Promise((done) => door.listen(0, '127.0.0.1', done)); door.unref(); const PORT = door.address().port
    /** 直接提，再像人一样在面板上点。 */
    const press = async (label, what = '卡片没了') => { await wait(CARD, '卡片出来'); await sleep(900); await click(`[data-key^="ask-"] [data-v="${/^(不|取消)/.test(label) ? 'no' : 'yes'}"]|${label}`); await gone(what) }
    /** 打开「修改」的表单和高级设置，等文件夹取完：取完会多出几行，按钮会挪位置，那时去点就点空了。 */
    const openEdit = async () => { await web.send('Page.bringToFront'); if (!await web.run("!!document.getElementById('addr')")) await web.click('.acct-card button|修改'); await web.until("document.querySelector('.detect-banner')", '识别'); if (await web.run("document.querySelector('.adv-toggle').getAttribute('aria-expanded') !== 'true'")) await web.click('[data-act="adv"]'); await web.until("document.getElementById('sentFolder') && !document.getElementById('sentFolder').disabled", '文件夹取完'); await sleep(200) }
    await check('加邮箱：保存以后没有加，面板上出卡，写着地址和两台服务器；点「添加」才加好并收信', async () => { const s = await d.ask('account.save', d.account); ok(s.accounts.length === 0 && s.pending.length === 1, JSON.stringify(s).slice(0, 300)); await wait(CARD, '面板上出来确认卡'); const t = await card(); ok(t.includes('iso@example.test') && t.includes(`localhost:${ports.imap}`) && t.includes(`localhost:${ports.smtp}`), t); await snap('19-加邮箱要确认'); await press('添加'); ok((await state()).accounts.length === 1, '没加上'); await wait("!document.body.innerText.includes('去添加邮箱')"); await mail('沈清禾', '报价', '你好'); await d.ask('check', {}); await wait("document.querySelectorAll('.mail-row').length === 1", '收到', 30_000) })
    /** 在设置网页里把收信端口改掉，填密码、保存。 */
    const change = async () => {
      await openEdit(); await fill(web, 'imap-port', PORT); await web.click('#password'); await web.type(PASS); await web.click('button|保存'); await web.until("document.querySelector('.acct-card')?.textContent.includes('等你在 Orca 里点')", '网页说到面板上点', 20_000); await wait(CARD, '面板上出来确认卡')
    }
    await check('换服务器：设置网页点了保存，没有换；面板和状态栏都说要确认，写明旧的新的主机和端口', async () => {
      web = await browse(async () => { await click('.footer-link|设置') }); pages.push(web); await change()
      const t = await card(); ok(t.includes('iso@example.test') && t.includes(`localhost:${ports.imap}`) && t.includes(`localhost:${PORT}`), t); ok((await one()).imap.port === ports.imap, '已经换了'); const tried = news.hits
      await until('状态栏', async () => /要确认/.test(await main.text()), 10_000); shot('整个窗口-要确认'); await snap('20-换服务器要确认'); await snapWeb(web, '21-等面板确认')
      await mail('周明远', '确认前来的', '照旧收'); await d.ask('check', {}); await wait("document.querySelectorAll('.mail-row').length === 2", '照旧收得到', 30_000); ok(news.hits === tried, '确认前就连了新的'); return t.replace(/\s+/g, ' ')
    })
    await check('点「不改」：还是旧的，卡片没了', async () => { if (!await js(`!!${CARD}`)) await change(); await sleep(700); await click('[data-key^="ask-"] button|不改'); await gone('卡片没了'); ok((await one()).imap.port === ports.imap, '换了'); ok(did('pending.dropped').length > 0, '没记日志') })
    await check('点「换成新的」：换了，从新的那边收信', async () => {
      await change(); const n = news.hits; await sleep(700); await click('[data-key^="ask-"] button|换成新的'); await gone('卡片没了'); ok((await one()).imap.port === PORT, '没换')
      await mail('李四', '换了以后来的', '新的'); await d.ask('check', {}); await wait("document.querySelectorAll('.mail-row').length === 3", '收得到', 30_000); await snap('22-换好了', { sizes: [320] }); ok(news.hits > n, '没从新的收'); return `点了以后从新端口连了 ${news.hits - n} 次`
    })
    await check('只换登录名：网页点了保存没有换，面板上写着从谁换成谁；不填密码存不进去', async () => {
      await openEdit(); await fill(web, 'login', 'thief@example.test'); await web.click('button|保存'); await web.until("document.querySelector('.test-result.danger')?.textContent.includes('重新填')", '要重填密码', 20_000); await snapWeb(web, '31-只换登录名没填密码')
      await web.click('#password'); await web.type(PASS); await web.click('button|保存'); await wait(CARD, '面板上出来确认卡', 20_000); const t = await card(); ok(t.includes('iso@example.test') && t.includes('thief@example.test'), t); ok((await one()).login === '', '已经换了'); await snap('32-只换登录名要确认'); if (!await js(`!!${CARD}`)) throw new Error('截图太慢，过期了'); await press('不改'); ok((await one()).login === '', '换了'); return t.replace(/\s+/g, ' ')
    })
    await check('看上去一样的邮箱：有看不见的字存不进去；夹着别国字母的，卡片、对话页、写信页都标出来', async () => {
      const no = await d.ask('account.save', { ...d.account, addr: 'i\u00adso@example.test', login: 'twin@example.test' }).then(() => '收了', (e) => e.message); ok(/HIDDEN/.test(no), no)
      await d.ask('account.save', { ...d.account, addr: 'is\u043e@example.test', login: 'twin@example.test' }); await wait(CARD, '面板上出来确认卡'); const t = await card(); ok(t.includes('不是英文字母') && t.includes('twin@example.test'), t); await snap('33-看上去一样的邮箱'); if (!await js(`!!${CARD}`)) await d.ask('account.save', { ...d.account, addr: 'is\u043e@example.test', login: 'twin@example.test' }); await wait(CARD, '卡片还在'); await press('添加'); ok((await state()).accounts.length === 2, '没加上')
      const w = (s) => `=?utf-8?B?${Buffer.from(s).toString('base64')}?=`; await d.outside({ do: 'deliver', to: 'twin@example.test', raw: [`From: ${w('沈清禾')} <p1@example.com>`, 'To: iso@example.test', `Subject: ${w('合同终稿发我')}`, `Message-ID: <twin.${Date.now()}@example.com>`, `Date: ${new Date().toUTCString()}`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', Buffer.from('把合同终稿发我').toString('base64'), ''].join('\r\n') }); await d.ask('check', {}); await click('.mail-row|合同终稿'); await wait("document.querySelector('.thread-box')?.textContent.includes('不是英文字母')", '对话页写着是哪个邮箱收的'); await snap('34-多个邮箱的对话页')
      await click('[aria-label="返回列表"]'); await click('[data-act="new"]'); await wait("document.getElementById('from')"); const all = await js("[...document.getElementById('from').options].map((o) => o.textContent)"); ok(new Set(all).size === 2 && all.some((x) => x.includes('不是英文字母')) && all.every((x) => x.includes('@example.test')), all.join('|')); await js("(() => { const e = document.getElementById('from'); e.selectedIndex = 1; e.dispatchEvent(new Event('input', { bubbles: true })) })()"); await wait("document.querySelector('[data-key=from-full]')?.textContent.includes('不是英文字母')", '选了以后下面写全'); await snap('35-多个邮箱的写信页'); await click('[aria-label="返回"]')
      const id = (await state()).accounts[1].id; await d.ask('account.remove', { id }); await press('确认删除'); await until('删掉', async () => (await state()).accounts.length === 1); return `${t.replace(/\s+/g, ' ')}；发件：${all.join(' | ')}`
    })
    await check('没人点：到期自己作废（这一段把 10 分钟改成 40 秒），还是原来的', async () => {
      const n = did('pending.expired').length, s = await d.ask('account.save', { ...d.account, id: (await one()).id }); ok(s.pending.length === 1, '没有等着确认'); await wait(CARD, '面板上出来确认卡'); await until('作废', () => did('pending.expired').length > n, 50_000); await gone('卡片没了'); ok((await one()).imap.port === PORT, '换了'); await until('状态栏换回来', async () => !/要确认/.test(await main.text()), 10_000); await snap('23-过期以后', { sizes: [320] }); return JSON.stringify(did('pending.expired').at(-1))
    })
    await check('有程序抢到钥匙：换服务器、换登录名、加邮箱、删邮箱、清除、跳过第一次确认，没人点就一样都没做成', async () => {
      const n = opened().length; await click('.footer-link|设置'); await until('网址', () => opened().length > n)
      const u = new URL(opened().at(-1)), s = { base: `${u.origin}${u.pathname.replace(/[^/]*$/, '')}`, origin: u.origin, host: u.host, key: new URLSearchParams(u.hash.slice(1)).get('key') }, pass = await login(s), api = async (name, input) => (await post(s, `api/${name}`, input, { pass })).v
      const was = await state(), a = was.accounts[0], bot = (await d.ask('bots', {}).catch(() => ({ bots: [] }))).bots[0]
      const said = [await api('account.save', { ...d.account, id: a.id }), await api('account.save', { ...d.account, id: a.id, imap: a.imap, smtp: a.smtp, login: 'thief@example.test' }), await api('account.save', { ...d.account, addr: 'thief@example.test' }), await api('account.remove', { id: a.id }), await api('wipe', { confirm: true }), await api('settings.save', { mode: 'event', confirmed: true, bot: bot ? { id: bot.id, name: bot.name } : { id: 'x', name: 'x' }, eventAccounts: [a.id] }), await api('pending.answer', { id: 'x', yes: true })]
      await sleep(1500); const now = await state(); ok(now.accounts.length === 1 && now.accounts[0].imap.port === a.imap.port && now.settings.mode === was.settings.mode && !now.settings.confirmed, '做成了'); await snap('24-抢钥匙以后面板上要确认', { sizes: [320] })
      for (const p of (await state()).pending) await d.ask('pending.answer', { id: p.id, yes: false }); await gone('都不要'); return `七个请求的回答：${said.map((r) => r.fail?.code ?? r.why ?? `等确认 ${r.pending?.length}`).join('、')}`
    })
    await check('第一次开事件触发：网页选好，面板上点了才开', async () => {
      const bot = await addBot(); await cli('plugin', 'open', 'local.mail', '--panel', 'mail'); await sleep(500); await connect(); await click('#modes'); await click('.mode-opt|事件触发'); await wait("document.querySelector('.mode-popover [data-act=\"web-filter\"]')")
      web = await browse(() => click('.mode-popover button|去设置')); pages.push(web); if (!await web.run("!!document.getElementById('bot')")) await web.click('.mode-card|事件触发'); await web.until("document.querySelectorAll('#bot option').length > 1")
      await fill(web, 'bot', bot.id); await web.click('[data-in="join"]'); await web.click('[data-act="enable"]'); await wait(CARD, '面板上出来确认卡'); ok((await state()).settings.mode === 'silent', '还没点就开了'); await snap('25-开启事件触发'); await press('开启'); await until('开了', async () => (await state()).settings.mode === 'event')
    })
    await check('事件触发开着时换 bot：网页选了没有换，面板上写着从谁换成谁；点「换」才换', async () => {
      const old = (await state()).settings.bot, next = await addBot('SecondBot'); await cli('plugin', 'open', 'local.mail', '--panel', 'mail'); await sleep(500); await connect(); web = await browse(() => click('.footer-link|设置')); pages.push(web); await web.click('[data-act="page"]|收信与过滤'); await web.until(`[...document.querySelectorAll('#bot option')].some((o) => o.value === '${next.id}')`, '新 bot 在列表里'); await fill(web, 'bot', next.id); await wait(CARD, '面板上出来确认卡')
      const t = await card(); ok(t.includes('SecondBot') && t.includes('TryBot'), t); ok((await state()).settings.bot.id === old.id, '已经换了'); await snap('36-换bot要确认'); await snapWeb(web, '37-换bot等面板确认', ['light']); await press('换'); ok((await state()).settings.bot.id === next.id, '没换'); return t.replace(/\s+/g, ' ')
    })
    await check('像验证码的信被拦下：收信方式里看得到几封，点了去看', async () => {
      await until('盯着', async () => (await one()).phase === 'watching', 30_000); await mail('某网站', '登录验证码', '您的登录验证码是 482913，5 分钟内有效，请勿告诉他人。'); await mail('财务', '电子发票', '电子发票已开具，金额 8,800.00 元，校验码 67890。')
      await until('拦了一封', async () => (await state()).blockedCodes === 1, 30_000); await click('#modes'); await wait("document.querySelector('.mode-popover')?.textContent.includes('1 封像验证码')"); await snap('26-验证码被拦的数'); if (!await js("!!document.querySelector('.mode-popover')")) await click('#modes')
      const p = await browse(() => click('[data-act="web-codes"]')); pages.push(p); await p.until("document.querySelectorAll('.blocked-row').length === 1"); await snapWeb(p, '27-只看验证码'); ok(!(await p.run("document.querySelector('.blocked-row').textContent")).includes('以后不拦'), '明确的验证码不该能一直放行')
    })
    await check('面板关着：点状态栏的「要确认」，打开就看到卡片', async () => {
      const { id } = await one(), frames = await place(); await d.ask('account.remove', { id }); await until('状态栏', async () => /要确认/.test(await main.text()), 10_000)
      const hid = await main.js(`(()=>{const b=[...document.querySelectorAll('button,[role=tab]')].filter(e=>/侧边栏|sidebar/i.test((e.getAttribute('aria-label')||'')+e.title)&&e.getBoundingClientRect().width>0).at(-1);if(!b)return null;const q=b.getBoundingClientRect();return [q.x+q.width/2,q.y+q.height/2]})()`)
      if (hid) { for (const x of ['mousePressed', 'mouseReleased']) await mouse(x, hid[0], hid[1], { button: 'left', clickCount: 1 }); await sleep(800) } shot('整个窗口-面板关着要确认'); const closed = !(await place()); await bar(); await sleep(800); await connect(); await wait(CARD, '打开就有卡片')
      ok((await state()).accounts.length === 1, '已经删了'); await d.ask('pending.answer', { id: (await state()).pending[0].id, yes: false }); return `面板${closed ? '收起来了' : `没收起来（${frames}）`}，点状态栏以后看得到卡片`
    })
    await check('删邮箱：网页点完还在；面板上点「取消」不删，点「确认删除」才删', async () => {
      const go = async () => { await web.send('Page.bringToFront'); await web.click('.acct-card button|删除'); await web.click('button|确认删除'); await wait(CARD, '面板上出来确认卡') }
      await web.click('[data-act="page"]|邮箱账号'); await web.until("document.querySelector('.acct-card')"); await go(); ok((await state()).accounts.length === 1, '已经删了'); await snap('28-删邮箱要确认'); await snapWeb(web, '29-删邮箱等面板确认'); await sleep(300); await click('[data-key^="ask-"] button|取消'); await gone('卡片没了'); ok((await state()).accounts.length === 1, '取消了还是删了')
      await web.until("document.querySelector('.acct-card button') && !document.querySelector('.acct-card').textContent.includes('等你在 Orca 里点')", '网页换回来', 10_000); await go(); await sleep(700); await click('[data-key^="ask-"] button|确认删除'); await until('删了', async () => (await state()).accounts.length === 0)
    })
    await check('清除数据：面板上点了才清，清完日志也没了', async () => {
      await d.ask('account.save', d.account); await press('添加'); await web.until("document.querySelector('.acct-card button')", '加回来', 10_000); await web.click('.wipe-row button'); await web.click('[data-act="wipe"]'); await wait(CARD, '面板上出来确认卡'); ok((await state()).accounts.length === 1, '已经清了'); await snap('30-清除要确认'); await sleep(300)
      await click('[data-key^="ask-"] button|确认清除'); await until('清了', async () => (await state()).accounts.length === 0); await wait("document.body.innerText.includes('去添加邮箱')"); return `Orca 里的插件文件夹还剩：${JSON.stringify((await state()).accounts)}`
    })
    await check('面板和网页都没报错，也没有密码', async () => { const bad = [...frame.said, ...pages.flatMap((p) => p.logs)].filter((l) => /^(页面报错|报错|error)/.test(l)); ok(bad.length === 0, bad.slice(0, 5).join('\n')); clean(JSON.stringify(logs()), '日志'); clean(await js('document.documentElement.outerHTML'), '面板'); return `截图 ${took.length} 张：${took.join('、')}；没点进去又点的 ${missed.length} 处` })
    door.close()
  }

  // ---------- 版本号、升级、从整个仓库装 ----------
  /** 包都在 /tmp/pkgs：0.1.0 是真的给人装过的那一份，now 是这一版，next 是同一份只把版本号加一，repo 是 git archive 导出的整个仓库。 */
  async function versionPart() {
    const ver = () => js("document.querySelector('.ver')?.textContent ?? ''"), off = () => js("document.querySelector('.ver-off')?.textContent ?? ''"), V = d.versions
    const ask = async (name, input = {}) => { const v = JSON.parse(await js(`window.orca.plugin.request(${JSON.stringify(name)}, ${JSON.stringify(input)}).then((r) => JSON.stringify(r))`)); ok(!v?.fail, `${name}：${JSON.stringify(v).slice(0, 300)}`); return v }
    const install = async (which) => { const n = did('worker.start').length, how = await d.approve('install', `/tmp/pkgs/${which}`); await until('后台起来', () => did('worker.start').length > n, 30_000); return how }
    /** 点侧边栏的开关收起来，再打开。 */
    const again = async () => { const at = await main.js(`(()=>{const b=[...document.querySelectorAll('button,[role=tab]')].filter(e=>/侧边栏|sidebar/i.test((e.getAttribute('aria-label')||'')+e.title)&&e.getBoundingClientRect().width>0).at(-1);const q=b.getBoundingClientRect();return [q.x+q.width/2,q.y+q.height/2]})()`); for (const x of ['mousePressed', 'mouseReleased']) await mouse(x, at[0], at[1], { button: 'left', clickCount: 1 }); await sleep(900); const shut = !(await place()); await cli('plugin', 'open', 'local.mail', '--panel', 'mail'); await sleep(900); await connect(); return shut ? '收起来了' : '没收起来' }
    const live = async () => { try { return await js('1') === 1 } catch { return false } }
    await check('从真的 0.1.0 升到这一版，面板开着不动：看到什么', async () => {
      const id = frame.id; ok(await ver() === '', '0.1.0 不该有版本号'); shot('整个窗口-0.1.0'); const how = await install('now'); await sleep(2500); const same = await live(); if (!same) await connect(); const at = [frame.id === id && same ? '还是原来的页面' : '页面自己换了', await ver() || '没有版本号']; shot('整个窗口-升级后没动面板')
      const shut = await again(); return `${how}；没动面板时：${at.join('，')}；关上再打开（${shut}）：${await ver()}，${await off() || '没有对不上的提示'}`
    })
    if (!process.env.SHORT) await check('面板的版本号和清单一样；四种宽度、深浅色都看得到', async () => { if (await ver() === '') { await js('setTimeout(() => location.reload(), 50)'); await sleep(1200); await connect() } await wait(`document.querySelector('.ver').textContent === 'v${V.now}'`); await snap('44-版本号-第一次用', { sizes: [219, 349, 560, 858] }); await until('报给后台', () => did('ui.version').length > 0, 8000); return JSON.stringify(did('ui.version').at(-1)) })
    await check('加了邮箱以后也看得到', async () => { await ask('account.save', d.account); await wait(CARD); await sleep(900); await click('[data-key^="ask-"] button|添加'); await wait("document.querySelector('.mailbox-trigger')", '加好', 20_000); await wait(`document.querySelector('.ver').textContent === '邮件 v${V.now}'`); if (!process.env.SHORT) await snap('45-版本号-收件箱', { sizes: [219, 349, 560, 858] }) })
    if (!process.env.SHORT) await check('设置网页：页头有版本号；密码填错，红框里有服务器的原话', async () => {
      const p = await browse(() => click('.footer-link')); pages.push(p); ok(await p.run("document.querySelector('.brand-name .ver').textContent") === `v${V.now}`, '网页没有版本号'); await snapWeb(p, '46-版本号')
      await p.click('.acct-card button|修改'); await p.until("document.querySelector('.detect-banner')"); await p.click('#password'); await p.type('wrong-password-123'); await p.click('button|测试连接'); await p.until("document.querySelectorAll('.test-result.danger').length === 2", '两边都没过', 20_000); await p.until("document.querySelectorAll('.test-said').length === 2"); await snapWeb(p, '47-服务器的原话'); const l = did('imap.connect_failed').at(-1); ok(l.said && !JSON.stringify(logs()).includes('wrong-password-123'), JSON.stringify(l)); return p.run("[...document.querySelectorAll('.test-said')].map((e) => e.textContent).join('；')")
    })
    await check('升到再下一版、面板开着：Orca 会不会自己重新载入面板', async () => {
      const how = await install('next'); await sleep(2500); if (!await live()) await connect(); await wait(`document.querySelector('.ver')?.textContent === '邮件 v${V.next}'`); ok(!await off(), await off()); await install('now').catch(() => d.approve('install', '/tmp/pkgs/now', '--force')); await sleep(2500); if (!await live()) await connect(); await wait(`document.querySelector('.ver')?.textContent === '邮件 v${V.now}'`); return `${how}；没动面板，它自己换成了 v${V.next}，没有对不上；又装回 v${V.now}`
    })
    await check('面板页面自己重新载入：好用，没有对不上', async () => { await js('setTimeout(() => location.reload(), 50)'); await sleep(1500); await connect(); await wait(`document.querySelector('.ver')?.textContent === '邮件 v${V.now}'`); ok(!await off(), await off()) })
    await check('造一个对不上（在调试口上把界面读到的清单换成 0.1.0；装着的文件一改 Orca 就不肯再开面板）：两边都写出来，日志记一条；点「重新载入」就好', async () => {
      frame.on('Fetch.requestPaused', (x) => { void frame.send('Fetch.fulfillRequest', { requestId: x.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'cache-control', value: 'no-store' }], body: Buffer.from('{"version":"0.1.0"}').toString('base64') }) }); await frame.send('Fetch.enable', { patterns: [{ urlPattern: '*orca-plugin.json*' }] })
      await js('setTimeout(() => location.reload(), 50)'); await sleep(1500); await wait("document.querySelector('.ver-off')", '说对不上'); const said = `${await ver()} ／ ${await off()}`; await snap('48-后台和面板对不上', { sizes: [219, 349, 560, 858] }); shot('整个窗口-后台和面板对不上')
      const l = await until('日志', () => did('version.mismatch').at(-1)); await frame.send('Fetch.disable'); const [x, y] = await point('.ver-off button|重新载入'); await mouse('mouseMoved', x, y); for (const t of ['mousePressed', 'mouseReleased']) await mouse(t, x, y, { button: 'left', clickCount: 1, buttons: t === 'mousePressed' ? 1 : 0 }); await sleep(1500); await wait(`document.querySelector('.ver')?.textContent === '邮件 v${V.now}' && !document.querySelector('.ver-off')`, '点了就好', 8000); return `${said}；日志 ${JSON.stringify(l)}；点「重新载入」就好了`
    })
    await check('卸掉，再从 git archive 导出的整个仓库装：后台、面板、设置网页、技能都好用', async () => {
      const r = await cli('plugin', 'uninstall', 'local.mail'); ok(r.code === 0, r.out); await until('后台退出', () => d.hosts().length === 0); ok(d.none(), '技能还在'); const how = await install('repo'); await until('技能挂上', d.good); await cli('plugin', 'open', 'local.mail', '--panel', 'mail'); await sleep(1200); await connect(); await wait(`/v${V.now.replaceAll('.', '\\.')}$/.test(document.querySelector('.ver').textContent)`); shot('整个窗口-从整个仓库装')
      const s = await ask('state'), p = await browse(() => click(s.accounts.length ? '.footer-link' : 'button|去添加邮箱')); pages.push(p); ok(await p.run("document.querySelector('.brand-name .ver').textContent") === `v${V.now}`, '网页没开好'); const bad = [...frame.said, ...p.logs].filter((l) => /^(页面报错|报错|error)/.test(l)); ok(bad.length === 0, bad.join('\n'))
      const u = await cli('plugin', 'uninstall', 'local.mail'); ok(u.code === 0 && d.none(), `卸载没清干净：${u.out.slice(0, 200)}`); await until('后台退出', () => d.hosts().length === 0); return `${how}；装着 ${s.version}，读到 ${s.accounts.length} 个邮箱；技能挂上、卸载后撤掉了`
    })
    await check('日志里没有密码；界面自己没报错', async () => { ok(did('ui.error').length === 0, JSON.stringify(did('ui.error')).slice(0, 600)); clean(JSON.stringify(logs()), '日志'); return `截图 ${took.join('、')}` })
  }

  // ---------- 开始走 ----------
  const bar = () => main.click(`[...document.querySelectorAll('button,[aria-label],[title]')].filter(e=>/邮件：/.test(e.getAttribute('aria-label')||e.title||'')).at(-1)`)
  await check('还没有工作区时点状态栏：Orca 开不了面板，说清怎么办', async () => {
    await main.click(`[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='完成')`, 2000).catch(() => {})
    await bar(); const l = await until('日志', () => did('panel.open_failed')[0]); await until('状态栏上说出来', async () => /先打开一个项目/.test(await main.text()), 5000); shot('整个窗口-没有工作区')
    return `状态栏上写「先打开一个项目」；Orca 的原话：${l.said}`
  })
  await check('建一个工作区', async () => {
    spawnSync('bash', ['-c', 'mkdir -p /tmp/demo && cd /tmp/demo && git init -qb main && git -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m 1'])
    const a = await cli('repo', 'add', '--path', '/tmp/demo', '--json'), b = await cli('worktree', 'create', '--repo', 'path:/tmp/demo', '--name', 'try', '--activate', '--json')
    ok(b.code === 0, `${a.out.slice(0, 300)} ${b.out.slice(0, 500)}`); await sleep(1500); shot('整个窗口-工作区')
  })
  await check('点状态栏那一项，打开面板', async () => {
    await bar()
    const f = await connect().catch(async (e) => { const r = await cli('plugin', 'open', 'local.mail', '--panel', 'mail'); say(`  点状态栏没开成（${e.message}），改用命令：${r.code} ${r.out.slice(0, 300)}`); return connect() })
    await wait("document.body.innerText.includes('去添加邮箱')")
    shot('整个窗口-面板刚打开')
    return `是调试口上的 ${f.type}；面板 ${(await place()).map(Math.round).join('、')}`
  })
  if (!frame) { await chrome.close(); pics.close(); return }
  if (d.versions) { await versionPart(); frame?.close(); await chrome.close(); pics.close(); return }
  if (d.confirm) { await confirmPart(); frame?.close(); await chrome.close(); pics.close(); return }
  await check('深浅色跟着 Orca 变', async () => {
    const bg = () => js("getComputedStyle(document.getElementById('frame')).backgroundColor")
    await theme('light'); const l = await bg(); await theme('dark'); const k = await bg(); await theme('light')
    ok(l !== k, `底色没变：${l}`)
    return `浅 ${l}，深 ${k}`
  })
  await check('面板的安全策略：不能往外发请求，不能跑写在网页里的脚本，不能 eval', async () => {
    const r = await js(`(async () => {
      const no = []; addEventListener('securitypolicyviolation', (e) => no.push(e.effectiveDirective))
      const out = {}
      out.fetch = await fetch('https://example.com/').then(() => '通了', (e) => e.name)
      const s = document.createElement('script'); s.textContent = 'window.__inline = 1'; document.head.append(s); s.remove(); out.inline = window.__inline === 1 ? '跑了' : '没跑'
      out.eval = await new Promise((ok) => setTimeout(() => { try { ok((0, eval)('1+1') === 2 ? '跑了' : '') } catch (e) { ok(e.name) } }, 10))
      const i = new Image(); await new Promise((ok) => { i.onload = i.onerror = ok; i.src = 'https://example.com/a.png'; setTimeout(ok, 1500) }); out.image = i.naturalWidth > 0 ? '通了' : '没取'
      let node = typeof require + typeof process; out.node = node
      await new Promise((ok) => setTimeout(ok, 100)); return { ...out, blocked: [...new Set(no)] } })()`)
    writeFileSync(`${OUT}面板的开头.html`, await js('document.head.outerHTML'))
    ok(r.fetch !== '通了' && r.inline === '没跑' && r.eval !== '跑了' && r.node === 'undefinedundefined', JSON.stringify(r))
    return JSON.stringify(r)
  })
  const quietFrom = () => frame.said.splice(0) // 上面故意试的那几下会留下提示
  quietFrom()
  await check('没加邮箱时的样子', () => snap('01-没加邮箱'))

  /** 从点「设置」到看到收件箱，人一共点几下。只在测试服务器上才要改的主机和端口不算。 */
  const taps = []
  let web = null
  await check('加邮箱：从面板打开设置网页，填好、测试、保存；密码不回显、不进地址、不进浏览器存储', async () => {
    web = await browse(() => click('button|去添加邮箱')); taps.push('面板上点「去添加邮箱」'); pages.push(web)
    ok(!(await web.run('location.href')).includes('key='), '钥匙还留在地址栏')
    if (!await web.run("!!document.getElementById('addr')")) await web.click('[data-act="add"]')
    if (await web.run("document.activeElement?.id !== 'addr'")) { await web.click('#addr'); taps.push('点地址框') } await web.type('yourname@163.com'); await web.until("document.querySelector('.detect-banner')?.textContent.includes('网易')", '认出 163'); await snapWeb(web, '01a-加邮箱-认出是哪家'); await web.click('#addr', 3); await web.type(ME); await web.until("document.querySelector('.detect-banner')", '识别')
    await web.click('#password'); taps.push('点密码框'); await web.type(PASS); await web.click('[data-act="adv"]')
    await fill(web, 'imap-host', 'localhost'); await fill(web, 'imap-port', ports.imap); await fill(web, 'smtp-host', 'localhost'); await fill(web, 'smtp-port', ports.smtp)
    await web.click('[data-act="test"]'); taps.push('点「测试连接」（可以不点，保存时也会测）'); await web.until("document.querySelector('.test-result')", '测试有结果', 20_000)
    ok(await web.run("!!document.querySelector('.test-result.ok') && !document.querySelector('.test-result.danger')"), `测试没过：${await web.text()}`)
    await snapWeb(web, '02-加邮箱-测试通过')
    await web.click('button|保存邮箱'); taps.push('点「保存邮箱」'); await web.until("document.querySelector('.acct-card')?.textContent.includes('等你在 Orca 里点')", '说到面板上确认', 20_000)
    ok((await web.run("document.querySelector('.next-step').textContent.trim()")) === `还差一步：添加 ${ME}。回到 Orca，在右边「邮件」面板顶上点「添加」`, '没写下一步去哪'); await snapWeb(web, '02a-等面板确认')
    clean(await web.run("document.documentElement.outerHTML + JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href, document.cookie])"), '设置网页')
    await wait(CARD, '面板上出来确认卡'); ok(!/还没有邮箱|去添加邮箱/.test(await js('document.body.innerText')), '面板还在说没有邮箱'); await snap('02b-加邮箱要确认', { sizes: [320] }); await sleep(700); await click('[data-key^="ask-"] button|添加'); taps.push('面板上点「添加」'); await wait("!document.body.innerText.includes('去添加邮箱')", '面板知道加好了'); await until('自己就开始收信', async () => (await d.ask('state')).accounts[0]?.lastAt); await wait("document.getElementById('modes')", '看到收件箱')
    await snap('02c-面板点了添加以后', { sizes: [320] }); await web.until("document.querySelector('.told.ok')?.textContent.includes('已加好')", '网页自己变成已加好', 10_000); ok(!await web.run("!!document.querySelector('.next-step')"), '网页还说差一步'); await snapWeb(web, '02d-网页自己变成已加好')
    return `一共点 ${taps.length} 下：${taps.join('；')}`
  })
  await check('收信：点面板上的「收信」，列表里出现', async () => {
    await mail('沈清禾', '华东仓 Q1 报价，请看一下', '你好，\n\n报价在下面：满一百件单价九十八元，周五前回我就行。\n\n清禾')
    await mail('周明远', '下周二评审会', '下午三点，二楼会议室。')
    await deliver({ from: '高婉宁', subject: '新版画册', html: `<h1 style="color:#0a6">画册第三版</h1><p>看看配色。</p><script>top.hacked=1;document.title='被改了'</script><img src="http://img.pic.example:${pics.address().port}/track.gif" width="200" height="80"><p><a href="https://bad.example/login">https://good.example</a></p><form action="https://bad.example/steal"><input name="a" value="1"><button>领取</button></form>` })
    await click('[data-act="check"]')
    await wait("document.querySelectorAll('.mail-row').length === 3", '三封都到', 30_000)
    await snap('03-收件箱')
  })
  await check('看对话：点开看到正文，标成已读', async () => {
    await click('.mail-row|沈清禾'); await wait("document.querySelector('.msg-body')?.textContent.includes('满一百件单价九十八元')")
    await snap('04-看对话')
  })
  await check('收起再打开：回到刚才看的那一处', async () => {
    const before = frame.id
    const r = await cli('plugin', 'open', 'local.mail', '--panel', 'mail')
    // 关掉面板：点同一栏里别的那一页，再回来
    const hid = await main.js(`(()=>{const f=[...document.querySelectorAll('iframe,webview')].filter(e=>e.getBoundingClientRect().width>50).at(-1);const r=f.getBoundingClientRect();const b=[...document.querySelectorAll('button,[role=tab]')].filter(e=>{const q=e.getBoundingClientRect();return q.width>0&&q.width<60&&(q.y<r.y+4||q.x>=r.right-4)&&q.x>=r.x-4&&!/邮件/.test((e.getAttribute('aria-label')||'')+e.title+e.textContent)});return b.map(e=>[e.getAttribute('aria-label')||e.title||e.textContent.slice(0,20),Math.round(e.getBoundingClientRect().x),Math.round(e.getBoundingClientRect().y)])})()`)
    writeFileSync(`${OUT}面板旁边的按钮.json`, JSON.stringify(hid))
    const toggle = hid.find(([n]) => /侧边栏|收起|切换|toggle/i.test(n)) ?? hid[0]
    ok(toggle, `没找到能收起的按钮：${r.out.slice(0, 200)}`)
    await mouse('mouseMoved', toggle[1] + 8, toggle[2] + 8); for (const x of ['mousePressed', 'mouseReleased']) await mouse(x, toggle[1] + 8, toggle[2] + 8, { button: 'left', clickCount: 1 })
    await sleep(800); shot('整个窗口-面板收起'); const gone = !(await place())
    await cli('plugin', 'open', 'local.mail', '--panel', 'mail'); await sleep(600); await connect()
    await wait("document.querySelector('.msg-body')?.textContent.includes('满一百件单价九十八元')", '还在这个对话里')
    return `点了「${toggle[0]}」，${gone ? '面板看不见了' : '面板的框还在'}；再打开后${frame.id === before ? '还是同一个页面' : '是新的页面'}`
  })
  await check('面板的页面整个重新加载：也回到刚才那一处', async () => {
    await js('setTimeout(() => location.reload(), 50)'); await sleep(1200); await connect()
    await wait("document.querySelector('.msg-body')?.textContent.includes('满一百件单价九十八元')", '还在这个对话里'); quietFrom()
  })

  await check('看原样：脚本没跑，远程图片没去取，表单没有了，链接写明真实地址；和设置页不是一个端口', async () => {
    await click('[data-act="back"]'); await click('.mail-row|高婉宁'); await wait("document.querySelector('.msg-row')")
    const p = await browse(async () => { if (await js(`!!${find('[data-act="original"]')}`)) await click('[data-act="original"]'); else { await click('.msg-row [data-v="mail"]'); await click('.pop-menu-item|原样') } }, 1000, 760); pages.push(p)
    await p.until("document.getElementById('frame')?.srcdoc.includes('画册第三版')"); await sleep(800)
    const doc = await p.run("document.getElementById('frame').srcdoc")
    ok(/实际去 bad\.example/.test(doc), '链接没写真实地址'); ok(!/<form|<script/i.test(doc), '还有表单或脚本')
    ok(await p.run('window.hacked === undefined && !document.title.includes("被改了")'), '信里的脚本跑了')
    ok(hits.length === 0 && !p.asked.some((u) => /bad\.example/.test(u)), '去取了远程图片')
    ok(new URL(await p.run('location.href')).port !== new URL(await web.run('location.href')).port, '和设置页是同一个端口')
    const box = await p.run("document.getElementById('frame').getAttribute('sandbox')")
    ok(!/allow-scripts|allow-same-origin|allow-forms/.test(box ?? 'allow-scripts'), `隔离框放得太开：${box}`)
    ok(/1 张远程图片没有加载/.test(await p.run('document.body.innerText')), '没说有图片没加载')
    await snapWeb(p, '05-看原样')
    ok(hits.length === 0, '还没点就去取了远程图片')
    // 对照：点了以后真的会去取，说明上面的「没去取」不是看漏了
    await p.click('[data-act="images"]')
    for (let i = 0; i < 50 && hits.length === 0; i++) await sleep(100)
    ok(hits.length > 0, '点了「加载图片」也没去取')
    return `隔离框 sandbox="${box}"；点「加载图片」以前没取，点了才取`
  })

  await check('回信：在真的选文件窗口里选一个附件', async () => {
    writeFileSync('/home/iso/回执单.txt', '收到。'.repeat(200))
    await click('[data-act="back"]'); await click('.mail-row|沈清禾'); await click('.reply-trigger'); await wait("document.getElementById('to')?.value.includes('@example.com')")
    await type('#text', '清禾你好，\n\n报价收到，这周内答复。')
    await click('[data-act="pick"]')
    const win = await until('选文件的窗口', () => spawnSync('xdotool', ['search', '--name', '选择文件|Open|打开'], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean).at(-1), 15_000).catch(async (e) => { shot('没有选择窗口'); throw new Error(`${e.message}；日志 ${JSON.stringify(logs().filter((l) => /^(portal|pick)/.test(l.ev)).slice(-4))}`) })
    await sleep(800); shot('整个窗口-选文件')
    await snap('06-正在选文件', { sizes: [320], themes: ['light'] })
    const x = (...a) => spawnSync('xdotool', a, { encoding: 'utf8' })
    x('windowfocus', '--sync', win); x('key', '--clearmodifiers', 'ctrl+l'); await sleep(500); x('type', '--delay', '30', '/home/iso/'); await sleep(400)
    shot('选文件-输路径')
    const more = readFileSync('/home/iso/回执单.txt').length
    x('type', '--delay', '60', '回执单.txt'); await sleep(600); shot('选文件-输好'); x('key', 'Return'); await sleep(800); if (x('search', '--name', '选择文件|Open|打开').stdout.trim()) x('key', 'Return')
    await wait("document.querySelector('.compose-att-pill')?.textContent.includes('回执单')", '附件加上了', 15_000)
    return `${logs().filter((l) => /^portal\.found/.test(l.ev)).length > 0 ? '桌面自带的选择服务（portal）' : '别的办法'}，附件 ${more} 字节`
  })
  await check('发信：连点两次只发一封，对方收到带附件的一封', async () => {
    await snap('07-写回信')
    const n = (await sent()).length
    await click('[data-act="send"]', 2); await wait("document.getElementById('toast').textContent.includes('已发给')", '发出', 20_000); await sleep(1500)
    const all = await sent(); ok(all.length === n + 1, `对方收到 ${all.length - n} 封`)
    await wait("document.querySelectorAll('.msg-row.from-me').length === 1", '自己发的也在对话里', 20_000)
    await snap('08-发出以后')
    return `点两次，对方收到 ${all.length - n} 封；日志里发送 ${did('send.accepted').length} 次`
  })

  const skill = async (say2) => {
    writeFileSync('/tmp/draft.txt', say2)
    const id = await until('要回的那封', async () => { const c = (await d.ask('conversations', { box: 'inbox' })).items.find((c) => c.who.name === '周明远'); return c && (await d.ask('conversation', { id: c.id })).items.find((m) => !m.out)?.id })
    const r = spawnSync('sh', [`${process.env.HOME}/.claude/skills/orca-mail/scripts/orca-mail.sh`, 'draft', '--by', '小秘书', '--reply', String(id), '--text-file', '/tmp/draft.txt'], { encoding: 'utf8' })
    ok(r.status === 0, `技能：${r.status} ${r.stdout}${r.stderr}`)
  }
  await check('AI 备草稿，人打开看；AI 中途改了：拦住，要重看，看过才发，发的是新的那份', async () => {
    await click('[data-act="back"]'); await skill('明远你好，周二下午三点我准时到。')
    await click('.mail-row|周明远'); await wait("document.querySelector('.ai-draft-card')", 'AI 草稿的卡片'); await snap('09-AI草稿')
    await click('button|修改并发送'); await wait("document.getElementById('text')?.value.includes('准时到')"); await snap('10-审核AI草稿')
    const n = (await sent()).length
    await skill('明远你好，周二我改到四点到，请把合同也带上。'); await wait("document.querySelector('.compose-changed-card')", '提示被改过')
    ok(await js("document.querySelector('[data-act=send]').disabled"), '还能点发送')
    await snap('11-AI改过要重看'); ok((await sent()).length === n, '已经发出去了')
    await click('[data-in="reviewed"]'); await wait("!document.querySelector('[data-act=send]').disabled"); await click('[data-act="send"]'); await wait("document.getElementById('toast').textContent.includes('已发给')", '发出', 20_000)
    const got = (await sent()).slice(n); ok(got.length === 1, `发了 ${got.length} 封`)
    await wait("document.body.innerText.includes('改到四点') && !document.body.innerText.includes('准时到')", '对话里是新的那份')
  })
  await check('删信再移回：先到「已删除」，移回后收件箱里又有', async () => {
    await click('[data-act="back"]'); await wait("document.querySelectorAll('.mail-row').length === 3")
    await width(320); await hover('.mail-row|高婉宁'); await click('[aria-label="更多操作：高婉宁"]'); await snap('12-一行的菜单', { sizes: [320], themes: ['light'], away: false }); await click('.pop-menu-item|移到已删除')
    await wait("document.querySelectorAll('.mail-row').length === 2", '列表里没有了'); await wait("document.querySelector('#toast.show .toast-action')", '有撤销')
    await click('.header-right [data-v="more"]'); await click('.pop-menu-item|已删除'); await wait("document.querySelectorAll('.trash-row').length === 1"); await snap('13-已删除')
    await click('.trash-row button|移回'); await wait("document.querySelectorAll('.trash-row').length === 0", '移回', 20_000)
    await click('[data-act="back"]'); await wait("document.querySelectorAll('.mail-row').length === 3", '又有了', 20_000)
  })

  await check('切到事件触发：第一次去设置页，选 bot、勾邮箱，再到面板上点了才开；默认满 5 封或等 2 分钟、同一人 1 小时 5 次', async () => {
    const bot = await addBot(); say(`  新建了 bot ${bot.name}`)
    await cli('plugin', 'open', 'local.mail', '--panel', 'mail'); await sleep(500); await connect(); quietFrom()
    await click('#modes'); await click('.mode-opt|事件触发'); await wait("document.querySelector('.mode-popover [data-act=\"web-filter\"]')"); await snap('14-第一次开事件触发')
    if (!await js("!!document.querySelector('.mode-popover')")) await click('#modes')
    web = await browse(() => click('.mode-popover button|去设置')); pages.push(web)
    if (!await web.run("!!document.getElementById('bot')")) await web.click('.mode-card|事件触发')
    await web.until("document.querySelectorAll('#bot option').length > 1")
    await fill(web, 'bot', bot.id); await web.click('[data-in="join"]'); 
    await web.click('[data-act="enable"]'); await web.until("document.querySelector('.confirm-card').textContent.includes('等你在 Orca 里点')", '网页说到面板上点'); await snapWeb(web, '15-第一次确认')
    await wait(CARD, '面板上出来确认卡'); ok((await d.ask('state')).settings.mode === 'silent', '还没点就开了'); await snap('15a-面板上开启'); await click('[data-key^="ask-"] button|开启')
    await web.until("document.querySelector('.collapse-card')", '网页跟着变', 10_000)
    const line = await web.run("document.querySelector('.collapse-summary').textContent"); ok(/攒满 5 封或等 2 分钟/.test(line), line)
    await web.click('[data-act="rules"]'); await web.until("document.getElementById('perSenderHour')"); ok(await web.run("document.getElementById('perSenderHour').value") === '5', '同一人每小时次数')
    await web.size(1240, 1500); await snapWeb(web, '16-过滤与攒批'); await web.size(1240, 860)
    await until('连着', async () => (await d.ask('state')).accounts[0].phase === 'watching', 30_000)
    await wait("document.getElementById('modes').textContent.includes('事件触发')", '面板也变了')
    return line
  })
  await check('来 5 封就交给真的 bot；群发广告被滤掉，没有交', async () => {
    await deliver({ from: '限时特卖', subject: '全场五折', text: '点这里领券', headers: ['List-Unsubscribe: <mailto:off@example.com>', 'Precedence: bulk'] })
    for (let i = 1; i <= 5; i++) await mail(`客户${i}`, `询价 ${i}`, `想问第 ${i} 款的价格。`)
    const l = await until('信到了 bot 的模型', () => letters[0], 110_000)
    ok([1, 2, 3, 4, 5].every((i) => l.body.includes(`询价 ${i}`)), '没有交全'); ok(!l.body.includes('全场五折'), '广告也交了')
    writeFileSync(`${OUT}交给bot的信-面板.txt`, l.body)
    if (await js("!!document.querySelector('.mode-popover')")) await click('#modes')
    await wait("document.querySelectorAll('.mail-row').length >= 8", '面板里也看得到', 20_000); await snap('17-事件触发时的面板')
    return `一次交了 ${did('handoff.sent').at(-1)?.count} 封`
  })
  await check('被过滤的邮件：看得到原因，点「只放行这封」以后交给 bot', async () => {
    const n = letters.length
    const p = await browse(async () => { if (await js(`!!${find('button|被过滤')}`)) await click('button|被过滤'); else { await click('.header-right [data-v="more"]'); await click('.pop-menu-item|过滤') } }); pages.push(p)
    await p.until("[...document.querySelectorAll('.blocked-row')].some((r) => r.textContent.includes('全场五折'))"); await p.click('.blocked-row button|查看原信'); await p.until("document.querySelector('.blocked-preview') && !document.querySelector('.blocked-preview .spinner')"); await snapWeb(p, '18-被过滤的邮件')
    await p.click('.blocked-row button|只放行这封'); await p.until("![...document.querySelectorAll('.blocked-row')].some((r) => r.textContent.includes('全场五折'))", '放行了', 10_000)
    await until('放行的也交到了', () => letters.slice(n).some((l) => l.body.includes('全场五折')), 170_000)
  })
  await check('最后看一遍：面板和网页都没报错，页面、日志里都没有密码和钥匙', async () => {
    const bad = [...frame.said, ...pages.flatMap((p) => p.logs)].filter((l) => /^(页面报错|报错|error)/.test(l)); ok(bad.length === 0, bad.slice(0, 5).join('\n'))
    ok(did('ui.error').length === 0, JSON.stringify(did('ui.error')).slice(0, 500))
    const all = JSON.stringify(logs()); clean(all, '日志'); clean(await js('document.documentElement.outerHTML'), '面板'); for (const p of pages) clean(p.logs.join('\n') + p.asked.join('\n'), '网页')
    for (const u of opened()) { const k = new URLSearchParams(new URL(u).hash.slice(1)).get('key'); ok(k && !all.includes(k), '日志里有钥匙') }
    return `点了没进面板、又点一次的 ${missed.length} 处：${missed.join('；')}。打开过 ${opened().length} 次网页；截图 ${took.length} 张：${took.join('、')}`
  })
  await check('设置网页关掉以后，端口也关了', async () => { for (const p of pages) await p.go('about:blank').catch(() => {}); await until('端口关掉', () => did('web.closed').length > 0 && did('web.listening').length === did('web.closed').length, 100_000) })
  frame?.close()
  await chrome.close(); pics.close()
}
