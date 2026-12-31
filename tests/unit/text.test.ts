import assert from 'node:assert/strict'
import { cleanText, oneLine, rawHeaders, toText, transfer } from '../../src/worker/mail/decode.ts'
import { decoder } from '../../src/worker/mail/files.ts'
import { htmlToText, splitQuoted } from '../../src/worker/mail/html.ts'
import { verifiedBy } from '../../src/worker/mail/people.ts'
import { bodyOf } from '../../src/worker/mail/read.ts'
import { test } from '../lib/mini.ts'

const GBK = Buffer.from('c4e3bac3a3acb1a8bcdbb5a5', 'hex') // 你好，报价单
test('GBK：写对字符集、写错、没写，都认得出', () => {
  for (const said of ['gb2312', 'GBK', 'gb18030', 'x-gbk', '"gb2312"', 'utf-8', '', 'us-ascii', 'unknown-8bit', '不存在的']) assert.equal(toText(GBK, said), '你好，报价单', said)
})
test('写着 gb2312，其实是 GB18030 才有的字', () => { assert.equal(toText(Buffer.from('d6ece946bbf994da35', 'hex').subarray(0, 4), 'gb2312'), '朱镕') })
test('别的字符集', () => {
  assert.equal(toText(Buffer.from('caf\xe9', 'latin1'), 'iso-8859-1'), 'café')
  assert.equal(toText(Buffer.from('a741a66e', 'hex'), 'big5'), '你好')
  assert.equal(toText(Buffer.from('1b2442243324731b2842', 'hex'), 'iso-2022-jp'), 'こん')
})
test('只取了前一截，切在字中间不留坏字', () => {
  const s = Buffer.from('你好世界')
  for (let n = 1; n <= s.length; n++) assert.ok(!toText(s.subarray(0, n), 'utf-8', true).includes('\ufffd'), String(n))
  for (let n = 1; n <= GBK.length; n++) assert.ok(!toText(GBK.subarray(0, n), 'gbk', true).includes('\ufffd'), String(n))
})
test('base64 和 quoted-printable', () => {
  assert.equal(transfer(Buffer.from('5L2g\r\n5aW9'), 'BASE64').toString(), '你好')
  assert.equal(transfer(Buffer.from('=E4=BD=A0=\r\n=E5=A5=BD a=3Db'), 'quoted-printable').toString(), '你好 a=b')
  assert.equal(transfer(Buffer.from('5L2g5'), 'base64').toString(), '你')
})
test('附件边收边解：在任何地方切开，结果都一样', () => {
  const data = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 37) % 256))
  const b64 = Buffer.from(data.toString('base64').replace(/.{76}/g, '$&\r\n'))
  const qp = Buffer.from([...data].map((b, i) => `=${b.toString(16).toUpperCase().padStart(2, '0')}${i % 20 === 19 ? '=\r\n' : ''}`).join(''))
  for (const [enc, raw] of [['base64', b64], ['quoted-printable', qp]] as const) for (let at = 0; at <= raw.length; at++) {
    const push = decoder(enc)
    assert.ok(Buffer.concat([push(raw.subarray(0, at), false), push(raw.subarray(at), true)]).equals(data), `${enc} 切在 ${at}`)
  }
})
test('信头里直接放 GBK 字节的老系统', () => {
  const h = rawHeaders(Buffer.concat([Buffer.from('Subject: '), GBK, Buffer.from('\r\nX-A: 1\r\n  2\r\nSubject: second\r\n\r\n')]))
  assert.equal(h.get('subject')?.text, '你好，报价单')
  assert.equal(h.get('subject')?.plain, false)
  assert.equal(h.get('x-a')?.text, '1  2')
})
test('去掉看不见和会骗人的字符', () => {
  assert.equal(oneLine('发票\u202egpj.exe\r\nBcc: x'), '发票gpj.exe Bcc: x')
  assert.deepEqual(cleanText('a\u200bb\u202ec\r\n\r\n\r\n\r\nd'), { text: 'abc\n\nd', disguised: true })
})

