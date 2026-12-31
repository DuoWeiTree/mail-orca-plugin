// 把每个画面走一遍并截图，和设计原型对照。用法：node dev/ui/shots.mjs [输出目录，默认 docs/screens]
import fs from 'node:fs'
import path from 'node:path'
import { openChrome } from './chrome.mjs'
import { DRAFT_NEW } from './fake.mjs'
import { serve } from './serve.mjs'
const OUT = path.resolve(process.argv[2] ?? 'docs/screens'); fs.mkdirSync(OUT, { recursive: true })
const c = await openChrome(), problems = []
const SHEN = '.mail-row|沈清禾'
const boxes = async (p) => { await p.click('.folder-tab|已发送'); await p.until("document.querySelectorAll('.outbox-card').length === 3") }
const fail = (kind, side, code) => ({ kind, side, code })
const CARD = async (p) => p.until("document.querySelector('[data-key^=ask-]')")
const SAVE = async (p) => { await p.click('[data-act="add"]'); await p.type('yourname@163.com'); await p.until("document.querySelector('.detect-banner')"); await setPassword(p); await p.click('button|保存邮箱'); await p.until("document.querySelector('.next-step')") }
const TWIN = (b) => { Object.assign(b.accounts[1], { name: '工作邮箱', addr: 'lin.zhiyu\u0430n@qinghe.example' }) }
/** 名字、开头的情况、怎么走到那一屏。 */
const PANEL = [
  ['01-未配邮箱', 'empty', null, async (p) => p.until("document.body.innerText.includes('去添加邮箱')")],
  ['02-收件箱', 'full', null, async () => {}],
  ['01a-升级后面板没重新载入', 'full', (b) => { b.uiVersion = '0.1.0' }, async (p) => p.until("document.querySelector('.ver-off')")],
  ['01b-读不到版本', 'empty', (b) => { b.version = '' }, async (p) => p.until("document.querySelector('.ver').textContent === 'v?'")],
  ['02a-邮箱连不上', 'full', (b) => { Object.assign(b.accounts[1], { phase: 'failed', fail: fail('auth', 'imap', 'AUTHENTICATIONFAILED') }) }, async () => {}],
  ['02b-发件箱', 'full', (b) => {
    const now = Date.now(); b.draft({ to: ['zhou.mingyuan@qinghe.example'], subject: '补交住宿水单', at: now - 1000, send: { phase: 'sending', fail: null, rejected: [] } }); b.draft({ to: ['gao.wanning@qinghe.example'], subject: '下周二评审议程补充材料', at: now - 9 * 60000, send: { phase: 'failed', fail: fail('timeout', 'smtp', 'ETIMEDOUT'), rejected: [] } }); b.draft({ to: ['l.weber@nordicpack.example'], subject: 'Re: Packaging sample shipment', at: now - 30 * 60000, send: { phase: 'unsure', fail: fail('network', 'smtp'), rejected: [] } })
  }, boxes],
  ['02c-没有密码库', 'full', (b) => { b.accounts[0].passwordInMemoryOnly = true }, async () => {}],
  ['02d-删后撤销', 'full', null, async (p) => { await p.hover('.mail-row|优享'); await p.click('.mail-row-wrap:nth-child(6) .row-more-btn'); await p.click('.pop-menu-item|移到已删除'); await p.until("document.querySelector('#toast.show .toast-action')") }],
  ['02e-已删除', 'full', (b) => { void b.run('mail.trash', { ids: b.mails.filter((m) => !m.hide && /会议|限时/.test(m.subject)).map((m) => m.id) }) }, async (p) => { await p.click('.header-right [data-v="more"]'); await p.click('.pop-menu-item|已删除'); await p.until("document.querySelectorAll('.trash-row').length === 2") }],
  ['02f-草稿', 'full', (b) => { b.draft({ to: ['h.brooks@brightstudio.example'], subject: 'Re: Updated brand color specs', text: 'Thanks Hannah, 印厂那边我来约。' }) }, async (p) => { await p.click('.folder-tab|草稿'); await p.until("document.querySelectorAll('.mail-row').length === 2") }],
  ['03-对话', 'full', null, async (p) => { await p.click(SHEN); await p.until("document.querySelector('.ai-draft-card')") }],
  ['03a-附件下载', 'full', (b) => { b.holdAt = 0.45 }, async (p) => { await p.click(SHEN); await p.click('[aria-label="下载：华东仓Q1报价_v3.xlsx"]'); await p.until("document.querySelector('.att-bar')") }],
  ['03b-草稿被改', 'full', null, async (p, b) => { await p.click(SHEN); await p.until("document.querySelector('.ai-draft-card')"); change(b); await p.until("document.querySelector('.ai-draft-card.is-changed')"); await p.run("document.getElementById('body').scrollTop = 1e6") }],
  ['04-审核AI草稿', 'full', null, async (p) => { await p.click(SHEN); await p.click('button|修改并发送'); await p.until("document.querySelector('#text')") }],
  ['04a-写信', 'full', null, async (p) => { await p.click('[data-act="new"]'); await p.until("document.activeElement.id === 'to'"); await p.type('gao.wanning@qinghe.example'); await p.click('#subject'); await p.type('评审会材料'); await p.click('#text'); await p.type('婉宁你好，\n\n材料在附件里，麻烦排进第二项。\n\n致远'); await p.click('[data-act="pick"]'); await p.until("document.querySelector('.compose-att-pill')"); await p.until("document.body.innerText.includes('已存') || innerWidth < 381") }],
  ['04b-被拦重看', 'full', null, async (p, b) => { await p.click(SHEN); await p.click('button|修改并发送'); await p.until("document.querySelector('#text')"); b.hush = true; change(b); await p.click('[data-act="send"]'); await p.until("document.body.innerText.includes('本次未发出')"); await p.click('[data-act="before"]') }],
  ['05a-静默', 'full', null, async (p) => p.click('#modes')],
  ['05b-事件触发', 'full', (b) => { Object.assign(b.settings, { mode: 'event', confirmed: true, bot: { id: 'b_mail', name: '邮件助手' }, eventAccounts: ['a_work'] }) }, async (p) => p.click('#modes')],
  ['05d-停着等核对', 'full', (b) => { EVENT(b); Object.assign(b.settings, { mode: 'silent', confirmed: false }); b.eventCheck = 'checking' }, async (p) => p.click('#modes')],
  ['05e-正在切到静默', 'full', (b) => { EVENT(b); Object.assign(b.settings, { mode: 'silent' }); b.hushing = true }, async (p) => p.click('#modes')],
  ['05c-第一次开事件触发', 'full', null, async (p) => { await p.click('#modes'); await p.click('.mode-opt|事件触发'); await p.until("document.body.innerText.includes('去设置') && document.querySelector('[data-act=guide-off]')") }],
  ['10-加邮箱要确认', 'full', (b) => { void b.run('account.save', { name: '客服', addr: 'kefu@qinghe.example', login: '', provider: 'other', password: 'x', imap: { host: 'imap.qinghe.example', port: 993, tls: 'direct' }, smtp: { host: 'smtp.qinghe.example', port: 465, tls: 'direct' } }) }, CARD],
  ['10a-看上去一样的邮箱', 'full', (b) => { void b.run('account.save', { name: '工作邮箱', addr: 'lin.zhiyu\u0430n@qinghe.example', login: 'someone@other.example', provider: 'other', password: 'x', imap: { host: 'imap.other.example', port: 993, tls: 'direct' }, smtp: { host: 'smtp.other.example', port: 465, tls: 'direct' } }) }, CARD],
  ['10a2-第一个邮箱等确认', 'full', (b) => { b.accounts = []; b.mails = []; void b.run('account.save', { name: '', addr: 'yourname@163.com', login: '', sender: '', sentFolder: '', provider: 'netease', password: 'x', imap: { host: 'imap.163.com', port: 993, tls: 'direct' }, smtp: { host: 'smtp.163.com', port: 465, tls: 'direct' } }) }, CARD],
  ['10b-只换登录名', 'full', (b) => { void b.run('account.save', { ...b.accounts[0], login: 'someone@other.example', password: 'x' }) }, CARD],
  ['10c-换bot', 'full', (b) => { EVENT(b); void b.run('settings.save', { bot: { id: 'b_kefu', name: '客服助手' } }) }, CARD],
  ['11-多个邮箱的对话', 'full', TWIN, async (p) => { await p.click(SHEN); await p.until("document.querySelector('.thread-box')") }],
  ['11a-多个邮箱的写信', 'full', TWIN, async (p) => { await p.click('[data-act="new"]'); await p.until("document.getElementById('from')"); await p.run("(() => { const e = document.getElementById('from'); e.selectedIndex = 1; e.dispatchEvent(new Event('input', { bubbles: true })) })()"); await new Promise((ok) => setTimeout(ok, 200)) }]
]
function change(b) { Object.assign(b.aiDraft, { cc: ['zhou.mingyuan@qinghe.example', 'chen.siyuan@qinghe.example'], text: DRAFT_NEW }); if (!b.hush) b.changed() }
const EVENT = (b) => { Object.assign(b.settings, { mode: 'event', confirmed: true, bot: { id: 'b_mail', name: '邮件助手' }, eventAccounts: ['a_work'] }) }
const setPassword = async (p) => { await p.click('#password'); await p.type('fake-password') }
const WEB = [
  ['06a-添加邮箱', '&page=accounts', null, async (p) => { await p.click('[data-act="add"]'); await p.type('yourname@163.com'); await p.until("document.querySelector('.detect-banner')") }, ['light', 'dark']],
  ['06f-还差一步', '&page=accounts', null, async (p) => { await SAVE(p) }, ['light', 'dark']],
  ['06g-自己变成已加好', '&page=accounts', null, async (p, b) => { await SAVE(p); await b.run('pending.answer', { id: b.pending.list()[0].id, yes: true }); await p.until("document.querySelector('.told.ok')") }, ['light', 'dark']],
  ['06i-别处提的在等', '&page=accounts', null, async (p, b) => { const a = b.accounts[0]; await b.run('account.save', { name: '', addr: 'someone@else.example', sender: '', login: '', sentFolder: '', provider: 'other', imap: a.imap, smtp: a.smtp, password: 'x' }, 'other1'); await p.until("document.querySelector('.elsewhere')") }],
  ['06j-被别的改动撤掉', '&page=accounts', null, async (p, b) => { await SAVE(p); b.pending.drop(() => true, '本机数据清掉了'); await p.until("document.querySelector('.told.warn')") }],
  ['06h-没有加', '&page=accounts', null, async (p, b) => { await SAVE(p); await b.run('pending.answer', { id: b.pending.list()[0].id, yes: false }); await p.until("document.querySelector('.told.warn')") }],
  ['06b-测试没通过', '&page=accounts', (b) => { b.test = { imap: { ...fail('auth', 'imap', 'ALERT'), said: '[ALERT] Wrong username or password,used imap. hostname:pop-1' }, smtp: fail('timeout', 'smtp', 'ETIMEDOUT'), push: false } }, async (p) => { await p.click('[data-act="add"]'); await p.type('yourname@qq.com'); await p.until("document.querySelector('.detect-banner')"); await setPassword(p); await p.click('[data-act="adv"]'); await p.click('[data-act="test"]'); await p.until("document.querySelectorAll('.test-result.danger').length === 2") }],
  ['06b2-证书有问题', '&page=accounts', (b) => { b.test = { imap: { ...fail('cert-name', 'imap', 'ERR_TLS_CERT_ALTNAME_INVALID'), cert: { names: ['*.mailhost.example', 'mailhost.example'], try: 'imap.mailhost.example' } }, smtp: 'ok', push: false } }, async (p) => { await p.click('[data-act="add"]'); await p.type('me@mail.example'); await p.until("document.querySelector('.detect-banner')"); await setPassword(p); await p.click('[data-act="test"]'); await p.until("document.querySelector('.test-result.danger')") }],
  ['06d-不支持Outlook', '&page=accounts', null, async (p) => { await p.click('[data-act="add"]'); await p.type('yourname@outlook.com'); await p.until("document.body.innerText.includes('暂时还不支持')") }],
  ['06e-没有密码库和不能即时通知', '&page=accounts', (b) => { b.accounts[0].passwordInMemoryOnly = true; b.accounts[1].sentMissing = true }, async (p) => { await p.click('[data-act="add"]'); await p.type('me@163.com'); await p.until("document.querySelector('.detect-banner')"); await setPassword(p); await p.click('[data-act="test"]'); await p.until("document.querySelector('.test-result.ok')") }],
  ['07a-过滤与攒批', '&page=filter', EVENT, async (p) => { await p.click('[data-act="rules"]'); await p.until("document.querySelectorAll('.blocked-row').length === 5") }, ['light', 'dark']],
  ['07c-第一次开启确认', '&page=filter', null, async (p) => { await p.click('.mode-card|事件触发'); await p.until("document.querySelectorAll('#bot option').length > 3") }],
  ['07d-静默', '&page=filter', null, async (p) => p.until("document.querySelector('.seg')")],
  ['08-被过滤的邮件', '&page=blocked', EVENT, async (p) => { await p.click('button|查看原信'); await p.until("document.querySelector('.blocked-preview') && !document.querySelector('.blocked-preview .spinner')") }, ['light', 'dark']]
]
const jobs = /** @type {(() => Promise<void>)[]} */ ([]), only = process.argv[3]
async function one(file, { url, size: [w, h], dark, back, steps, tall }) {
  const p = await c.page()
  try {
    await p.size(w, h); await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] }); await p.go(url); await p.until("!document.querySelector('[data-key=wait]') && document.querySelector('.panel-header,.app-shell,.mail-page')"); await steps(p, back)
    if (tall) { const H = await p.run('document.querySelector(".app-shell").scrollHeight'); await p.size(w, Math.max(h, H)) }
    if (!file.startsWith('02d')) await p.away()
    await p.shot(path.join(OUT, `${file}.webp`))
    const over = await p.run("document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll('.panel-body')].some((e) => e.scrollWidth > e.clientWidth)"); if (over) problems.push(`${file}：横向撑开了`)
  } catch (e) { problems.push(`${file}：${e.message}`) }
  for (const l of p.logs) if (!/^(info|warning)：/.test(l) && !/^security/.test(l)) problems.push(`${file}：${l}`)
  await p.close()
}
for (const [name, scene, prepare, steps] of PANEL) for (const [w, dark] of [[320, false], [320, true], [480, false]]) jobs.push(async () => {
  if (only && !name.startsWith(only)) return
  const s = await serve({ scene }); prepare?.(s.back); await one(`${name}-${w}-${dark ? 'dark' : 'light'}`, { url: `${s.url}/panel?theme=${dark ? 'dark' : 'light'}`, size: [w, 740], dark, back: s.back, steps }); await s.close()
})
for (const [name, more, prepare, steps, themes = ['light']] of WEB) for (const t of themes) jobs.push(async () => {
  if (only && !name.startsWith(only)) return
  const s = await serve(); prepare?.(s.back); await one(`${name}-${t}`, { url: s.web(more), size: [1240, 760], dark: t === 'dark', back: s.back, steps, tall: true }); await s.close()
})
for (const [name, steps] of [['09-看原样', async (p) => { await p.until("document.getElementById('frame')?.srcdoc"); await new Promise((ok) => setTimeout(ok, 1000)) }], ['09a-看原样-加载图片', async (p) => { await p.click('[data-act="images"]'); await p.until("document.body.innerText.includes('已加载')"); await new Promise((ok) => setTimeout(ok, 1000)) }]]) jobs.push(async () => {
  if (only && !name.startsWith(only)) return
  const s = await serve(); await one(`${name}-light`, { url: `${s.url}/mail.html#key=${s.key()}&mail=${s.back.shen.id}`, size: [1000, 720], back: s.back, steps }); await s.close()
})
await Promise.all(Array.from({ length: 4 }, async () => { for (let j = jobs.shift(); j; j = jobs.shift()) await j() }))
await c.close(); console.log(problems.length > 0 ? problems.join('\n') : '都截好了，没有报错'); process.exit(problems.length > 0 ? 1 : 0)
