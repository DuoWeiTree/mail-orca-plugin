// 量正式插件的内存：每个场景各起一个干净的后台，单位 MB。用法：node dev/memory.mjs [几遍] [场景的名字，正则]
// 平稳是做完 4 秒后的占用，峰值是进程起来以后最高的一次。目标见方案 6.3。
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { ROOT, startWorker } from '../tests/lib/host.mjs'
import { letter, pause, until } from '../tests/lib/kit.mjs'
import { PASS, startServer } from '../tests/lib/server.mjs'

mkdirSync(path.join(ROOT, '.work'), { recursive: true })
const W = mkdtempSync(path.join(ROOT, '.work/memory-'))
const s = await startServer(`${W}/server`)
const big = `${W}/20.bin`
writeFileSync(big, randomBytes(20 * 1024 * 1024))
const rows = []
let n = 0
const start = async (kind, old) => { const home = old?.home ?? `${W}/h${n++}`; if (!old) mkdirSync(home); const w = await startWorker(kind, { home, vault: old?.vault, env: { NODE_EXTRA_CA_CERTS: s.certs.caFile, MAIL_ORCA_TIMES: JSON.stringify({ sentLook: [300, 1500] }) } }); w.home = home; return w }
const add = async (w, addr) => {
  const st = await yes(w, 'account.save', { name: addr, addr, provider: 'other', password: PASS, imap: { host: 'localhost', port: s.ports.imaps, tls: 'direct' }, smtp: { host: 'localhost', port: s.ports.smtps, tls: 'direct' } })
  if (st.fail) throw new Error(JSON.stringify(st.fail))
  const { id } = st.accounts.find((a) => a.addr === addr)
  await until(async () => (await w.call('state')).accounts.find((a) => a.id === id).lastAt, '收完', 60_000)
  return id
}
/** 要人在面板上点的事：提了就点。 */
const yes = async (w, name, input) => { const s = await w.call(name, input); if (s.fail || s.pending.length === 0) return s; return w.call('pending.answer', { id: s.pending[0].id, yes: true }) }
const send = async (w, id, to, copy) => {
  writeFileSync(`${w.home}/pick.txt`, `${big}\n`)
  const d = await w.call('draft.save', { account: id, to: [to], cc: [], bcc: [], subject: '大', text: '你好' })
  await w.call('draft.pick', { id: d.id })
  await until(async () => (await w.call('drafts')).items[0]?.files.length === 1, '选好')
  const { rev } = (await w.call('drafts')).items.find((x) => x.id === d.id)
  const went = await w.call('send', { draft: d.id, rev })
  if (went.fail) throw new Error(JSON.stringify(went.fail))
  const x = await until(async () => { const r = await w.call('drafts'); if (r.items[0]?.send?.fail) throw new Error(JSON.stringify(r.items[0].send)); return r.sent.find((i) => i.copy !== 'pending') }, '发完并处理好已发送', 60_000)
  if (x.copy !== copy) throw new Error(`已发送是 ${x.copy}，应该是 ${copy}`)
}
/** 事件触发：挂着这么多个长连接，每个邮箱来 5 封、交给（假的）bot，再接着挂。 */
const watch = async (w, k, count) => {
  const boxes = Array.from({ length: count }, (_, i) => `ev${count}-${i}-${k}@example.test`)
  const ids = []
  for (const b of boxes) ids.push(await add(w, b))
  const st = await yes(w, 'settings.save', { mode: 'event', bot: { id: 'b1', name: '小秘书' }, eventAccounts: ids, batch: { max: 5, waitMinutes: 1, perSenderHour: 20 } })
  if (st.fail) throw new Error(JSON.stringify(st.fail))
  const held = () => until(async () => (await w.call('state')).accounts.every((a) => a.phase === 'watching'), '都挂上', 60_000)
  await held()
  for (const b of boxes) for (let i = 0; i < 5; i++) await s.deliver(letter({ to: b, from: `p${i}@example.com`, subject: `${i}`, text: '正文。'.repeat(200) }), b)
  await until(async () => { const x = await w.call('state'); return x.accounts.every((a) => a.unread === 5) && x.handoff.waiting === 0 && x.handoff.lastAt }, '都交到', 60_000)
  await held()
}
/** 像浏览器那样打开本机网页：取页面、用钥匙换口令，返回发请求的办法。 */
const web = async (w, to) => {
  const r = await w.call('web.open', to)
  if (r.fail) throw new Error(JSON.stringify(r.fail))
  const u = new URL(readFileSync(`${w.home}/opened.txt`, 'utf8').trim().split('\n').at(-1))
  const base = `${u.origin}${u.pathname.replace(/[^/]*$/, '')}`
  await (await fetch(`${u.origin}${u.pathname}`)).text()
  let pass
  const post = async (at, input) => (await fetch(base + at, { method: 'POST', headers: { 'content-type': 'application/json', origin: u.origin, ...(pass && { 'x-pass': pass }) }, body: JSON.stringify(input) })).json()
  pass = (await post('login', { key: new URLSearchParams(u.hash.slice(1)).get('key') })).pass
  return post
}
const scenes = {
  '事件触发，1 个邮箱长连着': (w, k) => watch(w, k, 1),
  '事件触发，6 个邮箱长连着': (w, k) => watch(w, k, 6),
  '事件触发，6 个邮箱，重开 Orca 以后一直挂着': async (w, k, kind) => {
    await watch(w, `re${k}`, 6)
    await w.stop()
    const again = await start(kind, w)
    await until(async () => (await again.call('state')).accounts.every((a) => a.phase === 'watching'), '都挂上', 60_000)
    await pause(Number(process.env.HOLD ?? 0) * 1000)
    return again
  },
  '事件触发，一个人狂发：攒着 1500 封交不出去': async (w, k) => {
    const me = `flood-${k}@example.test`
    const id = await add(w, me)
    await yes(w, 'settings.save', { mode: 'event', bot: { id: 'b1', name: '小秘书' }, eventAccounts: [id], batch: { max: 5, waitMinutes: 1, perSenderHour: 20 } })
    await until(async () => (await w.call('state')).accounts[0].phase === 'watching', '挂上', 60_000)
    mkdirSync(`${w.home}/orca`, { recursive: true })
    writeFileSync(`${w.home}/orca/fail.json`, JSON.stringify({ 'bot list': { code: 'x', message: 'x' } }))
    for (let i = 0; i < 1500; i += 50) await Promise.all(Array.from({ length: 50 }, (_, j) => s.deliver(letter({ to: me, from: `u${i + j}@evil.test`, subject: `${i + j}`, text: '正文。'.repeat(3000) }), me)))
    await until(async () => (await w.call('state')).handoff.waiting >= 1500, '都收到', 60_000)
  },
  '同上，交了一批以后（陌生人一小时 15 封）': async (w, k, kind) => {
    await scenes['事件触发，一个人狂发：攒着 1500 封交不出去'](w, `go-${k}`, kind)
    writeFileSync(`${w.home}/orca/fail.json`, '{}')
    await until(async () => (await w.call('state')).handoff.waiting < 1500, '交了一批', 60_000)
  },
  '开着设置网页': async (w) => {
    await add(w, 'empty@example.test')
    await web(w, { page: 'accounts' })
    for (let i = 0; i < 5; i++) { await w.call('state'); await pause(1000) }
  },
  '看邮件原样，很大的一封': async (w) => {
    await add(w, 'page@example.test')
    const [c] = (await w.call('conversations', { box: 'inbox' })).items
    const [m] = (await w.call('conversation', { id: c.id })).items
    const page = await web(w, { page: 'mailbox', mail: m.id })
    const got = await page('api/mail.html', { id: m.id })
    if (!got.html || got.html.length < 100_000) throw new Error(JSON.stringify(got).slice(0, 300))
  },
  '没加邮箱，闲着': async () => {},
  '有一个邮箱，刚打开 Orca，闲着': async (w, k, kind) => {
    await add(w, 'empty@example.test')
    await w.stop()
    const again = await start(kind, w)
    await until(async () => (await again.call('state')).accounts[0]?.lastAt, '收完')
    return again
  },
  '刚加完一个邮箱': async (w) => { await add(w, 'empty@example.test') },
  '连收 200 次，每次一封新的': async (w, k) => {
    const me = `loop-${k}@example.test`
    const id = await add(w, me)
    for (let i = 0; i < 200; i++) {
      await s.deliver(letter({ to: me, from: `p${i % 20}@example.com`, subject: `${i}`, text: '正文。'.repeat(200) }), me)
      const before = (await w.call('state')).accounts[0].lastAt
      await w.call('check', { account: id })
      await until(async () => { const a = (await w.call('state')).accounts[0]; return a.lastAt > before && a.phase === 'idle' }, '收完')
      if (i === 99) console.log(`${k} 收到第 100 次时 ${w.mem().rss} MB`)
    }
    if ((await w.call('state')).accounts[0].unread !== 200) throw new Error('没收全')
  },
  '第一次收 1000 封': async (w) => { await add(w, 'many@example.test'); if ((await w.call('state')).accounts[0].unread !== 1000) throw new Error('没收全') },
  '6 个邮箱同时连着': async (w) => { for (let i = 0; i < 6; i++) await add(w, `six${i}@example.test`); await w.call('check', {}) },
  '下载 20 MB 附件': async (w) => {
    await add(w, 'file@example.test')
    const [c] = (await w.call('conversations', { box: 'inbox' })).items
    const [m] = (await w.call('conversation', { id: c.id })).items
    const { id } = await w.call('file.save', { mail: m.id, part: m.files[0].part })
    const t = await until(async () => (await w.call('transfers')).items.find((x) => x.id === id && x.status !== 'running'), '下完', 60_000)
    if (t.status !== 'done' || t.size !== 20 * 1024 * 1024) throw new Error(JSON.stringify(t))
  },
  '发 20 MB 附件，服务器自己存已发送': async (w, k) => { await send(w, await add(w, `send-${k}@example.test`), 'keep@example.com', 'server') },
  '发 20 MB 附件，再自己补存已发送': async (w, k) => { await send(w, await add(w, `copy-${k}@example.test`), 'ok@example.com', 'saved') }
}
try {
  for (let i = 0; i < 1000; i += 50) await Promise.all(Array.from({ length: 50 }, (_, j) => s.deliver(letter({ to: 'many@example.test', from: `人${(i + j) % 200} <p${(i + j) % 200}@example.com>`, subject: `第 ${i + j} 封`, text: '正文。'.repeat(200) }), 'many@example.test')))
  await s.admin((x) => x.append('INBOX', letter({ to: 'file@example.test', files: [{ name: '大.bin', data: randomBytes(20 * 1024 * 1024) }] })), 'file@example.test')
  await s.deliver(letter({ to: 'page@example.test', type: 'text/html; charset=utf-8', text: `<p>${'你好，这是一段正文。'.repeat(180_000)}</p>` }), 'page@example.test')
  for (let round = 0; round < Number(process.argv[2] ?? 1); round++) await Promise.all((process.env.ONLY ? [process.env.ONLY] : ['bun', 'electron']).map(async (kind) => {
    for (const [name, job] of Object.entries(scenes)) {
      if (!new RegExp(process.argv[3] ?? '').test(name)) continue
      let w = await start(kind)
      const t = Date.now()
      w = await job(w, `${kind}${round}`, kind) ?? w
      const took = Date.now() - t
      await pause(4000)
      const m = w.mem()
      // WATCH=秒数：接着看它自己会不会降
      for (let i = 0; i < Number(process.env.WATCH ?? 0); i += 5) { await pause(5000); console.log(`${name} ${kind} 又过了 ${i + 5} 秒：${w.mem().rss} MB`) }
      rows.push({ 场景: name, 环境: kind, 平稳: m.rss, 峰值: m.peak, 毫秒: took })
      await w.stop()
      rmSync(w.home, { recursive: true, force: true })
    }
  }))
  console.log('| 场景 | 环境 | 平稳 | 峰值 | 毫秒 |')
  const out = Object.keys(scenes).filter((x) => rows.some((r) => r.场景 === x)).flatMap((name) => (process.env.ONLY ? [process.env.ONLY] : ['bun', 'electron']).map((kind) => { const r = rows.filter((x) => x.场景 === name && x.环境 === kind); const all = (k) => { const v = r.map((x) => x[k]); return Math.min(...v) === Math.max(...v) ? `${v[0]}` : `${Math.min(...v)}–${Math.max(...v)}` }; return { 场景: name, 环境: kind, 平稳: all('平稳'), 峰值: all('峰值'), 毫秒: all('毫秒') } }))
  for (const r of out) console.log(`| ${r.场景} | ${r.环境} | ${r.平稳} | ${r.峰值} | ${r.毫秒} |`)
} catch (e) {
  console.error(e)
  process.exitCode = 1
} finally {
  await s.stop()
  rmSync(W, { recursive: true, force: true })
}
process.exit()
