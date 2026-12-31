// 第二轮：证书错误的真实原因码、假死连接多久发现、增量取信、草稿。用法：node run-more.mjs bun|electron
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { startServer, USER, PASS } from './server.mjs'
import { startWorker } from './host.mjs'
const T0 = Date.now(), kind = process.argv[2] ?? 'bun', here = new URL('.', import.meta.url).pathname, W = path.join(here, `../.work/more-${kind}`), pause = (ms) => new Promise((r) => setTimeout(r, ms)); rmSync(W, { recursive: true, force: true }); mkdirSync(`${W}/home`, { recursive: true })
const say = (n, x) => console.log(`\n■ [${((Date.now() - T0) / 1000).toFixed(1)}s] ${n}\n  ${JSON.stringify(x)}`), s = await startServer(`${W}/srv`), w = startWorker(kind, { root: path.join(here, 'plugin'), home: `${W}/home` })
try {
  await w.isReady; const p = s.ports, base = { host: 'localhost', user: USER, pass: PASS, ca: s.certs.ca }, c = { ...base, port: p.imaps, secure: true }
  say('SMTP 465 不认识的根证书', await w.panel('verify', { ...base, ca: undefined, port: p.smtps, secure: true })); say('SMTP 587 STARTTLS 后发现证书过期', await w.panel('verify', { ...base, port: p.submissionExpired, secure: false })); say('SMTP 端口没开', await w.panel('verify', { ...base, port: 1, secure: true }))
  for (let i = 0; i < 3; i++) await s.deliver(`From: a@out.test\r\nSubject: n${i}\r\n\r\nx\r\n`)
  const first = await w.panel('since', { c, uid: 0 }); say('第一次取', first); say('没有新信时再取：服务器会把最后一封又给一遍', await w.panel('since', { c, uid: 3 }))
  await w.panel('seen', { c, uid: 2, on: true }); await s.deliver('From: a@out.test\r\nSubject: n3\r\n\r\nx\r\n'); say('来了 1 封，又在别处把第 2 封标成已读', await w.panel('since', { c, uid: 3, modseq: first.value.modseq }))
  const d = await w.panel('draft', { c, id: '<d1@x.test>', text: '第一稿' }); say('存草稿', d); say('改草稿：存新的，删旧的', await w.panel('draft', { c, id: '<d1@x.test>', text: '第二稿', old: d.value.uid }))
  await w.panel('events'); say('挂 IDLE，每 4 秒重发一次，3 秒没回应算断', await w.panel('watch', { c: { ...c, port: p.flaky }, key: 'f', more: { maxIdleTime: 4000, socketTimeout: 3000 } })); await pause(9000); say('正常挂 9 秒，中间重发过两次', { events: await w.panel('events') })
  s.freeze(true); const t = Date.now(); let e; for (let i = 0; i < 300 && !e; i++) { e = (await w.panel('events')).find((x) => x.ev === 'close' || x.ev === 'error'); await pause(50) } say('连接假死（没断，但不通）多久发现', { ms: e ? e.at - t : null, e }); s.freeze(false)
} catch (e) { console.error('中断', e); process.exitCode = 1 } finally { say('停下', await w.stop()); await s.stop(); rmSync(`${W}/srv`, { recursive: true, force: true }) }
process.exit()
