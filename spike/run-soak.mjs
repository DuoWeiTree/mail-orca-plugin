// 长时间挂着：3 个 IDLE 连接，每 3 秒来一封，收到就取它的信头。看内存涨不涨、有没有漏。用法：node run-soak.mjs [分钟]
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { startServer, USER, PASS } from './server.mjs'
import { startWorker } from './host.mjs'
const min = Number(process.argv[2] ?? 10), here = new URL('.', import.meta.url).pathname, W = path.join(here, '../.work/soak'), pause = (ms) => new Promise((r) => setTimeout(r, ms)); rmSync(W, { recursive: true, force: true }); mkdirSync(W, { recursive: true })
const s = await startServer(`${W}/srv`), c = { host: 'localhost', user: USER, pass: PASS, ca: s.certs.ca, port: s.ports.imaps, secure: true }, out = []
try {
  const ws = await Promise.all(['bun', 'electron'].map(async (kind) => { const home = `${W}/${kind}`; mkdirSync(home); const w = startWorker(kind, { root: path.join(here, 'plugin'), home }); await w.isReady; for (let i = 0; i < 3; i++) { const r = await w.panel('watch', { c, key: String(i), more: { maxIdleTime: 60_000 } }); if (!r.ok) throw new Error(JSON.stringify(r)) } await w.panel('events'); return { kind, w, uid: 0, got: 0, told: 0, bad: [] } }))
  const t0 = Date.now(); let sent = 0, next = 0
  while (Date.now() - t0 < min * 60000) { await s.deliver(`From: a${sent}@out.test\r\nSubject: s${sent}\r\n\r\n${'x'.repeat(2000)}\r\n`); sent++; await pause(1000); for (const x of ws) { const ev = await x.w.panel('events'); x.told += ev.filter((e) => e.ev === 'exists').length; x.bad.push(...ev.filter((e) => e.ev !== 'exists')); const r = await x.w.panel('since', { c, uid: x.uid }); if (!r.ok) x.bad.push(r.error); else { x.got += r.value.fresh.length; x.uid = Math.max(x.uid, ...r.value.fresh) } } if (Date.now() - t0 >= next * 60000) { for (const x of ws) { const m = x.w.mem(); out.push({ 分: next, kind: x.kind, ...m }) } next++ } await pause(2000) }
  await pause(2000); console.table(out); for (const x of ws) { console.log(x.kind, { 投了: sent, 取到: x.got, '三个连接一共收到通知': x.told, 意外: x.bad }); await x.w.stop() }
} catch (e) { console.error(e) } finally { await s.stop(); rmSync(W, { recursive: true, force: true }) }
process.exit()
