// 功能验证。用法：node run-func.mjs bun|electron
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { startServer, USER, PASS } from './server.mjs'
import { startWorker } from './host.mjs'
const T0 = Date.now(), kind = process.argv[2] ?? 'bun', W = new URL(`../.work/func-${kind}`, import.meta.url).pathname, here = new URL('.', import.meta.url).pathname
rmSync(W, { recursive: true, force: true }); mkdirSync(`${W}/home`, { recursive: true })
const out = [], say = (name, x) => { out.push({ name, ...x }); console.log(`\n■ [${((Date.now() - T0) / 1000).toFixed(1)}s] ${name}\n  ${JSON.stringify(x)}`) }, pause = (ms) => new Promise((r) => setTimeout(r, ms))
const s = await startServer(`${W}/srv`), w = startWorker(kind, { root: path.join(here, 'plugin'), home: `${W}/home`, say: (m) => console.log('  日志', m) })
try {
  await w.isReady; const p = s.ports, base = { host: 'localhost', user: USER, pass: PASS, ca: s.certs.ca }, imaps = { ...base, port: p.imaps, secure: true }
  say('运行环境', await w.panel('info'))
  say('不用库，直接开 TCP', await w.panel('raw', { host: 'localhost', port: p.imap })); say('不用库，直接开 TLS', await w.panel('raw', { host: 'localhost', port: p.imaps, tlsOn: true, ca: s.certs.ca }))
  say('IMAP 直接加密（993 那种）：登录、列文件夹', await w.panel('login', imaps))
  say('IMAP STARTTLS（143 那种）', await w.panel('login', { ...base, port: p.imap, secure: false, starttls: true }))
  say('服务器没有 STARTTLS，但我们要求必须加密', await w.panel('login', { ...base, port: p.noTls, secure: false, starttls: true }))
  say('同上，没写「必须」：库会不会悄悄用明文登录', await w.panel('login', { ...base, port: p.noTls, secure: false }))
  for (const [k, name] of [['self', '自签证书'], ['expired', '证书过期'], ['wrong', '证书名字不对']]) say(`IMAP ${name}`, await w.panel('login', { ...imaps, port: p[k] }))
  say('IMAP 不认识的根证书（没给 ca）', await w.panel('login', { ...imaps, ca: undefined })); say('SMTP 不认识的根证书', await w.panel('verify', { ...base, ca: undefined, port: p.smtps, secure: true }))
  say('IMAP 密码不对', await w.panel('login', { ...imaps, pass: 'nope-nope' })); say('SMTP 密码不对', await w.panel('verify', { ...base, pass: 'nope-nope', port: p.smtps, secure: true }))
  say('IMAP 连不上：端口没开', await w.panel('login', { ...imaps, port: 1 })); say('SMTP 连不上：端口没开', await w.panel('verify', { ...base, port: 1, secure: true }))
  say('IMAP 域名不存在', await w.panel('login', { ...imaps, host: 'imap.no-such-host.invalid' }))
  say('IMAP 超时：连上了不说话', await w.panel('login', { ...imaps, port: p.silent, secure: false, timeout: 1500 })); say('IMAP 超时：地址没有回应', await w.panel('login', { ...imaps, host: '192.0.2.1', timeout: 1500 })); say('SMTP 超时：连上了不说话', await w.panel('verify', { ...base, port: p.silent, secure: false, timeout: 1500 }))
  // 中文信：GB2312 正文、信头里直接放 GBK 字节（老系统常见）、网页信加附件
  const gbk = (s) => Buffer.from(new Uint8Array(s.split('').flatMap((c) => gb[c] ?? [c.charCodeAt(0)]))), gb = { 你: [0xc4, 0xe3], 好: [0xba, 0xc3], 报: [0xb1, 0xa8], 价: [0xbc, 0xdb] }
  await s.deliver(Buffer.concat([Buffer.from('From: =?GB2312?B?1cXI/Q==?= <zhang@out.test>\r\nTo: x@y.test\r\nSubject: gb-body =?GB2312?B?xOO6ww==?=\r\nMessage-ID: <gb1@out.test>\r\nContent-Type: text/plain; charset=GB2312\r\nContent-Transfer-Encoding: base64\r\n\r\n'), Buffer.from(gbk('你好报价').toString('base64')), Buffer.from('\r\n')]))
  await s.deliver(Buffer.concat([Buffer.from('From: zhang@out.test\r\nMessage-ID: <rawgbk@out.test>\r\nSubject: rawgbk '), gbk('你好'), Buffer.from('\r\nContent-Type: text/plain; charset=gbk\r\nContent-Transfer-Encoding: 8bit\r\n\r\n'), gbk('报价你好'), Buffer.from('\r\n')]))
  await s.deliver(['From: li@out.test', 'Subject: html-mail', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary=b', '', '--b', 'Content-Type: multipart/alternative; boundary=c', '', '--c', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: quoted-printable', '', '=E7=BA=AF=E6=96=87=E5=AD=97', '--c', 'Content-Type: text/html; charset=utf-8', '', '<p>html</p>', '--c--', '--b', 'Content-Type: application/pdf; name="=?UTF-8?B?5ZCI5ZCMLnBkZg==?="', 'Content-Disposition: attachment; filename="=?UTF-8?B?5ZCI5ZCMLnBkZg==?="', 'Content-Transfer-Encoding: base64', '', 'JVBERg==', '--b--', ''].join('\r\n'))
  await pause(300)
  for (const q of [{ subject: 'gb-body' }, { id: '<rawgbk@out.test>' }, { subject: 'html-mail' }]) say(`取一封正文 ${JSON.stringify(q)}`, await w.panel('body', { c: imaps, ...q }))
  say('信头里直接放 GBK 字节：库解的和我们自己认的', await w.panel('rawHeader', { c: imaps, id: '<rawgbk@out.test>' }))
  // IDLE
  say('挂上 IDLE', await w.panel('watch', { c: imaps, key: 'a' })); await w.panel('events')
  const lat = []; for (let i = 0; i < 5; i++) { const t = Date.now(); await s.deliver(`From: n@out.test\r\nSubject: idle ${i}\r\nMessage-ID: <idle${i}@out.test>\r\n\r\nx\r\n`); for (let k = 0; k < 100; k++) { const e = (await w.panel('events')).find((x) => x.ev === 'exists'); if (e) { lat.push(e.at - t); break } await pause(20) } }
  say('IDLE 收到新信通知，从开始投递到收到（毫秒）', { lat })
  say('服务器不支持 IDLE', await w.panel('watch', { c: { ...imaps, port: p.noIdle }, key: 'n', more: { maxIdleTime: 2000, disableCompression: true } })); await w.panel('events'); { const t = Date.now(); await s.deliver('From: n@out.test\r\nSubject: poll\r\n\r\nx\r\n'); let e; for (let k = 0; k < 150 && !e; k++) { e = (await w.panel('events')).find((x) => x.ev === 'exists' && x.key === 'n'); await pause(50) } say('不支持 IDLE 时，库自己改成定时问（这里设 2 秒）', { got: !!e, ms: e && e.at - t }) } await w.panel('unwatch', { key: 'n' })
  await w.panel('watch', { c: { ...imaps, port: p.flaky }, key: 'f' }); await w.panel('events'); const cut = s.dropAll(); await pause(500); say('IDLE 挂着时断网', { cut, events: await w.panel('events') }); const back = await w.panel('watch', { c: { ...imaps, port: p.flaky }, key: 'f' }); say('断了以后重新连', back); await w.panel('unwatch', { key: 'f' }); await w.panel('unwatch', { key: 'a' })
  // 发信
  const f = `${W}/big.bin`, big = randomBytes(3 * 1024 * 1024); writeFileSync(f, big); const sha = createHash('sha256').update(big).digest('hex')
  say('SMTP 直接加密（465 那种），带 3 MB 附件，再存进「已发送」', await w.panel('send', { c: { ...base, port: p.smtps, secure: true }, file: f, appendTo: imaps, m: { to: USER, subject: 'send-465', text: '你好，见附件', id: '<s465@example.test>' } }))
  say('SMTP STARTTLS（587 那种），回复一封', await w.panel('send', { c: { ...base, port: p.submission, secure: false }, appendTo: imaps, m: { to: USER, cc: 'cc@out.test', bcc: 'hidden@out.test', subject: 'send-587', text: '回复', id: '<s587@example.test>', reply: '<idle1@out.test>' } }))
  say('同一封再存一次：先查有没有，有就不存', await w.panel('send', { c: { ...base, port: p.submission, secure: false }, appendTo: imaps, m: { to: USER, subject: 'send-587', text: '回复', id: '<s587@example.test>' } }))
  say('SMTP 服务器那边收到的', { accepted: s.accepted }); await pause(500)
  const a = await w.panel('attachment', { c: imaps, subject: 'send-465', how: 'stream', to: `${W}/got.bin` }); say('流式收附件，和原文件逐字节比', { ...a, same: a.value?.sha === sha })
} catch (e) { console.error('中断', e); process.exitCode = 1 } finally { say('停下', await w.stop()); await s.stop(); writeFileSync(`${W}/结果.json`, JSON.stringify(out, null, 1)) }
process.exit()