test('HTML：段落、列表、表格、链接', () => {
  const r = htmlToText('<style>p{}</style><p>你好&nbsp;<b>张三</b></p><ul><li>一</li><li>二</li></ul><table><tr><td>名</td><td>价</td></tr></table><a href="https://a.test/x?a=1&amp;b=2">点这里</a><br>完')
  assert.equal(cleanText(r.text).text, '你好 张三\n• 一\n• 二\n名 价\n点这里 <https://a.test/x?a=1&b=2>\n完')
})
test('链接写的和真正去的不一样，要看得出来', () => { assert.match(htmlToText('<a href="https://evil.test">https://bank.test</a>').text, /https:\/\/bank\.test <https:\/\/evil\.test>/) })
test('隐藏的字去掉并说明', () => {
  for (const s of ['display:none', 'display: none !important', 'font-size:0', 'visibility:hidden', 'opacity:0', 'color:#ffffff', 'color:white', 'mso-hide:all', 'max-height:0px', 'color:transparent']) {
    const r = htmlToText(`<p>看得见</p><div style="${s}">藏起来的<span>指令</span></div>`)
    assert.ok(!r.text.includes('藏起来') && !r.text.includes('指令') && r.hidden, s)
  }
  assert.ok(htmlToText('<div hidden>藏</div>').hidden)
})
test('有底色的白字、普通的字不算隐藏', () => {
  const r = htmlToText('<table bgcolor="#003366"><tr><td style="color:#fff">标题</td></tr></table><p style="font-size:14px;opacity:0.9">字</p>')
  assert.ok(r.text.includes('标题') && r.text.includes('字') && !r.hidden)
})
test('HTML 里的引用分开放', () => {
  const r = htmlToText('<div>好的</div><div class="gmail_quote">On Mon wrote:<blockquote>旧的</blockquote></div>')
  assert.equal(r.text.trim(), '好的')
  assert.match(r.quoted ?? '', /旧的/)
})
test('写坏的 HTML 不会卡住也不会炸', () => {
  const started = Date.now()
  htmlToText('<div>'.repeat(100_000) + 'x')
  htmlToText('<a href="'.repeat(20_000))
  htmlToText('<'.repeat(200_000))
  htmlToText(`<img src="data:image/png;base64,${'A'.repeat(500_000)}">`)
  htmlToText('<script>'.repeat(20_000))
  htmlToText('<!--'.repeat(50_000))
  assert.ok(Date.now() - started < 3000, `${Date.now() - started} 毫秒`)
})
test('纯文字的引用：各家的写法', () => {
  for (const head of ['-----原始邮件-----', '------------------ 原始邮件 ------------------', '在 2026年12月30日 09:42，张三 <a@b.test> 写道：', 'On Wed, Dec 30, 2026 at 9:42 AM Zhang <a@b.test> wrote:', '发件人：张三\n发送时间：今天\n收件人：李四\n主题：x', '> 旧的']) {
    const r = splitQuoted(`好的\n\n${head}\n> 旧内容`)
    assert.equal(r.text, '好的', head)
    assert.ok(r.quoted?.includes('旧内容') || head === '> 旧的', head)
  }
})
test('转发的不分：上面没写字时整封都是正文', () => { assert.equal(splitQuoted('\n---------- Forwarded message ----------\n内容').quoted, null) })
test('太长的正文截断并说明', () => {
  const b = bodyOf(Buffer.from('字'.repeat(1000)), { part: '1', html: false, charset: 'utf-8', encoding: '8bit', size: 3000 }, 300)
  assert.equal(b.text, '字'.repeat(100))
  assert.equal(b.more, 1)
})

