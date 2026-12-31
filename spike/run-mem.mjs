// 量内存。每种情况各起一个干净的后台，互不影响。用法：node run-mem.mjs [结果文件名]
import { randomBytes } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { startServer, USER, PASS } from './server.mjs'
import { startWorker } from './host.mjs'
const here = new URL('.', import.meta.url).pathname, W = path.join(here, '../.work/mem'), pause = (ms) => new Promise((r) => setTimeout(r, ms)); rmSync(W, { recursive: true, force: true }); mkdirSync(W, { recursive: true })
const s = await startServer(`${W}/srv`), c = { host: 'localhost', user: USER, pass: PASS, ca: s.certs.ca, port: s.ports.imaps, secure: true }, rows = []
const must = async (p) => { const r = await p; if (r && r.ok === false) throw new Error(JSON.stringify(r.error)); return r }
/** 量之前先停 4 秒，再量 5 次取中间的。 */
const settle = async (w) => { await pause(4000); const a = []; for (let i = 0; i < 5; i++) { a.push(w.mem()); await pause(300) } const mid = (k) => a.map((x) => x[k]).sort((p, q) => p - q)[2]; return { rss: mid('rss'), own: mid('own') } }
const CASES = {
  '空后台，没载入邮件库': async () => {}, '载入邮件库，没连接': (w) => w.panel('load'),
  '取 1000 封信头 1 次': (w) => must(w.panel('headers', { c, n: 1000 })), '取 1000 封信头 5 次': async (w) => { for (let i = 0; i < 5; i++) await must(w.panel('headers', { c, n: 1000 })) },
  'IDLE 挂 1 个连接': (w) => must(w.panel('watch', { c, key: '1' })), 'IDLE 挂 3 个连接': async (w) => { for (let i = 0; i < 3; i++) await must(w.panel('watch', { c, key: String(i) })) }, 'IDLE 挂 6 个连接': async (w) => { for (let i = 0; i < 6; i++) await must(w.panel('watch', { c, key: String(i) })) }, 'IDLE 挂 6 个连接，不开压缩': async (w) => { for (let i = 0; i < 6; i++) await must(w.panel('watch', { c, key: String(i), more: { disableCompression: true } })) },
  '20 MB 附件：流式写硬盘': (w) => must(w.panel('attachment', { c, subject: 'big20', how: 'stream', to: `${W}/${Math.random()}.bin` })), '20 MB 附件：整封读进内存（对照）': (w) => must(w.panel('attachment', { c, subject: 'big20', how: 'whole' })),
  '20 MB 附件：mailparser 拆（对照）': (w) => must(w.panel('parse', { c, subject: 'big20', kind: 'mailparser', file: path.join(here, '../.work/mailparser.mjs') })), '20 MB 附件：postal-mime 拆（对照）': (w) => must(w.panel('parse', { c, subject: 'big20', kind: 'postal', file: path.join(here, '../.work/postal.mjs') })),
  'SQLite 存 2 万封信头再查': (w) => w.panel('store', { dir: `${W}/db`, n: 20000 })
}
try {
  const t0 = Date.now(), b64 = randomBytes(20 * 1024 * 1024).toString('base64').replace(/(.{76})/g, '$1\r\n')
  await s.deliver(`From: big@out.test\r\nSubject: big20\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nhi\r\n--b\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=big.bin\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64}\r\n--b--\r\n`)
  const one = (i) => s.deliver([`From: =?UTF-8?B?${Buffer.from(`客户${i % 97}`).toString('base64')}?= <c${i % 97}@out.test>`, `To: ${USER}`, `Subject: =?UTF-8?B?${Buffer.from(`第 ${i} 封：关于报价和交期的说明`).toString('base64')}?=`, `Message-ID: <m${i}@out.test>`, ...(i % 3 ? [] : ['List-Unsubscribe: <https://out.test/u>', 'Precedence: bulk']), `Received: from a.test by b.test; ${new Date().toUTCString()}`, 'Content-Type: text/plain; charset=utf-8', '', '正文'.repeat(300), ''].join('\r\n'))
  for (let i = 0; i < 1000; i += 25) await Promise.all(Array.from({ length: 25 }, (_, k) => one(i + k))); console.log(`备好 1000 封和一个 20 MB 附件，${Date.now() - t0}ms`)
  const jobs = Object.entries(CASES).flatMap(([name, run]) => ['bun', 'electron'].map((kind) => async () => { const home = `${W}/h${Math.random()}`; mkdirSync(home); const w = startWorker(kind, { root: path.join(here, 'plugin'), home }); await w.isReady; const t = Date.now(), r = await run(w), took = Date.now() - t, peak = w.mem().peak, m = await settle(w); rows.push({ name, kind, took, peak, ...m, note: name.startsWith('取 1000 封信头 1') ? r.value.count : name.startsWith('SQL') ? JSON.stringify(r) : '' }); await w.stop() }))
  const run = async () => { for (let j; (j = jobs.shift());) await j() }; await Promise.all(Array.from({ length: 6 }, run))
  const order = Object.keys(CASES); rows.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name) || a.kind.localeCompare(b.kind)); console.table(rows); writeFileSync(path.join(here, process.argv[2] ?? '内存结果.json'), JSON.stringify(rows, null, 1))
} catch (e) { console.error(e); process.exitCode = 1 } finally { await s.stop(); rmSync(W, { recursive: true, force: true }) }
process.exit()
