// 量「发一封带 20 MB 附件的信」的内存：只发，和发完再自己存进「已发送」。每种各起一个干净的后台。用法：node run-send-mem.mjs
import { randomBytes } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { startServer, USER, PASS } from './server.mjs'
import { startWorker } from './host.mjs'
const here = new URL('.', import.meta.url).pathname, W = path.join(here, '../.work/send-mem'), pause = (ms) => new Promise((r) => setTimeout(r, ms)); rmSync(W, { recursive: true, force: true }); mkdirSync(W, { recursive: true })
const s = await startServer(`${W}/srv`), base = { host: 'localhost', user: USER, pass: PASS, ca: s.certs.ca }, imaps = { ...base, port: s.ports.imaps, secure: true }, rows = [], f = `${W}/20.bin`
writeFileSync(f, randomBytes(20 * 1024 * 1024))
try {
  await Promise.all(['bun', 'electron'].flatMap((kind) => [['只发', {}], ['发完自己存一份', { appendTo: imaps }]].map(async ([name, more]) => {
    const home = `${W}/h${Math.random()}`; mkdirSync(home); const w = startWorker(kind, { root: path.join(here, 'plugin'), home }); await w.isReady
    const t = Date.now(), r = await w.panel('send', { c: { ...base, port: s.ports.smtps, secure: true }, file: f, ...more, m: { to: USER, subject: 'big', text: 'x', id: `<${Math.random()}@example.test>` } })
    if (!r.ok) throw new Error(JSON.stringify(r)); const took = Date.now() - t; await pause(4000); rows.push({ name, kind, took, 存进去的字节: r.value.sent?.bytes, ...w.mem() }); await w.stop()
  })))
  console.table(rows)
} catch (e) { console.error(e); process.exitCode = 1 } finally { await s.stop(); rmSync(W, { recursive: true, force: true }) }
process.exit()