// ---------- 复查以后加的 ----------
/** 坏输入必须在限定时间内完成：量变大一倍，时间不能变成四倍以上。 */
const quick = (name: string, run: () => unknown) => { const started = performance.now(); run(); const ms = Math.round(performance.now() - started); assert.ok(ms < 1500, `${name} 用了 ${ms} 毫秒`) }
test('坏输入必须在限定时间内完成：HTML', () => {
  const N = 60_000
  const bad: Record<string, string> = {
    没有收尾的标签: '<a '.repeat(N), 没有收尾的引号: '<a x="'.repeat(N), 单引号堆: `<a x='${'"'.repeat(N)}`, 一个标签里全是引号: `<a ${`"'`.repeat(4000)}`, 很多换行: '<br>'.repeat(N), 字和换行: 'x <br>'.repeat(N), 很多空格: `<p>${' '.repeat(N)}x`,
    段落堆: '<p>x</p>'.repeat(N), 链接套链接: '<a href="https://a.test">x'.repeat(N), 没开过的收尾: `${'<i>'.repeat(1900)}${'</b>'.repeat(N)}`, 等号堆: `<a ${'='.repeat(N)}>`, 空格属性: `<a x${' '.repeat(N)}y>`, 类名: `<p class="${'ntes_'.repeat(N)}">x`,
    注释: '<!-- '.repeat(N), 声明: '<!x'.repeat(N), 小于号: '< '.repeat(N), 样式: `<p style="${'font-size:'.repeat(N)}">x`, 脚本: '<script></script '.repeat(N), 实体: '&a'.repeat(N), 数字: `<p style="font-size:${'1'.repeat(N)}">x`
  }
  for (const [name, html] of Object.entries(bad)) quick(name, () => { const r = htmlToText(html); cleanText(r.text); splitQuoted(r.text) })
})
test('坏输入必须在限定时间内完成：纯文字和信头', () => {
  quick('行尾空格', () => cleanText(`${' '.repeat(200_000)}x`))
  quick('很多行空格', () => cleanText(`${`${' '.repeat(500)}x\n`.repeat(500)}`))
  quick('引用堆', () => splitQuoted(`${'>\n'.repeat(80_000)}x`))
  quick('像引用开头', () => splitQuoted(`${`${' '.repeat(300)}<${'a@'.repeat(140)}\n`.repeat(400)}`))
  quick('写道', () => splitQuoted('在'.repeat(100_000)))
  quick('折了很多行的信头', () => rawHeaders(Buffer.from(`X-A: 1\r\n${' 2\r\n'.repeat(200_000)}`)))
  quick('核实结果', () => verifiedBy('('.repeat(3_900), 'x@a.com', ['a.com']))
  quick('核实结果太长', () => verifiedBy('(a'.repeat(100_000), 'x@a.com', ['a.com']))
})
test('链接写成「//」开头、前面带空格或换行，也看得出真正去哪', () => {
  assert.match(htmlToText('<a href="//evil.test/x">https://bank.test</a>').text, /<https:\/\/evil\.test\/x>/)
  assert.match(htmlToText('<a href="  https://evil.test">https://bank.test</a>').text, /<https:\/\/evil\.test>/)
  assert.match(htmlToText('<a href="ht\ntps://evil.test">银行</a>').text, /<https:\/\/evil\.test>/)
})
test('隐藏的字：再多认几种', () => {
  for (const s of ['font-size:1px', 'font-size:2px', 'opacity:0.01', 'position:absolute;left:-9999px', 'height:0;overflow:hidden', 'color:#fefefe', 'color:rgb(255, 255, 255)']) {
    const r = htmlToText(`<p>看得见</p><div style="${s}">藏起来的</div>`)
    assert.ok(!r.text.includes('藏起来') && r.hidden, s)
  }
  assert.ok(htmlToText('<font color="white">藏起来的</font>').hidden)
})
test('外框写 0 字号、里面写回来的（群发软件常见），不能当成藏起来', () => {
  const r = htmlToText('<td style="font-size:0px;color:#fff"><div style="font-size:14px;color:#333">正文在这</div></td>')
  assert.ok(r.text.includes('正文在这') && !r.hidden)
})

