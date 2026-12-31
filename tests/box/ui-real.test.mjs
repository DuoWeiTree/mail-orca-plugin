// 同一个面板和网页，接到真的后台和测试邮件服务器上走一遍，免得只和假后台对得上。网页走的是正式的服务端。
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { openChrome } from '../../dev/ui/chrome.mjs'
import { serve } from '../../dev/ui/serve.mjs'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { lab, letter, PASS, until, USER } from '../lib/kit.mjs'

const skip = process.env.KIND === 'electron' && '和后台的环境没有关系，只在 bun 那一遍里跑'
const t = skip ? null : await lab(), chrome = skip ? null : await openChrome({ scale: 1 })
after(() => chrome?.close())
/** 把真后台装成开发服务器要的样子。 */
const bridge = (w) => {
  let told = 0
  return { run: (name, input) => w.call(name, input), listen: (f) => { const n = setInterval(() => { for (; told < w.posts.length; told++) { const p = w.posts[told]; f(p.event, p.payload) } }, 50); return () => clearInterval(n) } }
}
test('网页里加邮箱，面板里看信、回信、发出，核对被 AI 改过的草稿，删了再移回', { skip, timeout: 120_000 }, async () => {
  const w = await t.worker(), s = await serve({ back: bridge(w) }), p = await chrome.page(), panel = await chrome.page()
  try {
    await t.server.deliver(letter({ from: '张三 <zhangsan@example.com>', subject: '报价 <b>单</b>', text: '你好，报价见附件。' }))
    await p.size(1200, 1000); const opened = () => readFileSync(path.join(w.home, 'opened.txt'), 'utf8').trim().split('\n').at(-1)
    assert.equal((await w.call('web.open', { page: 'accounts' })).opened, true); await p.go(opened()); await p.until("document.getElementById('addr')"); await p.click('#addr'); await p.type(USER); await p.until("document.querySelector('.detect-banner')"); await p.click('#password'); await p.type(PASS); await p.click('[data-act="adv"]')
    const fill = (id, v) => p.run(`(() => { const e = document.getElementById('${id}'); e.value = '${v}'; e.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await fill('imap-host', 'localhost'); await fill('imap-port', t.server.ports.imaps); await fill('smtp-host', 'localhost'); await fill('smtp-port', t.server.ports.smtps)
    await p.click('[data-act="test"]'); await p.until("document.querySelector('.test-result.ok')", '测试通过', 15_000); await p.click('button|保存邮箱'); await p.until("document.querySelector('.acct-card')?.textContent.includes('等你在 Orca 里点')", '说到面板上确认', 15_000); assert.equal((await w.call('state')).accounts.length, 0, '还没加')
    assert.equal(await p.run(`document.documentElement.outerHTML.includes('${PASS}')`), false)

    assert.ok(!(await p.run('location.href')).includes('key='))
    await panel.size(349, 740); await panel.go(`${s.url}/panel`); await panel.until(`document.querySelector('[data-key^="ask-"]')?.textContent.includes('${USER}')`, '面板上的卡片'); await new Promise((ok) => setTimeout(ok, 700)); await panel.click('[data-key^="ask-"] button|添加'); await panel.until("document.querySelector('.mail-row')", '点一下就加好并收信', 15_000); await p.until("!document.querySelector('.workspace').textContent.includes('等你在 Orca 里点')", '网页上也换过来'); await panel.click('.mail-row|张三'); await panel.until("document.querySelector('.msg-body')?.textContent.includes('报价见附件')"); assert.equal(await panel.run("document.querySelectorAll('.msg-row b').length"), 0)
    await until(async () => (await w.call('state')).accounts[0].unread === 0, '标了已读')
    await panel.click('.reply-trigger'); await panel.until("document.getElementById('to')?.value === 'zhangsan@example.com'"); await panel.click('#text'); await panel.type('收到，谢谢。'); await panel.click('[data-act="send"]', 2)
    await panel.until("document.getElementById('toast').textContent.includes('已发给')", '发出', 15_000); assert.equal((await w.call('drafts')).items.length, 0)
    await panel.until("document.querySelectorAll('.msg-row.from-me').length === 1", '自己发的也在对话里', 15_000)
    // 看原样：另一个端口，信里的脚本不跑
    const [first] = (await w.call('conversations', { box: 'inbox' })).items; await t.server.deliver(letter({ from: '李四 <lisi@example.com>', subject: '带样子的', type: 'text/html; charset=utf-8', text: `<p>你好</p><script>top.hacked=1</script><img src="https://x.example/a.gif"><a href="https://bad.example/x">https://good.example</a>` })); await w.call('check', {})
    await panel.click('[data-act="back"]'); await panel.click('.mail-row|李四'); await panel.click('.msg-row [data-v="mail"]'); await panel.click('.pop-menu-item|原样'); await until(() => opened().includes('mail.html'), '打开看原样'); const look = await chrome.page(); await look.size(900, 700); await look.go(opened())
    await look.until("document.getElementById('frame')?.srcdoc.includes('你好')"); assert.match(await look.run("document.getElementById('frame').srcdoc"), /实际去 bad\.example/); assert.equal(await look.run('window.hacked'), undefined); assert.notEqual(new URL(await look.run('location.href')).port, new URL(await p.run('location.href')).port)
    await until(() => w.logs.some((l) => l.ev === 'web.left' && l.page === 'mail'), '看完口令就作废'); assert.deepEqual(look.logs.filter((l) => /^(页面报错|error)/.test(l)), []); await look.close(); await panel.click('[data-act="back"]'); await panel.click('.mail-row|张三'); await panel.until("document.querySelector('.reply-trigger')"); assert.ok(first)
    // AI 备好草稿，你打开看过，AI 又换了内容：先发不出去，勾了「看过」才发，发出去的是新的那份。
    const talk = (await w.call('conversations', { box: 'inbox' })).items.find((c) => c.who.addr === 'zhangsan@example.com'), got = (await w.call('conversation', { id: talk.id })).items.find((m) => m.from.addr === 'zhangsan@example.com')
    const say = async (text) => { const r = await t.skill(w, ['draft', '--by', '小秘书', '--reply', String(got.id)], text); assert.equal(r.code, 0, r.out + r.err) }
    await say('第一稿'); await panel.click('button|修改并发送'); await panel.until("document.getElementById('text')?.value === '第一稿'")
    await say('第二稿'); await panel.until("document.querySelector('.compose-changed-card')", '提示被 AI 改过'); assert.equal(await panel.run("document.querySelector('[data-act=send]').disabled"), true)
    await panel.click('[data-in="reviewed"]'); await panel.until("!document.querySelector('[data-act=send]').disabled"); await panel.click('[data-act="send"]')
    await panel.until("document.querySelectorAll('.msg-row.from-me').length === 2", '第二封也发出了', 15_000); assert.equal(await panel.run("document.body.innerText.includes('第二稿') && !document.body.innerText.includes('第一稿')"), true)
    await panel.click('.header-right [data-v="talk"]'); await panel.click('.pop-menu-item|移到已删除'); await panel.until("document.querySelector('#toast.show .toast-action')", '删好', 15_000); await panel.until("document.querySelectorAll('.mail-row').length === 1")
    await panel.click('.header-right [data-v="more"]'); await panel.click('.pop-menu-item|已删除'); await panel.until("document.querySelectorAll('.trash-row').length === 3"); await panel.click('.trash-row button|移回'); await panel.until("document.querySelectorAll('.trash-row').length === 2", '移回', 15_000)
    for (const x of [p, panel]) assert.deepEqual(x.logs.filter((l) => /^(页面报错|error)/.test(l)), [])
    assert.ok(!JSON.stringify([p.logs, panel.logs, p.asked]).includes(PASS))
  } finally { await p.close(); await panel.close(); await s.close() }
})
