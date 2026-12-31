// 隔离 Orca 里的「装机」一段：旁边先有 bot 和 worker 在干活，再把 dist/mail 正式装进去、用一遍、卸掉。
// 要答的是：装的时候要不要重开 Orca、会不会打断别的；有没有开发方式才有的口子；人要点什么；卸了以后留下什么。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

export async function installPart(d) {
  const { ok, until, sleep, say, check, cli, json, mail, did, hosts, hung, good, none, same, shot, addBot, yes, only, account, letters, KEY, DATA, HOME } = d
  const DIR = `${d.P}/dist/mail`
  const main = d.main()
  const alive = (pid) => existsSync(`/proc/${pid}`)
  const find = (re) => readdirSync('/proc').filter((p) => /^\d+$/.test(p) && (() => { try { return re.test(readFileSync(`/proc/${p}/cmdline`, 'utf8').replaceAll('\0', ' ')) } catch { return false } })()).map(Number)
  const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').map(Number) : [])
  /** 干活的终端每 0.2 秒记一次时刻，看最长断了多久。 */
  const gap = (from) => { const t = lines('/tmp/tick').filter((x) => x >= from); return Math.max(...t.slice(1).map((x, i) => x - t[i]), 0) }
  const keep = {}
  /** 每动一次就查：Orca 没重开，窗口没刷新，bot 和干活的终端都是原来那个进程，也没停顿。 */
  const undisturbed = async (from) => {
    ok(alive(keep.orca) && d.app().pid === keep.orca, 'Orca 换了进程'); ok(await main.js('window.__mark === 7'), 'Orca 的窗口刷新过')
    ok(alive(keep.work), '干活的终端没了'); ok(keep.bot.every(alive), 'bot 的进程没了'); await sleep(1200); const g = gap(from); ok(lines('/tmp/tick').at(-1) > Date.now() - 1500 && g < 1500, `干活的终端停了 ${g} 毫秒`); return `没重开、没刷新，bot 和终端都是原来的进程，终端最长隔 ${g} 毫秒`
  }
  const desks = async () => (await json('terminal', 'list')).result.terminals.filter((t) => t.title === '邮件').length
  const holds = (word) => spawnSync('grep', ['-rl', word, process.env.ORCA_USER_DATA_PATH, `${HOME}/.mail-orca`], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean).map((f) => f.replace(HOME, '~'))
  /** 接到面板那一页。 */
  const panel = async () => {
    const t = await until('面板', async () => { const l = await fetch('http://127.0.0.1:9333/json').then((r) => r.json()).catch(() => []); return l.find((x) => /panel\.html/.test(x.url) && x.webSocketDebuggerUrl) })
    const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((yes, no) => { ws.onopen = yes; ws.onerror = no }); let n = 0; const waits = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); waits.get(m.id)?.(m); waits.delete(m.id) }
    // 正式装的没有开发口子，只能像面板那样在它自己的页面里问
    keep.js = (code) => new Promise((yes, no) => { const id = ++n; waits.set(id, (m) => (m.result?.exceptionDetails ? no(new Error(JSON.stringify(m.result.exceptionDetails).slice(0, 400))) : yes(m.result?.result?.value))); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: code, awaitPromise: true, returnByValue: true } })) })
    d.setAsk(async (name, input) => { const r = await keep.js(`window.orca.plugin.request(${JSON.stringify(name)}, ${JSON.stringify(input ?? {})}).then((r) => JSON.stringify(r))`), v = JSON.parse(r); ok(!v?.fail, `${name}：${r.slice(0, 300)}`); return v })
  }
  /** 「插件」页上「邮件」那张卡右下角的「…」：从写着「邮件」的字往上找，第一个只管这一张卡的块里最后一个按钮。 */
  const MORE = `(()=>{const t=[...document.querySelectorAll('*')].filter(e=>e.children.length===0&&e.textContent.trim()==='邮件'&&e.getClientRects().length&&e.getBoundingClientRect().y>150).at(-1);let p=t;while(p&&!p.querySelector('[role=switch]'))p=p.parentElement;return p&&[...p.querySelectorAll('button')].filter(e=>e.getAttribute('role')!=='switch').at(-1)})()`
  const back = async () => { await main.click(`[...document.querySelectorAll('button,a,[role=button]')].filter(e=>e.getClientRects().length&&e.getBoundingClientRect().x<30).sort((a,b)=>a.getBoundingClientRect().y-b.getBoundingClientRect().y).find(e=>e.getBoundingClientRect().y>45)`); await sleep(800) }
  const table = async () => (await json('plugin', 'list')).result.plugins.find((p) => p.pluginKey === KEY)

  await check('先有一个 bot 在聊、一个终端在干活', async () => {
    const bot = await addBot(); keep.name = bot.name; await main.js('window.__mark = 7')
    const t = (await json('terminal', 'create', '--worktree', `name:${bot.name}`, '--title', '干活', '--command', 'echo $$ > /tmp/work.pid; while :; do date +%s%3N >> /tmp/tick; sleep 0.2; done')).result.terminal.handle
    await until('终端在跑', () => lines('/tmp/tick').length > 5)
    const s = await cli('orchestration', 'send', '--to', `bot:${bot.id}`, '--from', t, '--chat', 'new', '--type', 'question', '--subject', '在吗', '--body', '说一句'); ok(s.code === 0, s.out)
    keep.bot = await until('bot 起来', () => { const p = find(/^\/tmp\/claude-bin/); return p.length > 0 && p }, 60_000); keep.work = lines('/tmp/work.pid')[0]; keep.orca = d.app().pid
    await sleep(5000); keep.bot = keep.bot.filter(alive); ok(keep.bot.length > 0, 'bot 的进程自己退了')
    return `Orca ${keep.orca}，bot ${keep.bot.join('、')}，终端 ${keep.work}`
  })
  await check('装：先列清单、不写任何东西；带上指纹再装一次就跑起来', async () => {
    const at = Date.now(), first = await cli('plugin', 'install', DIR); ok(first.code === 3 && !existsSync(DATA) && !(await table()), `没有先要批准：${first.code}`)
    say(`---- 第一次的回答\n${first.out}----`); const mark = first.out.match(/ap1-[0-9a-f]+/)[0], t = Date.now(), r = await cli('plugin', 'install', DIR, '--approve', mark); ok(r.code === 0, r.out); say(`---- 批准以后的回答\n${r.out}----`)
    await until('后台起来', () => did('worker.start').length === 1, 30_000); const up = Date.now() - t; await until('技能挂上', good); same(); const p = await table(); say(`  列表里：${JSON.stringify(p).slice(0, 500)}；Orca 自己存的一份：${holds('"id": "mail"').join('、')}`); ok(p.status === 'running' && !p.dev, JSON.stringify(p)); return `命令发出到后台起来 ${up} 毫秒；${await undisturbed(at)}`
  })
  await check('不重开也看得到：右边侧栏有「邮件」图标，点一下就打开面板', async () => {
    const icon = `[...document.querySelectorAll('button,[role=tab]')].filter(e=>e.getClientRects().length&&e.getBoundingClientRect().x>700).find(e=>(e.getAttribute('aria-label')||e.title||e.textContent).trim().startsWith('邮件')&&!/：/.test(e.getAttribute('aria-label')||''))`
    await main.js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); shot('装好以后的窗口')
    const by = await main.click(icon, 5000).then(() => '点侧栏图标', () => null); if (!by) { say(`  侧栏没找到图标，右边的按钮：${await main.js(`JSON.stringify([...document.querySelectorAll('button,[role=tab]')].filter(e=>e.getClientRects().length&&e.getBoundingClientRect().x>900).map(e=>[(e.getAttribute('aria-label')||e.title||e.textContent).slice(0,30),Math.round(e.getBoundingClientRect().x),Math.round(e.getBoundingClientRect().y)]))`)}`); const o = await cli('plugin', 'open', KEY, '--panel', 'mail'); ok(o.code === 0, o.out) }
    await sleep(1200); await panel(); shot('打开面板')
    return `${by ?? '用命令打开的'}；面板上写着：${(await keep.js('document.body.innerText')).replace(/\s+/g, ' ').slice(0, 80)}`
  })
  await check('没有开发口子：plugin dev request 用名字、用文件夹都问不到', async () => {
    const out = []; for (const at of [KEY, DIR, d.P]) { const r = await cli('plugin', 'dev', 'request', at, 'state', '--json'); ok(r.code !== 0 && !/"accounts"/.test(r.out), `问到了：${r.out.slice(0, 200)}`); out.push(`${at} → ${r.out.match(/"code": ?"([^"]+)"/)?.[1] ?? r.out.slice(0, 80)}`) } return out.join('；')
  })
  await check('用起来：加邮箱、开事件触发、来信交给 bot，都没打断原来那个聊天', async () => {
    const at = Date.now(); await yes('account.save', account); await until('收信', async () => (await only()).lastAt); const bot = (await json('bot', 'list')).result.bots.find((b) => b.name === keep.name), a = await only()
    await yes('settings.save', { mode: 'event', bot: { id: bot.id, name: bot.name }, eventAccounts: [a.id], batch: { max: 1, waitMinutes: 1, perSenderHour: 5 } }); await until('盯着', async () => (await only()).phase === 'watching'); await mail('李四', '报价单', '九十八元'); await until('bot 看到', () => letters.length > 0, 60_000)
    keep.ref = JSON.parse(readFileSync(`${DATA}/config.json`, 'utf8')).accounts[0].secretRef; keep.desks = await desks(); shot('用着的时候'); return `${await undisturbed(at)}；「邮件」标签页 ${keep.desks} 个`
  })
  await check('设置里的「插件」页：看得到它，停用和卸载在哪', async () => {
    const seen = "e=>e.getClientRects().length", pick = (sel, re) => `[...document.querySelectorAll('${sel}')].filter(${seen}).find(e=>${re}.test((e.getAttribute('aria-label')||e.textContent).trim()))`
    await main.click(pick('button,[aria-label]', '/^(设置|Settings)/'), 4000); await sleep(600); if (await main.js(`!!${pick('[role=menuitem]', '/^(设置|Settings)$/')}`)) await main.click(pick('[role=menuitem]', '/^(设置|Settings)$/')); await sleep(1500); shot('设置')
    await main.click(pick('button,a,[role=tab],[role=button]', '/^(插件|Plugins)/'), 5000).catch(async (e) => { say(`  设置里能点的：${await main.js(`[...document.querySelectorAll('button,a,[role=tab]')].filter(${seen}).map(e=>(e.getAttribute('aria-label')||e.textContent).trim().slice(0,20)).join('、')`)}`); throw e }); await sleep(1500); shot('设置-插件'); ok((await main.text()).includes('邮件'), '没看到「邮件」')
    const items = () => main.js(`[...document.querySelectorAll('[role=menuitem]')].filter(${seen}).map(e=>e.textContent.trim()).join('、')`), esc = async () => { for (const type of ['keyDown', 'keyUp']) await main.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sleep(400) }
    await main.click(pick('button', '/^添加插件/')); await sleep(500); shot('插件-添加的菜单'); const add = await items(); await esc()
    await main.click(MORE); await sleep(500); shot('插件-邮件的菜单'); const more = await items(); await esc(); await back(); return `「添加插件」里有：${add}；「邮件」卡片「…」里有：${more}`
  })
  await check('停用再启用：停用马上停；再启用要再批准一次；都没打断别的', async () => {
    const at = Date.now(); ok((await cli('plugin', 'disable', KEY)).code === 0, '停用没成'); ok(none(), '技能还在'); await until('后台退出', () => hosts().length === 0); const r = await cli('plugin', 'enable', KEY); ok(r.code === 3, `启用没要批准 ${r.code}`)
    ok((await cli('plugin', 'enable', KEY, '--approve', r.out.match(/ap1-[0-9a-f]+/)[0])).code === 0, '启用没成'); await until('又起来', () => did('worker.start').length === 2, 30_000); await until('技能', good); return undisturbed(at)
  })
  await check('在「插件」页拨开关：关掉马上停；再打开时 Orca 弹什么', async () => {
    const at = Date.now(), seen = 'e=>e.getClientRects().length', n = did('worker.start').length, SWITCH = MORE.replace(/return p&&.*$/, "return p&&p.querySelector('[role=switch]')})()"), DIALOG = "[...document.querySelectorAll('[role=dialog],[role=alertdialog]')]", on = () => main.js(`${SWITCH}?.getAttribute('aria-checked')`)
    await main.click(`[...document.querySelectorAll('button,[aria-label]')].filter(${seen}).filter(e=>e.getBoundingClientRect().x<30).find(e=>/^插件/.test((e.getAttribute('aria-label')||e.textContent).trim()))`); await sleep(1200); const was = await on()
    const said = async () => main.js(`${DIALOG}.filter(${seen}).map(e=>e.innerText.replace(/\\s+/g,' ')+' 〔按钮：'+[...e.querySelectorAll('button')].map(b=>(b.getAttribute('aria-label')||b.textContent).trim()).join('、')+'〕').join('｜')`)
    await main.click(SWITCH); await sleep(1000); shot('开关-关掉以后'); const off = await said(); await until('后台退出', () => hosts().length === 0, 10_000); const after = await on(); say(`  关掉时弹的：${off || '什么都没弹'}；开关 ${was} → ${after}`)
    await main.click(SWITCH); await sleep(1500); shot('开关-再打开'); const asked = await said(), up = hosts().length; say(`  再打开时弹的：${asked || '什么都没弹'}；这时后台 ${up} 个；开关 ${await on()}`)
    if (asked) { await main.click(`${DIALOG}.flatMap(e=>[...e.querySelectorAll('button')]).filter(${seen}).filter(e=>!/取消|关闭|Cancel|Close/.test((e.getAttribute('aria-label')||e.textContent))).at(-1)`); await sleep(1500); shot('开关-批准以后') }
    await until('又起来', () => did('worker.start').length > n, 30_000); await until('技能', good); const now = await on(); await back(); return `关掉时：${off || '没弹东西'}；再打开时：${asked || '没弹东西'}；最后开关 ${now}；${await undisturbed(at)}`
  })
  await check('同一个包再装一次（以后换新版就是这样）', async () => { const at = Date.now(); let r = await cli('plugin', 'install', DIR); const first = r.code, m = r.out.match(/ap1-[0-9a-f]+/)?.[0]; if (m) r = await cli('plugin', 'install', DIR, '--approve', m); say(`---- 再装的回答（先 ${first}，后 ${r.code}）\n${r.out}----`); await sleep(1500); const { accounts } = JSON.parse(readFileSync(`${DATA}/config.json`, 'utf8')); ok(accounts.length === 1, '账号没了'); return undisturbed(at) })
  await check('直接卸载：停后台、撤技能；看留下什么', async () => {
    const at = Date.now(), r = await cli('plugin', 'uninstall', KEY); ok(r.code === 0, r.out); ok(none(), `技能还在：${hung()}`); same(); await until('后台退出', () => hosts().length === 0); ok(!(await table()), '还在列表里'); const calm = await undisturbed(at)
    return `${calm}；~/.mail-orca 里留着：${readdirSync(DATA).join('、')}；密码的编号还写在：${holds(keep.ref).join('、') || '没有'}；「邮件」标签页还有 ${await desks()} 个`
  })
  await check('卸了再装：以前的邮箱还在不在，密码要不要重填', async () => {
    const r = await cli('plugin', 'install', DIR), n = did('worker.start').length; ok((await cli('plugin', 'install', DIR, '--approve', r.out.match(/ap1-[0-9a-f]+/)[0])).code === 0, '没装上'); await until('起来', () => did('worker.start').length > n, 30_000); await sleep(4000)
    const last = did('config.loaded').at(-1), missing = did('secret.missing').length + did('secret.read_failed').length; return `读到 ${last.accounts.length} 个邮箱，收信方式 ${last.mode}；取不到密码的日志 ${missing} 条；事件触发对不上记录 ${did('event.not_vouched').length} 条`
  })
  await check('先在面板上清除、再卸载：几乎不留东西', async () => {
    await cli('plugin', 'open', KEY, '--panel', 'mail'); await sleep(1500); await panel(); await yes('wipe', { confirm: true }); ok((await only()) === undefined, '还有邮箱'); await sleep(500); shot('清除以后'); const at = Date.now()
    // 这一次照人的办法卸：左边「插件」→「邮件」卡片上的「…」→ 卸载
    await main.click(`[...document.querySelectorAll('button,[aria-label]')].filter(e=>e.getClientRects().length&&e.getBoundingClientRect().x<30).find(e=>/^插件/.test((e.getAttribute('aria-label')||e.textContent).trim()))`); await sleep(1200); await main.click(MORE); await main.click(`[...document.querySelectorAll('[role=menuitem]')].find(e=>/卸载|移除|删除/.test(e.textContent))`); await sleep(700); shot('插件-卸载要确认'); say(`  卸载时问的：${await main.js("[...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map(e=>e.innerText.replace(/\\s+/g,' ')).join('｜')")}`)
    if (await table()) await main.click(`[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].filter(e=>/卸载|移除|删除|确认/.test(e.textContent)).at(-1)`)
    await until('卸掉', async () => !(await table())); await until('后台退出', () => hosts().length === 0); ok(none(), '技能还在'); await sleep(500); await back(); shot('卸载以后的窗口')
    const left = readdirSync(DATA, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => f.name); const db = spawnSync('grep', ['-c', '报价单', `${DATA}/mail.db`], { encoding: 'utf8' }).stdout.trim()
    return `${await undisturbed(at)}；~/.mail-orca 里还有：${left.join('、')}（库里搜得到那封信的主题 ${db} 处）；密码的编号还写在：${holds(keep.ref).join('、') || '没有'}；「邮件」标签页还有 ${await desks()} 个`
  })
}