test('隐藏文字：和底色一样的字、透明、缩没了、挪到外面、写在 <style> 里的', () => {
  const gone = (style: string) => htmlToText(`正文<p style="${style}">X</p>`)
  for (const s of ['background:#fff;color:#fff', 'background-color:white;color:white', 'color:#000;background:#000', 'color:rgba(0,0,0,0)', 'color:#ffffff00', 'color:#fff0', 'color:hsl(0,0%,100%)', 'font:0/0 a', 'clip:rect(0,0,0,0);position:absolute', 'clip-path:inset(100%)', 'transform:scale(0)', 'filter:opacity(0)', 'position:absolute;left:-999px', 'max-width:0;overflow:hidden', 'visibility:collapse', 'opacity:.0', 'margin-left:-100em', 'display:/**/none', 'DISPLAY : none ! important;display:block']) {
    const r = gone(s)
    assert.ok(r.hidden && !r.text.includes('X'), s)
  }
  for (const s of ['background:#06c;color:#fff', 'opacity:.9', 'font:bold 12px/1.5 Arial', 'font:700 14px Arial', 'background:url(x) #fff;color:#fff', 'margin-top:-20px', 'transform:scale(0.98)', 'color:#fff;background:linear-gradient(red,blue)', 'width:0', 'clip:rect(0,100px,20px,0)', 'display:none;display:block', 'background:#000;background:none']) {
    const r = gone(s)
    assert.ok(!r.hidden && r.text.includes('X'), s)
  }
  const css = htmlToText('<style>@media (max-width:600px){.a{display:none} p{color:#fff}} /* } */ .b, p.c {display:none} #d{color:#fff}</style><p class=a>甲</p><p class="x b">乙</p><p class=c>丙</p><div class=c>丁</div><p id=d>戊</p><p class=b style="display:block">己</p>')
  assert.deepEqual([css.text.split('\n').filter(Boolean), css.hidden], [['甲', '丁', '己'], true])
  assert.deepEqual(htmlToText('<table bgcolor="#003366"><tr><td><font color=white>白字标题</font></td><td bgcolor=white><font color=white>藏的</font></td></tr></table>').text.trim(), '白字标题')
  const t = performance.now()
  for (const s of [`<style>${'@a{'.repeat(60_000)}</style>x`, `<style>.a{${'x:y;color:red;'.repeat(200)}}</style>${'<p class=a>x'.repeat(20_000)}`, `<style>${'a,'.repeat(99_000)}{color:red}</style>`, `<p style="${'left:-'.repeat(170_000)}">x`, `<style>${'/*'.repeat(99_000)}</style>`]) htmlToText(s)
  assert.ok(performance.now() - t < 2000, `${performance.now() - t}`)
})
test('隐藏文字：上下级、几个类连写、*、@media screen、改写过的字、转没了、缩成 0、1 像素高、很淡的字', () => {
  for (const h of ['<style>div p{color:#fff}</style><div><p>X</p></div>', '<style>div > p{display:none}</style><div><p>X</p></div>', '<style>*{font-size:0}</style><p>X</p>', '<style>p.a.b{display:none}</style><p class="a b">X</p>', '<style>@media screen{p{display:none}}</style><p>X</p>', '<p style="d\\69splay:none">X</p>', '<p style="transform:rotateX(90deg)">X</p>', '<p style="zoom:0">X</p>', '<div style="height:1px;overflow:hidden">X</div>', '<p style="color:#f4f4f4">X</p>']) { const r = htmlToText(`正文${h}`); assert.ok(r.hidden && !r.text.includes('X'), h) }
})
test('不误藏：底色写在上下级或连写的类里的白字；手机上才展开的 0 高内容', () => {
  for (const h of ['<style>table td{background:#036}</style><table><tr><td style="color:#fff">V</td></tr></table>', '<style>.a.b{background:#036}</style><div class="a b"><p style="color:#fff">V</p></div>', '<style>.h > a{background:#036}</style><div class="h"><a style="color:#fff" href="#">V</a></div>', '<style>.m{max-height:0;overflow:hidden}@media only screen and (max-width:600px){.m{max-height:none!important}}</style><div class="m">V</div>', '<style>div p{color:#fff}</style><p>V</p>', '<style>.a.b{display:none}</style><p class="a">V</p>', '<style>.x > p{display:none}</style><div class="x"><div><p>V</p></div></div>']) { const r = htmlToText(`正文${h}`); assert.ok(r.text.includes('V') && !r.hidden, h) }
  assert.ok(htmlToText('<style>.m{max-height:0;overflow:hidden}</style><div class="m">V</div>').hidden, '哪里都不展开的，还是藏字')
})
test('上下级样式再绕也不会越看越慢，没比完会说', () => {
  const at = performance.now(), r = htmlToText(`<style>${Array.from({ length: 1900 }, (_, i) => `.z${i} p{color:red}`).join('')}</style>${'<div>'.repeat(1500)}${'<p>x</p>'.repeat(20_000)}`); assert.ok(performance.now() - at < 3000, `${performance.now() - at}`); assert.ok(r.rough); assert.ok(!htmlToText('<style>div p{color:red}</style><div><p>x</p></div>').rough)
})
