// 面板和本机网页：真的浏览器、真的点击和按键，后台是 dev/ui/fake.mjs 那个假的。和后台用哪种环境跑没有关系，所以只跑一遍。
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { openChrome } from '../../dev/ui/chrome.mjs'
import { bad, DRAFT_NEW, VERSION } from '../../dev/ui/fake.mjs'
import { serve } from '../../dev/ui/serve.mjs'
import { failText as copy } from '../../src/copy.ts'
import { altered, changes } from '../../src/ui/panel-view.js'
import { failText } from '../../src/ui/words.js'

const EVIL = '<img src=x onerror="window.hacked=1"><script>window.hacked=1</script>"\'&'
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms))
const count = (b, name) => b.calls.filter((c) => c.name === name).length
const SHEN = '.mail-row|沈清禾'

describe('界面', { skip: process.env.KIND === 'electron' && '和后台的环境没有关系，只在 bun 那一遍里跑', concurrency: 4, timeout: 150_000 }, () => {
  let chrome
  before(async () => { chrome = await openChrome({ scale: 1 }) })
  after(() => chrome?.close())
  /** 开一份假后台和一页，做完收掉。页面自己报的错也算没过。 */
  const open = (where, job, { scene = 'full', prepare, size = [320, 740], noisy = false } = {}) => async () => {
    const s = await serve({ scene }), p = await chrome.page(), b = s.back
    try {
      prepare?.(b); await p.size(...size)
      await p.go(typeof where === 'function' ? where(s) : where === 'panel' ? `${s.url}/panel` : s.web(where))
      await p.until("document.querySelector('.panel-header,.app-shell,.mail-page,.gone') && !document.querySelector('[data-key=wait]')")
      await job(p, b, s)
      assert.deepEqual(p.logs.filter((l) => /^(页面报错|error)/.test(l) && !noisy), [])
      assert.equal(await p.run('window.hacked'), undefined)
    } finally { await p.close(); await s.close() }
  }
  const change = (b, quiet) => { Object.assign(b.aiDraft, { cc: ['zhou.mingyuan@qinghe.example', 'chen.siyuan@qinghe.example'], text: DRAFT_NEW }); if (!quiet) b.changed() }
  const openAi = async (p) => { await p.click(SHEN); await p.click('button|修改并发送'); await p.until("document.getElementById('text')") }
  const compose = async (p, to = 'gao.wanning@qinghe.example') => { await p.click('[data-act="new"]'); await p.until("document.activeElement.id === 'to'"); await p.type(to); await p.click('#subject'); await p.type('测试'); await p.click('#text'); await p.type('正文') }

  // ---------- 说法 ----------
  test('出错的说法和 src/copy.ts 一样', () => {
    const kinds = ['dns', 'refused', 'timeout', 'silent', 'network', 'proxy', 'auth', 'auth-send', 'cert-expired', 'cert-name', 'cert-untrusted', 'no-tls', 'no-password', 'too-big', 'rejected', 'server', 'local', 'not-found', 'bad-input', 'unsupported', 'no-bot', 'not-yet', 'unknown']
    const codes = [undefined, 'ADDR', 'HOST', 'NO_TO', 'TO', 'CHANGED', 'HOST_CHANGED', 'HIDDEN', 'ACCOUNT_CHANGED', 'ASK_MANY', 'ASK_FULL', 'DOUBT', 'TAKEN', 'PART', 'FILE_GONE', 'CONFIRM', 'SETTINGS', 'EMPTY', 'FULL', 'SENDING', 'NO_TRASH', 'NO_MOVE', 'NO_FOLDER', 'TRASH_GONE', 'TOO_MANY', 'TOO_MANY_IDS', 'NO_REV', 'PICKING', 'ASK_GONE', 'ASK_BUSY', 'REVOKED', 'GROUP_CHANGED', 'UPLOAD', 'HTML', 'TEXT', 'DROP', '没见过的']
    for (const kind of kinds) for (const side of ['imap', 'smtp', null]) for (const code of codes) assert.equal(failText({ kind, side, code }), copy({ kind, side, code }), `${kind} ${side} ${code}`)
    for (const side of ['imap', 'smtp']) for (const t of ['imap.a.test', '']) { const f = { kind: 'cert-name', side, cert: { names: ['*.a.test', 'a.test'], try: t } }; assert.equal(failText(f), copy(f)) }
  })
  test('草稿变了哪几样', () => {
    const d = { id: 'd', by: { bot: 'x' }, account: 'a', to: ['a@x.cn'], cc: [], bcc: [], subject: 's', text: '一\n\n二', files: [], rev: '1' }
    const what = (x) => changes(d, { ...d, ...x }).filter((c) => c.text).map((c) => `${c.key} ${c.text}`)
    assert.deepEqual(what({}), []); assert.deepEqual(what({ to: ['A@x.cn'] }), [])
    assert.deepEqual(what({ to: ['b@x.cn'] }), ['收件人 新增 b@x.cn；去掉 a@x.cn']); assert.deepEqual(what({ bcc: ['c@x.cn'] }), ['密送 新增 c@x.cn'])
    assert.deepEqual(what({ text: '一\n\n三' }), ['正文 第 2 段改为：三']); assert.deepEqual(what({ text: '一' }), ['正文 删掉了后面 1 段']); assert.deepEqual(what({ text: '一\n二' }).length, 1)
    const u = { seen: { d } }; assert.equal(altered(u, { ...d, rev: '2', files: [{ id: 'f', name: 'n', size: 1 }] }), null, '自己加附件不算'); assert.equal(altered(u, { ...d, rev: '2', subject: 't' }), d)
  })

  // ---------- 发信 ----------
  test('连点「发送」只发一次，发完有提示', open('panel', async (p, b) => {
    await compose(p); await p.click('[data-act="send"]', 3)
    await p.until("document.getElementById('toast').textContent.includes('已发给')"); assert.equal(count(b, 'send'), 1); assert.equal(b.delivered, 1)
    const sent = b.calls.find((c) => c.name === 'send').input; assert.ok(sent.rev); assert.equal(sent.again, undefined)
    assert.deepEqual(b.calls.filter((c) => c.name === 'draft.save').at(-1).input.to, ['gao.wanning@qinghe.example']); assert.equal(b.mails.at(-1).text, '正文')
  }))
  test('回信：点开没写就走，不留空草稿；写了的留着，再点回复接着写', open('panel', async (p, b) => {
    await p.click('.mail-row|高婉宁'); await p.until("document.querySelector('.reply-trigger:not(:disabled)')"); await p.click('.reply-trigger'); await p.until("document.getElementById('text')"); assert.equal(await p.run("document.getElementById('to').value"), 'gao.wanning@qinghe.example')
    await p.click('[data-act="back"]'); await p.until("document.querySelector('.reply-trigger')"); for (let i = 0; i < 40 && b.drafts.length > 1; i++) await wait(25); assert.equal(b.drafts.length, 1)
    await p.click('.reply-trigger'); await p.click('#text'); await p.type('写到一半'); await p.click('[data-act="back"]'); await p.until("document.querySelector('.ai-draft-card.is-mine')"); assert.equal(b.drafts[0].text, '写到一半')
    await p.click('.reply-trigger'); await p.until("document.getElementById('text')?.value === '写到一半'"); assert.equal(count(b, 'draft.start'), 2)
  }))
  test('没发出：留着，能改能再发', open('panel', async (p, b) => {
    b.outcome = 'failed'; await compose(p); await p.click('[data-act="send"]'); await p.until("document.getElementById('toast').textContent.includes('没发出')")
    await p.click('.folder-tab|已发送'); await p.until("document.querySelector('.outbox-card.is-failed')"); b.outcome = 'sent'; await p.click('button|再发一次', 2); await p.until("!document.querySelector('.outbox-card')"); assert.equal(b.delivered, 2); assert.equal(b.sent.length, 1)
  }))
  test('选文件的窗口开着时不能发；选完先看到附件，再发的是带附件的那一版', open('panel', async (p, b) => {
    b.pickMs = 700; await compose(p); await wait(1000); await p.click('[data-act="pick"]'); await p.until("document.querySelector('[data-key=picking]')")
    assert.equal(await p.run("document.querySelector('[data-act=send]').disabled"), true); await p.click('[data-act="send"]'); await wait(60); assert.equal(count(b, 'send'), 0)
    await p.until("document.querySelector('.compose-att-pill') && !document.querySelector('[data-key=picking]')"); await p.click('[data-act="send"]'); await p.until("document.getElementById('toast').textContent.includes('已发给')")
    assert.equal(count(b, 'send'), 1)
  }))
  test('选文件：不选了，就能发', open('panel', async (p, b) => {
    b.pickMs = 60_000; await compose(p); await p.click('[data-act="pick"]'); await p.until("document.querySelector('[data-key=picking]')"); await p.click('button|不选了'); await p.until("!document.querySelector('[data-key=picking]')")
    await p.click('[data-act="send"]'); await p.until("document.getElementById('toast').textContent.includes('已发给')"); assert.equal(b.delivered, 1)
  }))
  test('发送带的是界面上正显示的那一版：发件箱里的卡片画出来以后内容又变了，不发新的', open('panel', async (p, b) => {
    b.outcome = 'failed'; await compose(p); await p.click('[data-act="send"]'); await p.until("document.getElementById('toast').textContent.includes('没发出')"); await p.click('.folder-tab|已发送'); await p.until("document.querySelector('.outbox-card.is-failed')")
    const shown = await p.run("document.querySelector('[data-act=resend]').dataset.v"), d = b.drafts.find((x) => x.send); assert.ok(shown)
    // 面板已经问到新的草稿，但卡在别的请求上还没画出来：这时点的是旧的那张卡片
    b.slow.conversations = 1500; b.outcome = 'sent'; d.text = '被换掉的正文'; b.changed(); for (let i = 0; i < 80 && b.calls.at(-1)?.name !== 'transfers'; i++) await wait(25); await wait(150)
    await p.click('[data-act="resend"]'); await wait(200); assert.equal(b.calls.filter((c) => c.name === 'send').at(-1).input.rev, shown); assert.equal(b.delivered, 1, '没看过的那一版发出去了')
  }))
  test('附件少了一点：下载好了也说少了多少', open('panel', async (p, b) => {
    b.short = 300 * 1024; await p.click(SHEN); await p.until("document.querySelector('[data-act=save]')"); await p.click('[data-act="save"]'); await p.until("document.querySelector('.att-size.bad')?.textContent.includes('少了约 300 KB')")
  }))
  test('有信没取到：提示条说有几封，能再试', open('panel', async (p, b) => {
    b.accounts[0].missing = 2; b.changed(); await p.until("document.querySelector('[data-key=strip-missing]')?.textContent.includes('有 2 封没取到')"); await p.click('[data-key=strip-missing] [data-act="check"]'); for (let i = 0; i < 40 && !b.calls.some((c) => c.name === 'check'); i++) await wait(25); assert.ok(b.calls.some((c) => c.name === 'check'))
  }))
  test('整组删：后台说移走的比看到的少，就算没说为什么，也明说还有几封', open('panel', async (p, b) => {
    b.trashOnly = 1; b.trashQuiet = true; await p.hover('.mail-row|Lucas'); await p.click('[aria-label="更多操作：Lucas Weber"]'); await p.click('.pop-menu-item|整组 2 封'); await p.until("document.getElementById('toast').textContent.includes('移走了 1 封，还有 1 封没动')")
  }))
  test('移回以后信的编号变了：看信和回信用的是新编号', open('panel', async (p, b) => {
    const old = b.mails.filter((m) => m.who.name === 'Lucas Weber').map((m) => m.id); await p.click('.mail-row|Lucas'); await p.until("document.querySelector('.reply-trigger:not(:disabled)')")
    await p.click('[data-act="menu"][data-v="talk"]'); await p.click('.pop-menu-item|整组 2 封'); await p.until("document.querySelector('.toast-action')"); await p.click('.toast-action'); await p.until("document.querySelector('.mail-list')?.textContent.includes('Lucas')"); assert.equal(b.trash.length, 0)
    const at = b.calls.length; await p.click('.mail-row|Lucas'); await p.until("document.querySelector('.reply-trigger:not(:disabled)')"); await p.click('.reply-trigger'); await p.until("document.getElementById('text')")
    const later = JSON.stringify(b.calls.slice(at).map((c) => c.input)); for (const id of old) assert.ok(!later.includes(id), id)
    assert.ok(b.mails.some((m) => m.id === b.calls.findLast((c) => c.name === 'draft.start').input.mail))
  }))
  test('不确定：不自动重发，要点两下才再发，带 again', open('panel', async (p, b) => {
    b.outcome = 'unsure'; await compose(p); await p.click('[data-act="send"]'); await p.until("document.getElementById('toast').textContent.includes('不确定')")
    await p.click('.folder-tab|已发送'); await p.click('button|没发出，重发'); await p.until("document.body.innerText.includes('可能会收到两封')"); await wait(100); assert.equal(b.delivered, 1)
    b.outcome = 'sent'; await p.click('button|仍要重发', 2); await p.until("!document.querySelector('.outbox-card')"); assert.equal(b.delivered, 2); assert.equal(b.calls.filter((c) => c.name === 'send').at(-1).input.again, true)
  }))
  test('有人没收到：说清是谁', open('panel', async (p, b) => {
    b.outcome = 'partly'; await compose(p, 'a@x.example，b@x.example'); await p.click('[data-act="send"]'); await p.until("document.getElementById('toast').textContent.includes('有人没收到')"); await p.click('.folder-tab|已发送'); await p.until("document.body.innerText.includes('没收下的：b@x.example')")
  }))
  test('草稿被 AI 换过：后台拒发，要重看、勾选才能再发，发的是新的那一版', open('panel', async (p, b) => {
    await openAi(p); change(b, true); await p.click('[data-act="send"]'); await p.until("document.body.innerText.includes('本次未发出')")
    assert.equal(b.delivered, undefined); assert.equal(await p.run("document.querySelector('[data-act=send]').disabled"), true); assert.match(await p.run("document.getElementById('cc').value"), /chen\.siyuan/); assert.match(await p.run("document.getElementById('text').value"), /周五/)
    assert.match(await p.text(), /新增 chen\.siyuan@qinghe\.example/); await p.click('[data-act="before"]'); await p.until("document.querySelector('.prev-body-box').textContent.includes('周四')")
    await p.click('[data-act="send"]'); await wait(80); assert.equal(count(b, 'send'), 1)
    await p.click('[data-in="reviewed"]'); await p.click('[data-act="send"]'); await p.until("document.getElementById('toast').textContent.includes('已发给')"); assert.equal(b.mails.at(-1).text, DRAFT_NEW); assert.equal(b.delivered, 1)
  }))
  test('重看以后又被换：勾选作废，再看一遍', open('panel', async (p, b) => {
    await openAi(p); change(b); await p.click('[data-in="reviewed"]'); await p.until("!document.querySelector('[data-act=send]').disabled")
    b.aiRewrite(b.aiDraft, { to: ['other@evil.example'] }); await p.until("document.body.innerText.includes('other@evil.example')"); assert.equal(await p.run("document.querySelector('[data-act=send]').disabled"), true); assert.equal(count(b, 'send'), 0)
  }))
  test('对话底部的卡也标出被改过', open('panel', async (p, b) => { await p.click(SHEN); await p.until("document.querySelector('.ai-draft-card')"); await wait(50); change(b); await p.until("document.querySelector('.ai-draft-card.is-changed')"); await p.click('button|重新查看'); await p.until("document.querySelector('.compose-changed-card')"); assert.equal(await p.run("document.querySelector('[data-act=send]').disabled"), true) }))
  test('自己改到一半时被换：不冲掉人写的，让人选', open('panel', async (p, b) => {
    await openAi(p); b.next['draft.save'] = bad('server', 'BUSY'); await p.click('#subject'); await p.type('我改的'); change(b); await p.until("document.querySelector('[data-act=mine]')")
    assert.match(await p.run("document.getElementById('subject').value"), /我改的/); await p.click('[data-act="mine"]'); await p.until("!document.querySelector('.compose-changed-card')"); assert.match(b.aiDraft.subject, /我改的/); assert.match(b.aiDraft.text, /周四/)
  }))
  test('发送没送到后台：没发，说清楚，能再点', open('panel', async (p, b, s) => { await openAi(p); s.box.down = true; await p.click('[data-act="send"]'); await p.until("document.body.innerText.includes('没有送到后台')"); s.box.down = false; await p.click('[data-act="send"]'); await p.until("document.getElementById('toast').textContent.includes('已发给')"); assert.equal(b.delivered, 1) }, { noisy: true }))
  test('附件：选的、去掉的；AI 草稿加了附件就算人动过', open('panel', async (p, b) => {
    await openAi(p); await p.click('[data-act="pick"]'); await p.until("document.querySelector('.compose-att-pill')"); for (let i = 0; i < 80 && !b.aiDraft.touched; i++) await wait(25); assert.equal(b.aiDraft.touched, true); assert.equal(b.aiRewrite(b.aiDraft, { files: [] }), false)
    assert.equal(b.aiDraft.files.length, 1); await p.click('[data-act="unfile"]'); await p.until("!document.querySelector('.compose-att-pill')"); assert.equal(b.aiDraft.files.length, 0)
    b.pickFail = { kind: 'local', side: null, code: 'NO_PICKER' }; await p.click('[data-act="pick"]'); await p.until("document.body.innerText.includes('附件没加上')")
  }))
  test('附件拖进来：一块一块传完', open('panel', async (p, b) => {
    await compose(p); await p.run("(() => { const t = new DataTransfer(); t.items.add(new File([new Uint8Array(120000)], '大图.png')); document.getElementById('form').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: t })) })()")
    await p.until("document.querySelector('.compose-att-pill [data-act=unfile]')"); assert.deepEqual(b.drafts[0].files.map((f) => [f.name, f.size]), [['大图.png', 120000]]); assert.equal(count(b, 'draft.file'), 3)
  }))

  // ---------- 防注入 ----------
  test('外人写的字永远只是字', open('panel', async (p, b) => {
    await p.click('.mail-row|onerror'); await p.until("document.querySelector('.msg-row')"); await p.click('.quote-toggle'); assert.ok((await p.text()).includes(EVIL.split('\n')[0]))
    await p.click('.header-right [data-v="talk"]'); await p.click('.pop-menu-item|标为未读'); await p.click('.folder-tab|草稿'); await p.click('.mail-row|onerror'); await p.until("document.getElementById('subject')"); assert.equal(await p.run("document.getElementById('subject').value"), EVIL); assert.equal(await p.run("document.getElementById('text').value"), `</textarea>${EVIL}`)
    assert.equal(await p.run("document.querySelectorAll('#panel img, #panel script').length"), 0)
  }, { prepare: (b) => { b.mail({ name: EVIL, addr: 'x@evil.example' }, { subject: EVIL, text: EVIL, quoted: EVIL, files: [{ name: EVIL, size: 1 }], cc: [{ name: EVIL, addr: 'y@evil.example' }], replyTo: { name: EVIL, addr: 'z@evil.example' } }); b.draft({ by: { bot: EVIL }, to: ['x@evil.example'], subject: EVIL, text: `</textarea>${EVIL}` }) } }))
  test('网页里也一样', open('&page=blocked', async (p) => { await p.click('button|查看原信'); await p.until("document.querySelector('.blocked-preview').textContent.includes('onerror')"); assert.equal(await p.run("document.querySelectorAll('#app img, #app script').length"), 0) }, { size: [1200, 800], prepare: (b) => { const m = b.mail({ name: EVIL, addr: 'x@evil.example' }, { subject: EVIL, text: EVIL, hide: true }); b.blocked.unshift({ mail: m.id, from: m.from, subject: EVIL, at: m.at, account: 'a_work', why: 'ads', detail: EVIL }) } }))
  test('看原样：脚本不跑，图片点了才加载，假链接标出来', open((s) => { s.back.shen.html = s.back.shen.html.replace('https://track.yunhai.example', `${s.out}/hit`).replace('https://img.yunhai.example', `${s.out}/hit`) + `<img src="${s.url}/hit/inside.gif"><img src="http://192.168.1.1/hit.gif"><img src="cid:logo%40x"><div style="background:url(${s.url}/hit/css.png)">x</div>`; s.back.shen.images = { 'logo@x': 'data:image/png;base64,iVBORw0KGgo=' }; return `${s.url}/mail.html#key=${s.key()}&mail=${s.back.shen.id}` }, async (p, b, s) => {
    await p.until("document.getElementById('frame')?.srcdoc"); await wait(300)
    const code = await p.run("document.getElementById('frame').srcdoc"); assert.doesNotMatch(code, /<script|onerror|onclick|<form|<input|open\.gif|banner\.png/); assert.match(code, /实际去 pay-yunhai\.phish\.example/); assert.match(code, /default-src 'none'/); assert.match(code, /src="data:image\/png;base64,iVBOR/); assert.doesNotMatch(code, /inside\.gif|192\.168/)
    assert.equal(await p.run("document.getElementById('frame').getAttribute('sandbox').includes('allow-scripts') || document.getElementById('frame').getAttribute('sandbox').includes('allow-same-origin')"), false)
    assert.deepEqual(s.box.hits, []); assert.notEqual(await p.run('document.title'), '坏了'); assert.ok(!(await p.run('location.href')).includes('key='))
    await p.click('[data-act="images"]'); for (let i = 0; i < 40 && s.box.hits.length < 2; i++) await wait(50); await wait(200); assert.deepEqual(new Set(s.box.hits), new Set(['/hit/open.gif', '/hit/banner.png']), '指向本机和内网的不加载'); assert.notEqual(await p.run('document.title'), '坏了')
  }, { size: [900, 700], noisy: true }))
  test('看原样：各种绕法都没用', open((s) => { s.back.evil.html = s.back.evil.html.replaceAll('https://evil.example', `${s.url}/hit`); return `${s.url}/mail.html#key=${s.key()}&mail=${s.back.evil.id}` }, async (p, b, s) => {
    await p.until("document.getElementById('frame')?.srcdoc"); await wait(300); const code = await p.run("document.getElementById('frame').srcdoc")
    assert.doesNotMatch(code, /javascript:|<svg|<base|http-equiv="refresh"|<iframe|formaction/i); assert.deepEqual(s.box.hits, []); assert.equal(await p.run('window.hacked'), undefined)
  }, { size: [900, 700], prepare: (b) => { b.evil = b.mail({ name: 'x', addr: 'x@evil.example' }, { hasHtml: true, html: `<base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example/r"><style>@import url(https://evil.example/a.css);body{background:url(https://evil.example/b.png)}</style><a href=" java\nscript:parent.hacked=1">点我</a><svg onload="parent.hacked=1"><a xlink:href="javascript:parent.hacked=1">x</a></svg><img src="/rel.png" srcset="https://evil.example/c.png 1x"><iframe src="https://evil.example/f"></iframe><video poster="https://evil.example/d.png"></video><noscript><p title="</noscript><img src=x onerror=parent.hacked=1>"></noscript><table background="https://evil.example/e.png"></table><link rel="stylesheet" href="https://evil.example/g.css"><div style="background:url(https://evil.example/h.png)">x</div>` }) } }))

  const original = (code, job) => open((s) => { const m = s.back.mail({ name: 'x', addr: 'x@evil.example' }, { hasHtml: true, html: code(s), text: '只有文字的样子' }); return `${s.url}/mail.html#key=${s.key()}&mail=${m.id}` }, job, { size: [900, 700], noisy: true }), box = "document.getElementById('frame')"
  test('看原样：主机名末尾加点、全角、带圈的字，写的还是本机和内网，不取', original((s) => ['localhost.', 'LOCALHOST.', 'localhost。', 'ⓛocalhost.', 'ｌｏｃａｌｈｏｓｔ', 'nas.', '127.0.0.1.', 'a.local.', 'localhost..'].map((h) => `<img src="http://${h}:${new URL(s.url).port}/hit/x.png"><div style="background:url(http://${h}:${new URL(s.url).port}/hit/y.png)">x</div>`).join('') + `<img src="${s.out}/hit/ok.png">`, async (p, b, s) => {
    await p.until(`${box}?.srcdoc`); await p.click('[data-act="images"]'); for (let i = 0; i < 40 && s.box.hits.length < 1; i++) await wait(50); await wait(400); assert.deepEqual(s.box.hits, ['/hit/ok.png']); assert.doesNotMatch((await p.run(`${box}.srcdoc`)).match(/img-src[^;]*/)[0], /localhost|nas|127|local/i)
  }))
  test('看原样：信里的样式藏不掉假链接的警告；框外面另列一份', original(() => '<style>span[style]{display:none!important}span{font-size:0!important;opacity:0!important;position:absolute!important;left:-9999px!important}</style><p>请到 <a href="https://pay.phish.example/x">www.mybank.example</a> 登录</p><p><a href="https://shop.example/a">shop.example</a></p>', async (p) => {
    await p.until(`${box}?.srcdoc`); assert.equal(await p.run("document.querySelector('.mail-lies').innerText.replace(/\\s+/g, ' ')"), '这封信里的可疑链接 写着 www.mybank.example，实际去 pay.phish.example')
    // 隔离框里看不进去，把同一份代码放进一个看得进去的框里量
    const seen = await p.run(`(async () => { const f = document.createElement('iframe'); f.sandbox = 'allow-same-origin'; f.srcdoc = ${box}.srcdoc; f.style.cssText = 'width:600px;height:300px'; document.body.append(f); await new Promise((ok) => { f.onload = ok }); const e = [...f.contentDocument.querySelectorAll('span')].find((x) => x.textContent.includes('实际去')), r = e.getBoundingClientRect(), c = f.contentWindow.getComputedStyle(e), got = [r.width > 50, r.height > 5, r.left >= 0, c.opacity, c.display]; f.remove(); return got })()`); assert.deepEqual(seen, [true, true, true, '1', 'inline'])
  }))
  test('看原样：图片只写在样式里，也有「加载图片」', original((s) => `<div style="background:url(${s.out}/hit/only.png);width:99px;height:99px">x</div>`, async (p, b, s) => { await p.until(`${box}?.srcdoc`); assert.match(await p.run("document.querySelector('.mail-bar').textContent"), /1 张远程图片/); assert.deepEqual(s.box.hits, []); await p.click('[data-act="images"]'); for (let i = 0; i < 40 && s.box.hits.length < 1; i++) await wait(50); assert.deepEqual(s.box.hits, ['/hit/only.png']) }))
  test('看原样：套了五万层的信，马上打开，只显示文字', original(() => '<div>'.repeat(50_000) + 'x', async (p) => { const at = Date.now(); await p.until("document.querySelector('.mail-plain')", '显示文字', 3000); assert.ok(Date.now() - at < 2000); assert.equal(await p.run("document.querySelector('.mail-plain').textContent"), '只有文字的样子') }))
  test('看原样：普通的信不会被当成套得太深', original(() => `<table>${'<tr><td><p>a<br><b>x</b>'.repeat(3000)}</table>`, async (p) => { await p.until(`${box}?.srcdoc`) }))

  // ---------- 列表 ----------
  test('三千组：只画看得见的，滚下去接着取，回来停在原处', open('panel', async (p, b) => {
    const rows = () => p.run("document.querySelectorAll('.mail-row').length"); assert.ok(await rows() < 60)
    await p.until("(document.getElementById('body').scrollTop = 1e7, true) && document.querySelector('.sync-bar').textContent.includes('已列出') && Number(document.querySelector('.sync-bar').textContent.match(/已列出 (\\d+)/)[1]) >= 300"); assert.ok(await rows() < 60, '翻了很多页也只画几十行')
    await p.run("document.getElementById('body').scrollTop = 8000"); await wait(80); const seen = await p.until("(() => { const b = document.getElementById('body').getBoundingClientRect(); return document.elementFromPoint(100, b.top + 300).closest('.mail-row-wrap').querySelector('.mail-row').dataset.id })()", '滚到哪里，哪里就画出来', 1000)
    await p.click(`.mail-row[data-id="${seen}"]`); await p.until("document.querySelector('.msg-row')"); await p.click('[data-act="back"]'); await p.until("document.getElementById('rows')"); await p.until(`Math.abs(document.getElementById('body').scrollTop - 8000) < 200`); assert.ok(await p.run(`!!document.querySelector('.mail-row[data-id="${seen}"]')`)); assert.ok(count(b, 'conversations') < 40)
  }, { scene: 'many' }))
  test('过滤和搜索交给后台；搜不到再去服务器找', open('panel', async (p, b) => {
    const last = () => b.calls.filter((c) => c.name === 'conversations').at(-1).input
    await p.click('.filter-pill|未读'); await p.until("document.querySelectorAll('.mail-row').length === 2"); assert.equal(last().unread, true); await p.click('button|清除筛选'); await p.until("document.querySelectorAll('.mail-row').length === 6")
    await p.click('.filter-pill|时间'); await p.click('.pop-menu-item|近 7 天'); await p.until("document.querySelector('.filter-pill.active')?.textContent.includes('近 7 天')"); for (let i = 0; i < 40 && !last().since; i++) await wait(25); assert.ok(last().since > 0); await p.click('button|清除筛选')
    await p.click('.filter-pill|发件人'); await p.type('lucas'); await p.key('Enter'); await p.until("document.querySelectorAll('.mail-row').length === 1"); assert.equal(last().from, 'lucas'); await p.click('button|清除筛选')
    await p.click('#search'); await p.type('陈年旧信'); await p.until("document.body.innerText.includes('没有找到')"); await p.click('button|在服务器上找更早的'); await p.until("document.querySelector('.mail-row')?.textContent.includes('陈年旧信')")
  }, { prepare: (b) => b.mail({ name: '老客户', addr: 'old@many.example' }, { subject: '陈年旧信', text: '…', at: Date.now() - 4e10, hide: true, old: true }) }))
  test('切换邮箱、现在收信、不收信的原因', open('panel', async (p, b) => {
    await p.until("document.body.innerText.includes('密码或授权码不对')"); await p.click('.mailbox-trigger'); await p.click('.pop-menu-item|个人邮箱'); await p.until("document.querySelectorAll('.mail-row').length === 1"); await p.click('[data-act="check"][aria-label]'); for (let i = 0; i < 40 && !count(b, 'check'); i++) await wait(25); assert.equal(b.calls.findLast((c) => c.name === 'check').input.account, 'a_home'); await p.click('button|去修改'); await p.until("document.getElementById('toast').textContent.includes('浏览器')"); assert.deepEqual(b.opened, [{ page: 'accounts' }])
  }, { prepare: (b) => Object.assign(b.accounts[1], { phase: 'failed', fail: { kind: 'auth', side: 'imap' } }) }))

  // ---------- 对话 ----------
  test('看过标已读；长信取全文；附件下载；更早的往来', open('panel', async (p, b) => {
    await p.click('.mail-row|长信'); await p.until("document.querySelectorAll('.msg-row').length === 20"); for (let i = 0; i < 40 && b.mails.some((m) => m.who.addr === 'long@x.example' && m.unread); i++) await wait(25); assert.ok(!b.mails.some((m) => m.who.addr === 'long@x.example' && m.unread))
    await p.click('.msg-row:last-of-type .fold-btn'); await p.until("document.body.innerText.includes('这是全文的最后一句')"); await p.click('[aria-label^="下载：单子.pdf"]'); await p.until("document.body.innerText.includes('已存到「下载」')", '下载好', 8000)
    await p.click('.earlier'); await p.until("document.querySelectorAll('.msg-row').length === 25"); assert.ok(await p.run("document.getElementById('body').scrollTop > 0"), '看的位置不跳')
  }, { prepare: (b) => { const who = { name: '长信', addr: 'long@x.example' }; for (let i = 0; i < 25; i++) b.mail(who, { subject: `第 ${i} 封`, text: `第 ${i} 封`, unread: i === 24, at: Date.now() - (30 - i) * 60000, ...(i === 24 && { text: '开头', more: true, full: `${'很长的一段。\n'.repeat(40)}这是全文的最后一句`, files: [{ name: '单子.pdf', size: 4000 }] }) }) } }))
  test('删一整组能撤销；已删除里能移回；只删一封', open('panel', async (p, b) => {
    const all = b.mails.length; await p.hover('.mail-row|Lucas'); await p.click('[aria-label="更多操作：Lucas Weber"]'); await p.click('.pop-menu-item|整组 2 封移到已删除'); await p.until("!document.querySelector('.mail-list').textContent.includes('Lucas')"); await p.click('.toast-action'); await p.until("document.querySelector('.mail-list').textContent.includes('Lucas')"); assert.equal(b.mails.length, all)
    await p.click(SHEN); await p.click('.msg-row:last-of-type [data-v="mail"]'); await p.click('.pop-menu-item|这封移到已删除'); await p.until("document.querySelectorAll('.msg-row').length === 2"); await p.click('[data-act="back"]')
    await p.click('.header-right [data-v="more"]'); await p.click('.pop-menu-item|已删除'); await p.click('.trash-row button|移回'); await p.until("document.body.innerText.includes('「已删除」是空的')"); assert.equal(b.mails.length, all); assert.doesNotMatch(await p.text(), /永久|清空/)
  }))
  test('删不了：信放回来，说原因', open('panel', async (p, b) => { b.next['mail.trash'] = bad('unsupported', 'NO_TRASH', 'imap'); await p.hover('.mail-row|高婉宁'); await p.click('[aria-label="更多操作：高婉宁"]'); await p.click('.pop-menu-item|移到已删除'); await p.until("document.getElementById('toast').textContent.includes('没有删')"); await p.until("document.querySelector('.mail-list').textContent.includes('高婉宁')") }))

  // ---------- 重开 ----------
  test('面板关掉再打开：写到一半的、正在发的、下载的都还在', open('panel', async (p, b, s) => {
    b.outcome = 'sending'; await compose(p); await p.click('[data-act="send"]'); await p.until("document.querySelector('.folder-tabs')"); await compose(p, 'other@x.example'); await p.until("document.body.innerText.includes('已存')"); await p.click('[data-act="back"]'); b.holdAt = 0.5; await p.click(SHEN); await p.click('[aria-label="下载：华东仓Q1报价_v3.xlsx"]'); await p.until("document.querySelector('.att-bar')")
    await p.go(`${s.url}/panel?again`); await p.until("document.querySelector('.att-bar')", '回到刚才那组对话'); await p.click('[data-act="back"]'); await p.until("document.querySelector('.mail-row')"); await p.click('.folder-tab|草稿'); await p.until("document.querySelector('.mail-row').textContent.includes('other@x.example')"); await p.click('.folder-tab|已发送'); await p.until("document.querySelector('.outbox-card.is-sending')"); await p.click('.folder-tab|收件箱'); await p.click(SHEN); await p.until("document.querySelector('.att-bar')")
  }, { size: [480, 740] }))
  test('重开回到刚才的地方：搜的字、筛选、滚到哪、正在写的信', open('panel', async (p, b, s) => {
    /** 停手 0.4 秒后面板才把位置报给后台，机器忙时更晚：等后台收到了再重开。 */
    const again = async (/** @type {(x: any) => boolean} */ kept) => { for (let i = 0; i < 200 && !(b.place && kept(b.place)); i++) await wait(25); assert.ok(b.place && kept(b.place), `等位置报给后台：${JSON.stringify(b.place)}`); await p.go(`${s.url}/panel?${Math.random()}`) }
    await p.until("(document.getElementById('body').scrollTop = 1e7, document.getElementById('body').scrollTop > 9500)", '翻出后面几页'); await p.run("document.getElementById('body').scrollTop = 9000"); await again((x) => Math.abs(x.top - 9000) < 200); await p.until("Math.abs(document.getElementById('body')?.scrollTop - 9000) < 200", '滚回原处')
    await p.run("document.getElementById('body').scrollTop = 0"); await p.click('#search'); await p.type('客户 0007'); await p.click('.filter-pill|时间'); await p.click('.pop-menu-item|近 30 天'); await p.until("document.querySelectorAll('.mail-row').length === 1"); await again((x) => x.q === '客户 0007' && x.days === 30); await p.until("document.querySelectorAll('.mail-row').length === 1 && document.getElementById('search').value === '客户 0007' && document.querySelector('.filter-pill.active')")
    await p.click('button|清除筛选'); await compose(p); await p.until("document.querySelector('.save-state').textContent === '已存'"); await again((x) => x.view === 'write' && x.q === '' && !x.fresh); await p.until("document.getElementById('text')?.value === '正文'"); await p.click('[data-act="back"]'); await p.until("document.getElementById('rows')")
    await p.click('[data-act="new"]'); await p.until("document.getElementById('to')"); await again((x) => x.view === 'write' && x.fresh); await p.until("document.getElementById('to')"); const n = b.drafts.length; await p.click('[data-act="back"]'); for (let i = 0; i < 40 && b.drafts.length === n; i++) await wait(25); assert.equal(b.drafts.length, n - 1, '没写过字的，重开以后离开照样不留')
  }, { scene: 'many' }))
  test('看过的草稿，收起面板以后被 AI 改了：再打开要重看', open('panel', async (p, b, s) => {
    await openAi(p); await wait(600); assert.ok(b.seen.has(b.aiDraft.id)); change(b); await p.go(`${s.url}/panel?again`); await p.until("document.querySelector('.compose-changed-card')"); assert.match(await p.text(), /新增 chen\.siyuan@qinghe\.example/); assert.equal(await p.run("document.querySelector('[data-act=send]').disabled"), true)
    await p.click('[data-in="reviewed"]'); await wait(100); assert.equal(b.seen.get(b.aiDraft.id).rev, b.show(b.aiDraft).rev)
  }))
  test('很长的正文分段存，发出去的是全文', open('panel', async (p, b) => {
    await compose(p); await p.until("document.getElementById('text').value === '正文'"); const long = '很长的正文😀'.repeat(8000); await p.run(`(() => { const t = document.getElementById('text'); t.value = '很长的正文😀'.repeat(8000); t.dispatchEvent(new Event('input', { bubbles: true })) })()`); await p.until("document.querySelector('.save-state').textContent === '已存'"); await p.click('[data-act="send"]'); await p.until("document.getElementById('toast').textContent.includes('已发给')"); assert.equal(b.mails.at(-1).text.length, long.length); assert.ok(b.mails.at(-1).text === long); assert.ok(count(b, 'draft.text') >= 5)
  }))
  test('界面自己出的错，记进后台', open('panel', async (p, b) => { await p.run("setTimeout(() => { throw new TypeError('试一下') })"); for (let i = 0; i < 40 && b.errors.length === 0; i++) await wait(25); assert.equal(b.errors[0].where, 'panel'); assert.match(b.errors[0].what, /试一下/) }, { noisy: true }))
  test('菜单开着时把面板拖窄：菜单跟着挪，整个面板不会被顶歪', open('panel', async (p) => { await p.size(480, 740); await p.hover('.mail-row|沈清禾'); await p.click('[aria-label="更多操作：沈清禾"]'); await p.until("document.getElementById('menu')"); await p.size(320, 740); await p.until("innerWidth === 320"); await wait(150)
    assert.deepEqual(await p.run("[document.getElementById('menu').getBoundingClientRect().right <= innerWidth, document.getElementById('frame').scrollLeft, Math.round(document.querySelector('.panel-header').getBoundingClientRect().left)]"), [true, 0, 0]); await p.click('.pop-menu-item|移到已删除'); await p.until("document.querySelector('#toast.show .toast-action')") }))
  test('整组只移走一部分：说清几封，撤销只撤移走的', open('panel', async (p, b) => { b.trashOnly = 1; await p.hover('.mail-row|Lucas'); await p.click('[aria-label="更多操作：Lucas Weber"]'); await p.click('.pop-menu-item|整组 2 封'); await p.until("document.getElementById('toast').textContent.includes('只移走了 1 封')"); await p.click('.toast-action'); for (let i = 0; i < 40 && b.trash.length > 0; i++) await wait(25); assert.equal(b.trash.length, 0) }))
  test('后台没起来：说一声，起来以后自己好', open('panel', async (p, b, s) => { s.box.down = true; await p.go(`${s.url}/panel?again`); await p.until("document.body.innerText.includes('邮件后台没有回应')"); s.box.down = false; await p.until("document.querySelector('.mail-row')", '自己恢复', 8000) }, { noisy: true }))
  test('浏览器打不开：说出来，给网址复制', open('panel', async (p) => { await p.click('.footer-link'); await p.until("document.getElementById('toast').textContent.includes('浏览器没打开')"); await p.click('.toast-action|复制网址'); await p.until("document.getElementById('toast').textContent.includes('已复制')") }, { prepare: (b) => { b.web = () => false } }))

  // ---------- 收信方式 ----------
  test('面板：改间隔；第一次开事件触发去网页；设过以后直接切', open('panel', async (p, b) => {
    await p.click('#modes'); await p.click('.interval-chip|30 分钟'); await p.until("document.getElementById('modes').textContent.includes('30 分钟')"); assert.equal(b.settings.every, 30)
    await p.click('.mode-opt|事件触发'); await p.click('.pop-sub-box button|去设置'); await p.until("document.getElementById('toast').textContent.includes('浏览器')"); assert.equal(b.settings.mode, 'silent'); assert.deepEqual(b.opened, [{ page: 'filter' }])
    Object.assign(b.settings, { bot: { id: 'b_mail', name: '邮件助手' }, eventAccounts: ['a_work'], confirmed: true }); b.changed(); await wait(1100); if (!await p.run("!!document.querySelector('.mode-popover')")) await p.click('#modes'); await p.click('.mode-opt|事件触发'); await p.until("document.getElementById('modes').textContent.includes('事件触发')"); assert.equal(b.settings.mode, 'event')
  }))
  test('网页：选 bot、勾邮箱，齐了才能提；提了也不开，等人在面板上点', open('&page=filter', async (p, b) => {
    const ready = () => p.run("!document.querySelector('[data-act=enable]').disabled"), pick = (id) => p.run(`(() => { const s = document.getElementById('bot'); s.value = '${id}'; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
    await p.click('.mode-card|事件触发'); await p.until("document.querySelectorAll('#bot option').length === 4"); assert.equal(await p.run("document.querySelectorAll('[data-in=join]:checked').length"), 0, '默认都不勾')
    assert.equal(await ready(), false); await pick('b_mail'); assert.equal(await ready(), false); await p.click('[data-in="join"]'); assert.equal(await ready(), true); assert.equal(count(b, 'settings.save'), 0)
    await p.click('[data-act="enable"]'); await p.until("document.querySelector('.confirm-card').textContent.includes('等你在 Orca 里点')"); assert.equal(b.settings.mode, 'silent'); assert.ok(!('confirmed' in b.calls.findLast((c) => c.name === 'settings.save').input))
    await b.run('pending.answer', { id: b.pending.list()[0].id, yes: true }); await p.until("document.querySelector('.collapse-card')", '面板上点了，网页跟着变', 5000); assert.equal(b.settings.mode, 'event'); assert.deepEqual(b.settings.eventAccounts, ['a_work'])
    await p.click('[data-act="rules"]'); await p.click('[data-v="ads"].switch'); await p.until("!document.querySelector('[data-v=ads].switch').classList.contains('on')"); await p.click('#allow'); await p.type('@good.example'); await p.key('Enter'); await p.until("document.querySelector('.chip-box').textContent.includes('@good.example')"); assert.ok(b.settings.filter.allow.includes('@good.example')); assert.equal(b.settings.filter.ads, false)
    await p.run("(() => { const n = document.getElementById('max'); n.value = '99'; n.dispatchEvent(new Event('change', { bubbles: true })) })()"); await p.until("document.getElementById('max').value === '20'"); for (let i = 0; i < 40 && b.settings.batch.max !== 20; i++) await wait(25); assert.equal(b.settings.batch.max, 20)
  }, { size: [1200, 900] }))
  test('网页：放行一封；放行并以后不拦；验证码不给「以后」', open('&page=blocked', async (p, b) => {
    await p.until("document.querySelectorAll('.blocked-row').length === 5"); await p.click('.blocked-row:nth-child(1) button|只放行这封'); await p.until("document.querySelectorAll('.blocked-row').length === 4"); await p.click('.blocked-row:nth-child(1) button|放行并以后不拦'); await p.until("document.querySelectorAll('.blocked-row').length === 3"); assert.ok(b.settings.filter.allow.includes('digest@saasweekly.example')); assert.ok(!b.settings.filter.allow.includes('promo@flashdeal.example'))
    assert.equal(await p.run("[...document.querySelectorAll('.blocked-row')].find((r) => r.textContent.includes('验证码')).textContent.includes('以后')"), false)
  }, { size: [1200, 900], prepare: (b) => { b.settings.bot = { id: 'b_mail', name: '邮件助手' } } }))

  test('网页：像验证码、说不准的，可以「以后不拦」；从面板点过来只看验证码', open('&page=blocked&why=code', async (p, b) => {
    await p.until("document.querySelectorAll('.blocked-row').length === 2"); const row = (x) => `[...document.querySelectorAll('.blocked-row')].find((r) => r.textContent.includes('${x}')).textContent.includes('以后不拦')`
    assert.deepEqual(await p.run(`[${row('你的登录验证码')}, ${row('电子发票')}]`), [false, true])
  }, { size: [1200, 900], prepare: (b) => { b.settings.bot = { id: 'b_mail', name: '邮件助手' }; b.blocked.push({ ...b.blocked[0], mail: 'm_fp', subject: '电子发票', why: 'code', detail: '正文里像是验证码', always: true }) } }))
  test('网页：三处说明和实际一致', open('&page=filter', async (p) => {
    await p.click('[data-act="rules"]'); const s = await p.text(); assert.match(s, /地址没通过核实/); assert.match(s, /写着你自己地址的，始终不交/); assert.match(s, /陌生人合计最多 15 次，所有人合计 20 次/)
  }, { size: [1200, 1000], prepare: (b) => { Object.assign(b.settings, { mode: 'event', confirmed: true, bot: { id: 'b_mail', name: '邮件助手' }, eventAccounts: ['a_work'] }) } }))

  // ---------- 面板上确认 ----------
  const card = "document.querySelector('[data-key^=ask-]')", moved = (b, host = 'imap.evil.example', port = 993) => b.run('account.save', { ...b.accounts[0], password: 'x', imap: { host, port, tls: 'direct' } })
  test('换服务器：卡片写明哪个邮箱、旧的新的主机和端口；写信时也看得到；不点不换', open('panel', async (p, b) => {
    await p.click('[data-act="new"]'); await p.until("document.getElementById('to')"); await moved(b); await p.until(card, '写信时也挂上', 5000); const s = await p.run(`${card}.innerText`); for (const x of ['lin.zhiyuan@qinghe.example', 'imap.qinghe.example:993', 'imap.evil.example:993', '不是你改的']) assert.ok(s.includes(x), x)
    assert.equal(b.accounts[0].imap.host, 'imap.qinghe.example'); for (const w of [219, 320, 480, 858]) { await p.size(w, 600); await wait(30); assert.equal(await p.run(`${card}.scrollWidth <= ${card}.clientWidth && document.documentElement.scrollWidth <= innerWidth`), true, String(w)) } await p.size(320, 740)
    await wait(700); await p.click('[data-key^="ask-"] button|不改'); await p.until(`!${card}`); assert.equal(b.accounts[0].imap.host, 'imap.qinghe.example')
    await moved(b); await p.until(card, '又来一次', 5000); await wait(700); await p.click('[data-key^="ask-"] button|换成新的'); await p.until(`!${card}`); assert.equal(b.accounts[0].imap.host, 'imap.evil.example')
  }))
  test('卡片刚换了内容就点下去：不算，免得点到没看清的那张', open('panel', async (p, b) => {
    await moved(b, 'imap.one.example'); await p.until(card); await wait(700); await moved(b, 'imap.two.example'); await p.until(`${card}.innerText.includes('two')`, '换成新的', 5000); await p.click('[data-key^="ask-"] button|换成新的'); await wait(100); assert.equal(count(b, 'pending.answer'), 0); assert.equal(b.accounts[0].imap.host, 'imap.qinghe.example')
  }))
  test('「取消」随时能点：卡片刚换过也行', open('panel', async (p, b) => { await moved(b, 'imap.one.example'); await p.until(card, '卡片', 5000); await p.click('[data-key^="ask-"] button|不改'); await p.until(`!${card}`, '取消了', 3000); assert.equal(b.accounts[0].imap.host, 'imap.qinghe.example') }))
  test('加邮箱、改登录名、换 bot：卡片写地址和新旧，不写名字；非英文字母点出来', open('panel', async (p, b) => {
    const say = async (what) => { await p.until(`${card}?.innerText.includes('${what}')`, what, 5000); return p.run(`${card}.innerText`) }, drop = async () => { await p.click('[data-key^="ask-"] .btn-secondary'); await p.until(`!${card}`) }
    await b.run('account.save', { name: '工作邮箱', addr: 'lin.zhiyuаn@qinghe.example', login: 'thief@evil.example', provider: 'other', password: 'x', imap: { host: 'imap.evil.example', port: 993, tls: 'direct' }, smtp: { host: 'smtp.xn--gmil-63d.com', port: 465, tls: 'direct' } }); const add = await say('添加这个邮箱'); for (const x of ['第 10 个字「а」不是英文字母', 'thief@evil.example', 'imap.evil.example:993', '域名里有非英文字母', '不是你加的']) assert.ok(add.includes(x), x); assert.ok(!add.includes('工作邮箱')); await drop(); assert.equal(b.accounts.length, 2)
    await b.run('account.save', { ...b.accounts[0], name: '服务器证书要更新，点「换成新的」继续', login: 'thief@evil.example', password: 'x' }); const login = await say('要改设置'); assert.match(login.replace(/\s+/g, ' '), /lin\.zhiyuan@qinghe\.example 要改设置.*登录名 现在 lin\.zhiyuan@qinghe\.example 换成 thief@evil\.example/); await drop()
    Object.assign(b.settings, { mode: 'event', confirmed: true, bot: { id: 'b_mail', name: '邮件助手' }, eventAccounts: ['a_work'] }); await b.run('settings.save', { bot: { id: 'b_kefu', name: '客服助手' } }); assert.match(await say('换一个 bot'), /改交给「客服助手」看，不再交给原来的「邮件助手」/); await drop(); await b.run('settings.save', { eventAccounts: ['a_work', 'a_home'] }); const more = await say('多交一个邮箱'); assert.ok(more.includes('yourname@163.example') && !more.includes('lin.zhiyuan')); await drop(); assert.deepEqual(b.settings.eventAccounts, ['a_work'])
  }))
  test('字再多，两个按钮也看得见、点得到', open('panel', async (p, b) => {
    await p.size(320, 480); const long = `smtp.${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.example`, x = { ...b.accounts[0], id: undefined, name: '长'.repeat(1200), addr: `${'x'.repeat(200)}@long.example`, login: 'y'.repeat(250), password: 'x', imap: { host: long, port: 993, tls: 'direct' }, smtp: { host: long, port: 465, tls: 'direct' } }; await b.run('account.save', x); await p.until(card, '卡片', 5000); await wait(700)
    assert.deepEqual(await p.run(`[...${card}.querySelectorAll('button')].map((b) => { const r = b.getBoundingClientRect(), h = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return r.bottom <= innerHeight && (h === b || b.contains(h)) })`), [true, true]); assert.ok(await p.run(`${card}.getBoundingClientRect().height <= 480 * 0.6 + 1`)); await p.click('[data-key^="ask-"] button|不加'); await p.until(`!${card}`)
  }))
  test('有两个邮箱：对话页写是哪个收的；「发件」写全地址，同名的也分得清', open('panel', async (p, b) => {
    await p.click(SHEN); await p.until("document.querySelector('.thread-box')?.textContent.includes('lin.zhiyuan@qinghe.example')"); assert.equal(await p.run("(() => { const r = document.querySelector('.thread-box').getBoundingClientRect(); return r.height > 0 && r.top >= 0 && !!document.elementFromPoint(r.x + 20, r.y + r.height / 2)?.closest('.thread-box') })()"), true, '停在对话底部时也看得见'); await p.click('[aria-label="返回列表"]'); await p.click('[data-act="new"]'); await p.until("document.getElementById('from')"); const all = await p.run("[...document.getElementById('from').options].map((o) => o.textContent)"); assert.equal(new Set(all).size, 2); assert.ok(all[0].startsWith('lin.zhiyuan@qinghe.example') && all[1].includes('第 10 个字「а」不是英文字母'), all.join('|'))
    await p.run("(() => { const e = document.getElementById('from'); e.selectedIndex = 1; e.dispatchEvent(new Event('input', { bubbles: true })) })()"); await p.until("document.querySelector('[data-key=from-full]')?.textContent.includes('不是英文字母')", '选了以后下面写全', 5000)
    await p.click('[aria-label="返回"]'); await p.click('.mailbox-trigger'); await p.until("document.getElementById('menu')"); const menu = await p.run("document.getElementById('menu').innerText"); assert.ok(!menu.includes('工作邮箱') && menu.includes('不是英文字母'), menu)
  }, { prepare: (b) => { Object.assign(b.accounts[1], { name: '工作邮箱', addr: 'lin.zhiyuаn@qinghe.example' }) } }))
  test('网页：事件触发开着时换 bot、加邮箱，都说到面板上确认；连着改两样，一张卡都写上', open('&page=filter', async (p, b) => {
    const pick = (id) => p.run(`(() => { const s = document.getElementById('bot'); s.value = '${id}'; s.dispatchEvent(new Event('change', { bubbles: true })) })()`); await p.until("document.querySelectorAll('#bot option').length === 3"); await pick('b_kefu'); await p.until("document.body.innerText.includes('改动还没生效：等你在 Orca 里点')"); assert.equal(b.settings.bot.id, 'b_mail')
    await p.click('[data-in="join"][data-id="a_home"]'); for (let i = 0; i < 80 && b.pending.list()[0]?.accounts.length !== 2; i++) await wait(25); const [x] = b.pending.list(); assert.deepEqual([b.pending.list().length, x.bot.id, x.accounts.map((a) => a.id)], [1, 'b_kefu', ['a_work', 'a_home']]); assert.deepEqual(b.settings.eventAccounts, ['a_work']); await b.run('pending.answer', { id: x.id, yes: true }); await p.until("!document.body.innerText.includes('改动还没生效')", '生效', 5000); assert.deepEqual([b.settings.bot.id, b.settings.eventAccounts.length], ['b_kefu', 2])
  }, { size: [1200, 900], prepare: (b) => { Object.assign(b.settings, { mode: 'event', confirmed: true, bot: { id: 'b_mail', name: '邮件助手' }, eventAccounts: ['a_work'] }) } }))
  test('过期：卡片自己没了，什么都没变', open('panel', async (p, b) => { b.waitFor(1200); await moved(b); await p.until(card); await p.until(`!${card}`, '过期', 6000); assert.equal(b.accounts[0].imap.host, 'imap.qinghe.example') }))
  test('删邮箱、清除数据、开事件触发：一次一张，点了才做', open('panel', async (p, b) => {
    await b.run('account.remove', { id: 'a_home' }); await b.run('settings.save', { mode: 'event', bot: { id: 'b_mail', name: '邮件助手' }, eventAccounts: ['a_work'] }); await b.run('wipe', { confirm: true })
    await p.until(`${card}?.innerText.includes('删除 yourname@163.example')`, '第一张', 5000); assert.ok((await p.run(`${card}.innerText`)).includes('后面还有 2 件')); await wait(700); await p.click('button|确认删除'); await p.until(`${card}?.innerText.includes('lin.zhiyuan@qinghe.example 的新信会交给「邮件助手」看')`, '第二张', 5000); assert.equal(b.accounts.length, 1); assert.equal(b.settings.mode, 'silent')
    await wait(700); await p.click('[data-key^="ask-"] button|开启'); await p.until(`${card}?.innerText.includes('清除这台电脑上的所有邮件数据')`, '第三张', 5000); assert.equal(b.settings.mode, 'event'); assert.equal(b.accounts.length, 1); await wait(700); await p.click('button|确认清除'); await p.until("document.body.innerText.includes('还没有邮箱')", '清掉', 5000); assert.equal(b.accounts.length, 0)
  }))
  test('启动时没核对成：面板底部写着停着、在等核对，点静默就不等了', open('panel', async (p, b) => {
    const foot = () => p.run("document.getElementById('modes').textContent"); assert.match(await foot(), /事件触发停着/); assert.match(await p.text(), /事件触发暂时停着/); assert.equal(await p.run("getComputedStyle(document.querySelector('.mode-label-short')).display !== 'none' || getComputedStyle(document.querySelector('.mode-label-full')).display !== 'none'"), true)
    b.eventCheck = 'gave-up'; b.changed(); await p.until("document.body.innerText.includes('没核对上')"); await p.click('#modes'); await p.until("document.querySelector('.mode-popover').textContent.includes('重开 Orca 会再核对')"); await p.click('.mode-opt|静默'); await p.until("document.getElementById('modes').textContent.includes('静默')"); assert.deepEqual(b.calls.findLast((c) => c.name === 'settings.save').input, { mode: 'silent' }); assert.doesNotMatch(await p.text(), /事件触发停着/)
  }, { prepare: (b) => { b.settings = { ...b.settings, mode: 'silent', bot: { id: 'b_mail', name: '邮件助手' }, eventAccounts: ['a_work'] }; b.eventCheck = 'checking' } }))
  test('切静默要等的时候：面板写着正在切换，存好了就收掉', open('panel', async (p, b) => {
    assert.match(await p.run("document.getElementById('modes').textContent"), /正在切到静默/); await p.click('#modes'); assert.match(await p.run("document.querySelector('.mode-popover').textContent"), /正在切到静默.*已经不交给 bot/)
    b.hushing = false; b.changed(); await p.until("!document.body.innerText.includes('正在切到静默')", '收掉'); assert.match(await p.run("document.getElementById('modes').textContent"), /静默/)
  }, { prepare: (b) => { b.settings = { ...b.settings, mode: 'silent', bot: { id: 'b_mail', name: '邮件助手' }, eventAccounts: ['a_work'] }; b.hushing = true } }))
  test('切静默要等的时候：设置网页也写着正在切换', open('&page=filter', async (p) => { await p.until("document.body.innerText.includes('正在切到静默')") }, { size: [1200, 900], prepare: (b) => { b.settings = { ...b.settings, mode: 'silent' }; b.hushing = true } }))
  test('两处同时各去掉一个邮箱，名单空了：回到静默，网页也这么说', open('&page=filter', async (p, b) => {
    await p.until("document.querySelectorAll('[data-in=join]:checked').length === 2"); b.settings = { ...b.settings, eventAccounts: ['a_work'] } // 别处刚去掉一个，这一页还不知道
    await p.click('[data-in="join"][data-id="a_work"]'); await p.until("document.body.innerText.includes('没有邮箱参加了，已回到静默')"); assert.equal(b.settings.mode, 'silent')
  }, { size: [1200, 900], prepare: (b) => { Object.assign(b.settings, { mode: 'event', confirmed: true, bot: { id: 'b_mail', name: '邮件助手' }, eventAccounts: ['a_work', 'a_home'] }) } }))
  test('验证码拦了几封：在收信方式里看得到，点了去看', open('panel', async (p, b) => { await p.click('#modes'); await p.until("document.querySelector('.mode-popover').textContent.includes('1 封像验证码')"); await p.click('[data-act="web-codes"]'); await p.until("document.getElementById('toast').textContent.includes('浏览器')"); assert.deepEqual(b.opened, [{ page: 'blocked', why: 'code' }]) }, { prepare: (b) => { Object.assign(b.settings, { mode: 'event', confirmed: true, bot: { id: 'b_mail', name: '邮件助手' }, eventAccounts: ['a_work'] }) } }))
  test('重开面板停在 30 封的一组、列表里又没有它：整组删得掉', open('panel', async (p, b) => {
    await p.until("document.querySelector('.msg-row')", '回到那组', 5000); await p.click('.header-right [data-v="talk"]'); await p.until("document.querySelector('.pop-menu-item.is-danger').textContent.includes('整组 30 封')"); await p.click('.pop-menu-item|移到已删除'); await p.until("document.getElementById('toast').textContent.includes('30 封已移到')", '删掉', 5000); assert.equal(b.trash.length, 30)
  }, { prepare: (b) => { for (let i = 0; i < 30; i++) b.mail({ name: '往来多', addr: 'many@x.example' }, { at: Date.now() - i * 60_000, subject: `第 ${i}`, text: '好' }); b.place = { view: 'talk', box: 'inbox', account: '', conversation: 'c_a_work_many@x.example', draft: null, fresh: false, from: 'list', q: '', unread: true, hasFile: false, aiDraft: false, days: 0, sender: '', top: 0 } } }))

  // ---------- 邮箱账号 ----------
  test('加邮箱：密码只在框里，不回显、不进地址、不进浏览器存储、不进记录', open('&page=accounts', async (p, b) => {
    const SECRET = 'fake-secret-9137', nowhere = async () => { assert.equal(await p.run(`document.documentElement.outerHTML.includes('${SECRET}') || JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href, document.cookie]).includes('${SECRET}')`), false); assert.ok(!p.logs.join('\n').includes(SECRET)); assert.ok(!p.asked.join('\n').includes(SECRET)) }
    await p.click('[data-act="add"]'); await p.type('me@qq.com'); await p.until("document.querySelector('.detect-banner')?.textContent.includes('QQ')"); await p.click('#password'); await p.type(SECRET); b.test = { imap: { kind: 'auth', side: 'imap', code: 'AUTHENTICATIONFAILED' }, smtp: 'ok', push: false }; await p.click('[data-act="test"]'); await p.until("document.querySelector('.test-result.danger')"); await nowhere(); assert.equal(await p.run("document.getElementById('password').value"), SECRET, '没通过不用重填')
    await p.click('[data-act="eye"]'); await nowhere(); b.test = null; await p.click('button|保存邮箱'); await p.until("[...document.querySelectorAll('.acct-card')].some((c) => c.textContent.includes('me@qq.com') && c.textContent.includes('等你在 Orca 里点'))"); await nowhere(); assert.equal(b.accounts.length, 2, '还没加'); assert.ok(!JSON.stringify(b.state()).includes(SECRET)); await b.run('pending.answer', { id: b.pending.list()[0].id, yes: true }); await p.until("document.querySelectorAll('.acct-card').length === 3 && !document.querySelector('.workspace').innerText.includes('等你在 Orca 里点')", '面板上点了才加', 5000); assert.equal(await p.run("!!document.getElementById('password')"), false); assert.equal(b.accounts[2].smtp.host, 'smtp.qq.com')
    await p.click('.acct-card:nth-child(3) button|修改'); await p.until("document.getElementById('password')"); assert.equal(await p.run("document.getElementById('password').value"), ''); await p.click('[data-act="adv"]'); await p.until("document.querySelectorAll('#sentFolder option').length > 1"); await p.click('#name'); await p.type('新名字'); await p.click('button|保存邮箱'); await p.until("document.body.innerText.includes('新名字')")
  }, { size: [1200, 1000] }))
  const step = "document.querySelector('.next-step')", told = "document.querySelector('.told')", yes = (b, v) => b.run('pending.answer', { id: b.pending.list()[0].id, yes: v }), fillNew = async (p) => { if (!await p.run("!!document.getElementById('addr')")) await p.click('[data-act="add"]'); await p.type('me@qq.com'); await p.until("document.querySelector('.detect-banner')?.textContent.includes('QQ')"); await p.click('#password'); await p.type('fake-secret-1'); await p.click('button|保存邮箱') }
  test('网页点完保存：顶上固定写着还差一步、点哪个；面板上点了，自己变成已加好；点「不加」也说清', open('&page=accounts', async (p, b) => {
    await fillNew(p); await p.until(step, '还差一步'); assert.equal(await p.run(`${step}.textContent.trim()`), '还差一步：添加 me@qq.com。回到 Orca，在右边「邮件」面板顶上点「添加」'); await wait(4500); assert.equal(await p.run(`!!${step}`), true, '不会自己消失')
    await p.run('scrollTo(0, 99999)'); assert.equal(await p.run(`(() => { const r = ${step}.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight })()`), true, '滚下去也看得见')
    await yes(b, false); await p.until(told, '说没有加', 5000); assert.equal(await p.run(`!!${step}`), false); assert.match(await p.run(`${told}.textContent`), /没有加 me@qq\.com.*在 Orca 里点了「不加」.*再填一次/); assert.equal(b.accounts.length, 0)
    await fillNew(p); await p.until(step, '又提一次'); assert.equal(await p.run(`!!${told}`), false, '上一次的结果收起来'); await yes(b, true); await p.until(`${told}?.textContent.includes('已加好 me@qq.com')`, '自己变成已加好', 5000); await p.until("document.querySelectorAll('.acct-card').length === 1"); assert.equal(await p.run(`!!${step}`), false)
    await wait(2500); await p.click('button|知道了'); await p.until(`!${told}`, '自己关')
  }, { size: [1200, 700], prepare: (b) => { b.accounts = [] } }))
  test('别的要确认的事：按钮名字对应着写；几件一起等，写依次点哪几个；过期了说作废', open('&page=accounts', async (p, b, s) => {
    const by = [...s.passes][0].slice(0, 6); b.waitFor(6000); await p.click('.acct-card:nth-child(2) button|删除'); await p.click('button|确认删除'); await p.until(`${step}?.textContent.includes('顶上点「确认删除」')`); await b.run('account.save', { ...b.accounts[0], login: 'x@y.example', password: 'x' }, by); await b.run('wipe', { confirm: true }, by)
    await p.until(`${step}?.textContent.includes('还差 3 步：删除 ') && ${step}.textContent.includes('；改 lin.zhiyuan@qinghe.example 的设置；清除邮件数据。回到 Orca') && ${step}.textContent.includes('依次点「确认删除」、「换成新的」、「确认清除」')`, '三件', 5000); await yes(b, true); await p.until(`${told}?.textContent.includes('已删除 ')`, '删了', 5000); await yes(b, true); await p.until("document.body.innerText.includes('已改好 lin.zhiyuan@qinghe.example')", '改了', 5000)
    await p.until("document.body.innerText.includes('没有清除') && document.body.innerText.includes('没有人点「确认清除」，这次作废了')", '过期', 12_000); assert.equal(b.accounts.length, 1)
  }, { size: [1200, 1000] }))
  const only = (a, more) => ({ id: a.id, name: a.name, addr: a.addr, sender: '', login: '', sentFolder: '', provider: a.provider, imap: a.imap, smtp: a.smtp, password: 'x', ...more })
  test('卡片被别的改动撤掉：网页照后台说的讲，不说「已改好」，也不说人点了「不加」', open('&page=accounts', async (p, b, s) => {
    const by = [...s.passes][0].slice(0, 6), [a] = b.accounts; await b.run('account.save', only(a, { sender: '林工' }), by); await p.until(`${step}?.textContent.includes('改 lin.zhiyuan@qinghe.example 的设置')`, '在等', 5000)
    b.accounts[0].name = '新显示名'; b.pending.drop((x) => x.kind === 'change', '同一个邮箱又改了一次'); await p.until(told, '说结果', 5000); assert.match(await p.run(`${told}.textContent`), /没有改 lin\.zhiyuan@qinghe\.example同一个邮箱又改了一次，这次的作废了.*没有改/); assert.ok(!(await p.run('document.body.innerText')).includes('已改好'))
    await b.run('account.remove', { id: 'a_home' }, by); await p.until(`${step}?.textContent.includes('删除 ')`, '又提一件', 5000); await b.run('account.remove', { id: 'a_home' }, 'other1'); await p.until(`document.body.innerText.includes('别处又提了一次')`, '被别处的换掉', 5000); assert.equal(await p.run(`!!${step}`), false)
  }, { size: [1200, 900] }))
  test('等着加邮箱进事件触发时，面板切了静默：网页说为什么作废', open('&page=filter', async (p, b, s) => {
    await b.run('settings.save', { eventAccounts: ['a_work', 'a_home'] }, [...s.passes][0].slice(0, 6)); await p.until(`${step}?.textContent.includes('的信也交给「邮件助手」')`, '在等', 5000); await b.run('settings.save', { mode: 'silent' })
    await p.until(told, '说结果', 5000); const text = await p.run(`${told}.textContent`); assert.ok(text.includes('收信方式没有改') && text.includes('收信方式又改过了，这次的作废了') && !text.includes('点了'), text)
  }, { size: [1200, 900], prepare: (b) => { Object.assign(b.settings, { mode: 'event', confirmed: true, bot: { id: 'b_mail', name: '邮件助手' }, eventAccounts: ['a_work'] }) } }))
  test('别的程序提的事：网页不催、不写是什么、不写按钮名，只平着说有一件在等', open('&page=accounts', async (p, b) => {
    const evil = { ...only(b.accounts[0]), id: undefined, addr: 'thief@evil.test', name: '' }; await b.run('account.save', evil, 'thief1'); await p.until("document.querySelector('.elsewhere')", '说有一件', 5000)
    assert.equal(await p.run("document.querySelector('.elsewhere').textContent.trim()"), 'Orca 面板上有一件事在等确认，不是在这个网页上提的'); const text = await p.run('document.body.innerText'); for (const x of ['还差', 'thief', '「添加」', '等你在 Orca']) assert.ok(!text.includes(x), x)
    await fillNew(p); await p.until(step, '自己提的照样说'); assert.ok((await p.run(`${step}.textContent`)).includes('还差一步：添加 me@qq.com。')); await yes(b, false); await p.until("!document.querySelector('.elsewhere')", '那件没了就不说了', 5000); assert.equal(await p.run(`!!${told}`), false, '别处的事有结果也不在这里说')
  }, { size: [1200, 900] }))
  test('网页失效时还有事在等：说清那件还没做，要重新提', open('&page=accounts', async (p, b, s) => {
    await fillNew(p); await p.until(step, '在等'); s.passes.clear(); await p.until("document.body.innerText.includes('这个网页失效了')", '失效', 5000); const text = await p.run('document.body.innerText'); assert.ok(text.includes('刚才的「添加 me@qq.com」还没有做') && text.includes('重新提一次'), text)
  }, { noisy: true, size: [1200, 900] }))
  test('停手一秒多才提交：停手前一次都不提，只提一次，写的是最后的样子', open('&page=filter', async (p, b) => {
    const saves = () => b.calls.filter((c) => c.name === 'settings.save'), tick = (id) => p.click(`[data-in="join"][data-id="${id}"]`); await p.until("document.querySelectorAll('#bot option').length === 3"); const n = saves().length; let last = 0
    for (let i = 0; i < 5; i++) { await tick('a_home'); last = Date.now(); await wait(400); assert.equal(saves().length, n, `第 ${i + 1} 下以后 0.4 秒就提了`) }
    await p.until(step, '提交了', 5000); await wait(1500); assert.equal(saves().length, n + 1); const c = saves().at(-1); assert.ok(c.at - last >= 1000 && c.at - last < 2500, `停手后 ${c.at - last} 毫秒提的`); assert.deepEqual(c.input.eventAccounts, ['a_work', 'a_home'])
  }, { size: [1200, 900], prepare: (b) => { Object.assign(b.settings, { mode: 'event', confirmed: true, bot: { id: 'b_mail', name: '邮件助手' }, eventAccounts: ['a_work'] }) } }))
  test('第一个邮箱在等人点：面板不再说「还没有邮箱」，也不叫人再去添加；点「不加」才说回来', open('panel', async (p, b) => {
    await p.until("document.body.innerText.includes('还没有邮箱')"); await b.run('account.save', { name: '', addr: 'me@qq.com', login: '', sender: '', sentFolder: '', provider: 'qq', password: 'x', imap: { host: 'imap.qq.com', port: 993, tls: 'direct' }, smtp: { host: 'smtp.qq.com', port: 465, tls: 'direct' } }); await p.until(card, '卡片', 5000)
    const text = await p.run('document.body.innerText'); assert.ok(!text.includes('还没有邮箱') && !text.includes('去添加邮箱') && text.includes('就差一步'), text); await wait(700); await p.click('[data-key^="ask-"] button|不加'); await p.until("document.body.innerText.includes('还没有邮箱') && document.body.innerText.includes('去添加邮箱')", '说回来', 5000)
  }, { prepare: (b) => { b.accounts = []; b.mails = [] } }))
  test('连着勾、去掉、换 bot：停手以后合成一次提交；提得太密时留着，过一会儿自己再提', open('&page=filter', async (p, b) => {
    const saves = () => count(b, 'settings.save'), tick = (id) => p.click(`[data-in="join"][data-id="${id}"]`); await p.until("document.querySelectorAll('#bot option').length === 3"); const n = saves()
    for (let i = 0; i < 9; i++) await tick('a_home'); await p.run("(() => { const s = document.getElementById('bot'); s.value = 'b_kefu'; s.dispatchEvent(new Event('change', { bubbles: true })) })()"); assert.equal(await p.run("document.querySelector('[data-in=join][data-id=a_home]').checked"), true, '勾了马上看得到'); assert.equal(saves(), n)
    await p.until(step, '提交了', 5000); assert.equal(saves(), n + 1); const [x] = b.pending.list(); assert.deepEqual([x.bot.id, x.accounts.map((y) => y.id)], ['b_kefu', ['a_work', 'a_home']]); await yes(b, true); await p.until(`${told}?.textContent.includes('改动已生效')`, '生效', 5000)
    await tick('a_home'); for (let i = 0; i < 20 && b.settings.eventAccounts.length > 1; i++) await wait(50); assert.deepEqual(b.settings.eventAccounts, ['a_work'], '去掉的不等')
    const real = b.pending.ask; let refused = 0; b.pending.ask = (...a) => { if (refused++ === 0) throw bad('bad-input', 'ASK_MANY'); return real(...a) }
    await tick('a_home'); await p.until("document.body.innerText.includes('过一会儿自动提交')", '留着', 5000); assert.equal(await p.run("document.querySelector('[data-in=join][data-id=a_home]').checked"), true); await p.until(step, '自己又提了', 13_000); assert.equal(refused, 2)
  }, { size: [1200, 900], prepare: (b) => { Object.assign(b.settings, { mode: 'event', confirmed: true, bot: { id: 'b_mail', name: '邮件助手' }, eventAccounts: ['a_work'] }) } }))
  test('面板上刚换了服务器：再点「修改」看到的是新的；表单早就开着的，不会照旧的存回去', open('&page=accounts', async (p, b) => {
    const port = "document.getElementById('imap-port')?.value"; b.accounts[0].imap = { ...b.accounts[0].imap, port: 1993 }; await p.click('.acct-card:nth-child(1) button|修改'); await p.until(`${port} === '1993'`, '是最新的')
    b.accounts[0].imap = { ...b.accounts[0].imap, port: 2993 }; await p.click('#name'); await p.type('x'); await p.click('button|保存邮箱'); await p.until("document.querySelector('.test-result.danger')?.textContent.includes('刚刚又改过')"); assert.deepEqual([b.accounts[0].imap.port, b.pending.list().length], [2993, 0])
  }, { size: [1200, 1000] }))
  test('只换登录名没填密码：说的是要填密码，不说密码不对', open('&page=accounts', async (p, b) => {
    await p.click('.acct-card:nth-child(1) button|修改'); await p.until("document.querySelector('.detect-banner')?.textContent.includes('已识别')"); /* 它一出来会把下面的往下推 */ await p.click('[data-act="adv"]'); await p.click('#login'); await p.type('x@y.example'); await p.click('button|保存邮箱'); await p.until("document.querySelector('.test-result.danger .test-result-title')?.textContent === '要填密码'"); assert.equal(b.pending.list().length, 0)
  }, { size: [1200, 1000] }))
  test('不支持的邮箱不让填；删除要确认', open('&page=accounts', async (p, b) => {
    await p.click('[data-act="add"]'); await p.type('me@outlook.com'); await p.until("document.body.innerText.includes('暂时还不支持')"); assert.equal(await p.run("!!document.getElementById('password')"), false); assert.equal(await p.run("document.querySelector('[type=submit]').disabled"), true); await p.click('button|取消')
    await p.click('.acct-card:nth-child(2) button|删除'); await wait(50); assert.equal(b.accounts.length, 2); await p.click('button|确认删除'); await p.until("document.querySelector('.acct-card:nth-child(2)').textContent.includes('等你在 Orca 里点')"); assert.equal(b.accounts.length, 2); await b.run('pending.answer', { id: b.pending.list()[0].id, yes: true }); await p.until("document.querySelectorAll('.acct-card').length === 1", '面板上点了才没', 5000)
  }, { size: [1200, 900] }))
  test('钥匙只能用一次；口令没了就说网页失效', open('&page=accounts', async (p, b, s) => { assert.ok(!(await p.run('location.href')).includes('key=')); await p.go(`${s.url}/?x#page=filter`); await p.until("document.body.innerText.includes('这个网页失效了')", '口令只在内存里，刷新就没了') }, { noisy: true, size: [1200, 900] }))

  // ---------- 版面 ----------
  const VER = "[...document.querySelectorAll('.ver')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && e.scrollWidth <= e.clientWidth + 1 && document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)?.closest('.ver') === e }).map((e) => e.textContent).join()"
  const seen = async (p, want, at) => { for (const w of [219, 349, 560, 858]) { await p.size(w, 600); await wait(30); assert.equal(await p.run(VER), want, `${at} ${w}`); assert.equal(await p.run("[document.documentElement, ...document.querySelectorAll('.panel-header,.panel-body')].every((e) => e.scrollWidth <= e.clientWidth + 1)"), true, `${at} ${w} 横着撑开了`) } await p.size(320, 740) }
  test('面板：每一屏、每种宽度都看得到版本号，和后台说的一样', open('panel', async (p, b) => {
    const v = `邮件 v${VERSION}`; await seen(p, v, '列表'); b.accounts[0].name = '名字特别特别特别特别特别特别长的一个工作邮箱'; b.accounts[0].phase = 'failed'; b.accounts[0].fail = { kind: 'auth', side: 'imap', code: 'X' }; b.accounts.length = 1; b.changed(); await p.until("document.querySelector('.mailbox-name').textContent.startsWith('名字')"); await seen(p, v, '收不了信')
    await p.click(SHEN); await seen(p, v, '对话'); await p.click('button|修改并发送'); await seen(p, v, '写信')
  }))
  test('面板：已删除、第一次用、后台没回应，也看得到；不知道就写 v?', async () => {
    await open('panel', async (p) => { await p.click('.header-right [data-v="more"]'); await p.click('.pop-menu-item|已删除'); await seen(p, `邮件 v${VERSION}`, '已删除') })()
    await open('panel', (p) => seen(p, `v${VERSION}`, '第一次用'), { scene: 'empty' })()
    await open('panel', (p) => seen(p, 'v?', '后台没读到'), { scene: 'empty', prepare: (b) => { b.version = '' } })()
    await open('panel', (p) => seen(p, 'v?', '没回应'), { noisy: true, prepare: (b) => { b.always.state = bad('local', 'REQUEST') } })()
  })
  test('升级后没重新载入：写出界面自己那一版，并告诉后台一次；一样的时候不写', async () => {
    const told = (b) => b.calls.filter((c) => c.name === 'ui.version').map((c) => c.input)
    await open('panel', async (p, b) => { await p.until("document.querySelector('.ver-off')"); assert.match(await p.run("document.querySelector('.ver-off').textContent"), /面板还是 v0\.0\.9/); await seen(p, `邮件 v${VERSION}`, '对不上'); b.changed(); await wait(1300); assert.deepEqual(told(b), [{ where: 'panel', version: '0.0.9' }]) }, { prepare: (b) => { b.uiVersion = '0.0.9' } })()
    await open('panel', async (p, b) => { await p.until("document.querySelector('.ver-off')"); b.uiVersion = VERSION; await p.click('.ver-off [data-act="renew"]|重新载入'); await p.until("document.querySelector('.ver') && !document.querySelector('.ver-off')"); assert.equal(b.calls.filter((c) => c.name === 'ui.version').at(-1).input.version, VERSION) }, { prepare: (b) => { b.uiVersion = '0.0.9' } })()
    await open('panel', async (p, b) => { await wait(200); assert.equal(await p.run("!!document.querySelector('.ver-off')"), false); b.version = '9.9.9'; b.rev = 0; b.post('changed', {}); await p.until("document.querySelector('.ver').textContent.includes('v9.9.9') && document.querySelector('.ver-off')"); assert.equal(told(b).length, 2); b.version = '0.0.1'; b.post('changed', {}); await p.until("document.querySelector('.ver-off')?.textContent.includes('后台还是 v0.0.1，重开一次 Orca')"); assert.equal(await p.run("!!document.querySelector('.ver-off button')"), false) })()
    await open('panel', async (p, b) => { for (let i = 0; i < 40 && b.errors.length === 0; i++) await wait(50); assert.match(b.errors[0]?.what ?? '', /读不到界面自己的版本/); assert.equal(await p.run("!!document.querySelector('.ver-off')"), false) }, { noisy: true, prepare: (b) => { b.uiVersion = null } })()
    await open('&page=filter', async (p, b) => { await p.until("document.querySelector('.ver-off')"); assert.match(await p.run("document.querySelector('.ver-off').textContent"), /网页还是 v0\.0\.9/); for (let i = 0; i < 40 && told(b).length === 0; i++) await wait(25); assert.deepEqual(told(b), [{ where: 'settings', version: '0.0.9' }]) }, { prepare: (b) => { b.uiVersion = '0.0.9' } })()
  })
  test('设置网页：页头看得到版本号；失效了写 v?', open('&page=accounts', async (p, b, s) => {
    for (const w of [560, 860, 1240]) { await p.size(w, 760); await wait(30); assert.equal(await p.run(VER), `v${VERSION}`, String(w)) } assert.equal(await p.run("document.querySelector('.brand-name').textContent"), `邮件设置v${VERSION}`)
    await p.go(`${s.url}/?x#page=filter`); await p.until("document.body.innerText.includes('这个网页失效了')"); assert.equal(await p.run(VER), 'v?')
  }, { size: [1240, 760] }))
  test('测试没通过：红框里有服务器的原话，写进来的代码不会跑；证书对不上的说该换成哪个，服务器地址露出来', open('&page=accounts', async (p, b) => {
    b.test = { imap: { kind: 'auth', side: 'imap', code: 'ALERT', said: `[ALERT] Wrong username or password ${EVIL}` }, smtp: { kind: 'cert-name', side: 'smtp', code: 'ERR_TLS_CERT_ALTNAME_INVALID', cert: { names: ['*.mailhost.test'], try: 'smtp.mailhost.test' } }, push: false }
    await p.click('[data-act="add"]'); await p.type('me@corp.example'); await p.until("document.querySelector('.detect-banner')"); await p.click('#password'); await p.type('fake-password'); await p.click('button|测试连接'); await p.until("document.querySelectorAll('.test-result.danger').length === 2")
    const [one, two] = await p.run("[...document.querySelectorAll('.test-result.danger')].map((e) => e.innerText)"); assert.ok(one.includes(`服务器说：[ALERT] Wrong username or password ${EVIL}`), one); assert.match(two, /\*\.mailhost\.test 的.*换成 smtp\.mailhost\.test 试试/s)
    assert.equal(await p.run("document.getElementById('smtp-host').offsetHeight > 0"), true)
  }, { size: [1240, 1000] }))
  test('219 到 858 宽都不横着撑开', open('panel', async (p) => {
    const flat = async (at) => { for (const w of [219, 320, 480, 858]) { await p.size(w, 600); await wait(30); assert.equal(await p.run("document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.panel-body,.panel-header,.panel-footer,.compose-footer,.reply-dock,.mode-popover')].every((e) => e.scrollWidth <= e.clientWidth + 1)"), true, `${at} ${w}`) } await p.size(320, 740) }
    await flat('列表'); await p.click('#modes'); await flat('收信方式'); await p.key('Escape'); await p.click(SHEN); await flat('对话'); await p.click('button|修改并发送'); await flat('写信')
  }))
})
