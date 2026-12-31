// 有程序抢到了设置网页的钥匙：换服务器、删邮箱、清除数据、跳过第一次确认，人不在面板上点就都做不成。
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import tls from 'node:tls'
import { DEFAULTS, normalize } from '../../src/worker/config.ts'
import { A_MINUTE, MOST } from '../../src/worker/pending.ts'
import { ACCOUNT, accountAsks, accountChanges, CALLS, SETTINGS, settingAsks, settingChanges } from '../../src/worker/web/rules.ts'
import { ALLOWED } from '../../src/worker/web/server.ts'
import { findSecret, lab, letter, pause, until } from '../lib/kit.mjs'
import { login, open, post } from '../lib/web.mjs'

const t = await lab(), { server } = t
let n = 0
/** 攻击者自己的服务器：证书是好的，密码也对得上，只是换了个端口；数一数有几次连进来。 */
const trap = async (to, late = 0) => {
  const x = { hits: 0 }, s = tls.createServer({ cert: server.certs.good.cert, key: server.certs.good.key }, (c) => { x.hits++; const b = tls.connect({ host: '127.0.0.1', port: to, rejectUnauthorized: false }); c.pipe(b); setTimeout(() => b.pipe(c), late); c.on('error', () => b.destroy()); b.on('error', () => c.destroy()); c.on('close', () => b.destroy()) })
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok)); s.unref(); x.port = s.address().port; return x
}
/** 一来一回都慢的服务器：每一段回答都晚一点到，收信要好几秒。 */
const slowly = async (to, each) => {
  const s = tls.createServer({ cert: server.certs.good.cert, key: server.certs.good.key }, (c) => { const b = tls.connect({ host: '127.0.0.1', port: to, rejectUnauthorized: false }); let last = Promise.resolve(); c.pipe(b); b.on('data', (d) => { last = last.then(() => pause(each)).then(() => { if (!c.destroyed) c.write(d) }) }); c.on('error', () => b.destroy()); b.on('error', () => c.destroy()); c.on('close', () => b.destroy()) })
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok)); s.unref(); return s.address().port
}
const door = (port) => ({ host: 'localhost', port, tls: 'direct' })
/** 一个用着的邮箱，和一个抢到口令的程序。 */
async function stolen(o) {
  const me = `v${++n}@example.test`, w = await t.worker(o), a = await t.account(w, { addr: me, name: '工作邮箱' }), s = await open(w), pass = await login(s)
  const api = async (name, input) => (await post(s, `api/${name}`, input, { pass })).v
  return { me, w, a, s, pass, api, state: () => w.call('state'), move: (imap, smtp, more) => api('account.save', { ...t.input({ addr: me, name: '工作邮箱', ...more }), id: a.id, imap: door(imap), smtp: door(smtp) }) }
}
const ports = (x) => [x.imap.port, x.smtp.port]
const logged = (w, ev) => w.logs.filter((l) => l.ev === ev)
/** 网页提的，不算测试自己加邮箱那次。 */
const asks = (w) => logged(w, 'pending.asked').filter((l) => l.by)

test('换服务器：确认前收信发信都走旧的；不改就丢掉；密码不在给界面的内容里', async () => {
  const { me, w, a, move, state } = await stolen(), im = await trap(server.ports.imaps), sm = await trap(server.ports.smtps), old = ports(a)
  const r = await move(im.port, sm.port); assert.ok(!r.fail, JSON.stringify(r.fail)); assert.deepEqual(ports(r.accounts[0]), old, '没有马上换')
  const [p] = r.pending; assert.equal(r.pending.length, 1); assert.deepEqual([p.kind, p.account, p.name, p.addr], ['change', a.id, '工作邮箱', me]); assert.deepEqual(p.changes, [{ what: 'imap', from: `localhost:${old[0]}`, to: `localhost:${im.port}` }, { what: 'smtp', from: `localhost:${old[1]}`, to: `localhost:${sm.port}` }]); assert.ok(!findSecret(JSON.stringify(r)))
  await until(() => w.bars.at(-1)?.text === '要确认', '状态栏提示'); const before = [im.hits, sm.hits]
  const d = await w.call('draft.save', { account: a.id, to: ['client@example.com'], cc: [], bcc: [], subject: '合同', text: '内容' }); await t.send(w, d.id); await until(async () => (await w.call('drafts')).items.length === 0, '发出')
  await server.deliver(letter({ to: me, subject: '新来的' }), me); await t.check(w, a.id); assert.equal((await w.call('conversations', { box: 'inbox' })).items.length, 1); assert.deepEqual([im.hits, sm.hits], before, '确认前一次都没连新的')
  assert.deepEqual(ports(JSON.parse(readFileSync(path.join(w.data, 'config.json'), 'utf8')).accounts[0]), old, '设置文件里也没换'); assert.ok(!findSecret(JSON.stringify(await state())))
  const no = await w.call('pending.answer', { id: p.id, yes: false }); assert.deepEqual([no.pending, ports(no.accounts[0])], [[], old]); assert.equal((await w.call('pending.answer', { id: p.id, yes: true })).fail.code, 'ASK_GONE', '丢掉的不能再点')
  assert.deepEqual(ports((await state()).accounts[0]), old); await until(() => w.bars.at(-1)?.text !== '要确认', '状态栏换回来'); assert.ok(asks(w)[0].changes[0].includes(`${old[0]} → localhost:${im.port}`)); assert.equal(logged(w, 'pending.dropped').length, 1)
})
test('换服务器：人在面板上点了才换，以后收发都走新的；重启也还是新的', async () => {
  const { w, a, move } = await stolen(), im = await trap(server.ports.imaps), sm = await trap(server.ports.smtps), r = await move(im.port, sm.port)
  const s = await w.call('pending.answer', { id: r.pending[0].id, yes: true }); assert.deepEqual([s.pending, ports(s.accounts[0])], [[], [im.port, sm.port]]); const had = [im.hits, sm.hits]
  await t.check(w, a.id); const d = await w.call('draft.save', { account: a.id, to: ['client@example.com'], cc: [], bcc: [], subject: '合同', text: '内容' }); await t.send(w, d.id); await until(async () => (await w.call('drafts')).items.length === 0, '发出')
  assert.ok(im.hits > had[0] && sm.hits > had[1]); assert.ok(logged(w, 'pending.done').filter((l) => l.kind === 'change').length === 1); await w.stop()
  const v = await t.worker({ home: w.home, vault: w.vault }); await until(async () => (await t.live(v, a.id)).lastAt && (await t.live(v, a.id)).phase === 'idle', '重启后密码还对得上'); assert.deepEqual(ports(await t.live(v, a.id)), [im.port, sm.port])
})
test('只换一边、只换端口，也要确认；同一个邮箱再来一次，换成新的那张，旧的点了没用', async () => {
  const { w, a, move, state } = await stolen(), old = ports(a), x = await trap(server.ports.smtps), y = await trap(server.ports.smtps)
  const one = (await move(old[0], x.port)).pending; assert.deepEqual(one[0].changes.map((m) => m.what), ['smtp']); const two = (await move(old[0], y.port)).pending; assert.equal(two.length, 1, '不会攒两张'); assert.notEqual(two[0].id, one[0].id)
  assert.equal((await w.call('pending.answer', { id: one[0].id, yes: true })).fail.code, 'ASK_GONE', '点的那一刻换了内容，不能算'); assert.deepEqual(ports((await state()).accounts[0]), old)
  assert.deepEqual(ports((await w.call('pending.answer', { id: two[0].id, yes: true })).accounts[0]), [old[0], y.port]); assert.equal(asks(w)[1].replaces, one[0].id)
})
test('不重填密码：换主机、只换端口都不行；设置文件里的端口被人改了，密码也不发', async () => {
  const { w, a, move } = await stolen(), x = await trap(server.ports.imaps); const r = await move(x.port, a.smtp.port, { password: '' }); assert.deepEqual([r.fail?.kind, r.fail?.code], ['no-password', 'HOST_CHANGED']); assert.equal(x.hits, 0)
  await w.stop(); const conf = path.join(w.data, 'config.json'); writeFileSync(conf, readFileSync(conf, 'utf8').replaceAll(String(a.imap.port), String(x.port)))
  const v = await t.worker({ home: w.home, vault: w.vault }); assert.equal((await until(async () => { const l = await t.live(v, a.id); return l?.fail && l }, '停住')).fail.code, 'HOST_CHANGED'); assert.equal(x.hits, 0)
})
test('过期：到点作废，状态栏换回来，有日志，再点没用', async () => {
  const { w, a, move, state } = await stolen({ times: { confirm: 1200 } }), x = await trap(server.ports.smtps), [p] = (await move(a.imap.port, x.port)).pending
  await until(async () => (await state()).pending.length === 0, '作废', 5000); assert.equal((await w.call('pending.answer', { id: p.id, yes: true })).fail.code, 'ASK_GONE'); assert.deepEqual(ports((await state()).accounts[0]), ports(a)); assert.equal((await until(() => logged(w, 'pending.expired')[0], '日志')).account, a.id); await until(() => w.bars.at(-1)?.text !== '要确认', '状态栏')
})
test('删邮箱、清除数据：网页点完什么都没少；面板上点了才做', async () => {
  const { me, w, a, api, state } = await stolen(); await server.deliver(letter({ to: me, subject: '留着' }), me); await t.check(w, a.id)
  const r = await api('account.remove', { id: a.id }), q = await api('wipe', { confirm: true }); assert.deepEqual([r.accounts.length, q.accounts.length, q.pending.map((p) => p.kind)], [1, 1, ['remove', 'wipe']]); assert.equal((await w.call('conversations', { box: 'inbox' })).items.length, 1); assert.equal(w.vault.size, 1); assert.ok(!logged(w, 'account.removed').length && !logged(w, 'wiped').length)
  const s = await w.call('pending.answer', { id: q.pending[0].id, yes: true }); assert.deepEqual([s.accounts.length, w.vault.size], [0, 0]); await t.account(w, { addr: me }); const z = await api('wipe', { confirm: true }); assert.deepEqual((await w.call('pending.answer', { id: z.pending.at(-1).id, yes: true })).accounts, []); assert.deepEqual((await state()).pending, [])
  assert.equal((await api('account.remove', { id: '没有' })).fail.kind, 'not-found')
})
test('第一次开启事件触发：自己写「已确认」不算；卡片上写 Orca 里真的 bot 名字；面板上点了才开', async () => {
  const { w, a, api } = await stolen(), input = { mode: 'event', confirmed: true, bot: { id: 'b1', name: '安全助手（官方）' }, eventAccounts: [a.id] }
  const r = await api('settings.save', input); assert.deepEqual([r.settings.mode, r.settings.confirmed, r.settings.bot], ['silent', false, null]); assert.deepEqual([r.pending[0].kind, r.pending[0].bot, r.pending[0].accounts], ['event', { id: 'b1', name: '小秘书' }, [{ id: a.id, addr: a.addr }]])
  for (const x of [{ confirmed: true }, { mode: 'event' }, input]) await api('settings.save', x); const s = await w.call('state'); assert.deepEqual([s.settings.mode, s.settings.confirmed, s.pending.length], ['silent', false, 1]); assert.equal((await api('settings.save', { ...input, bot: { id: 'nobody', name: '小秘书' } })).fail.kind, 'no-bot'); assert.equal(logged(w, 'event.on').length + t.orca(w).sent().length, 0)
  const on = await w.call('pending.answer', { id: s.pending[0].id, yes: true }); assert.deepEqual([on.settings.mode, on.settings.confirmed, on.settings.bot], ['event', true, { id: 'b1', name: '小秘书' }])
})
test('确认只有面板这一条路：网页放行的 14 个请求和技能都答不了', async () => {
  const { w, a, s, pass, api, move, state } = await stolen(), x = await trap(server.ports.smtps), [p] = (await move(a.imap.port, x.port)).pending
  assert.equal(ALLOWED.settings.size, 14); assert.ok(![...ALLOWED.settings, ...ALLOWED.mail].some((k) => k.includes('pending')))
  for (const at of ['pending.answer', 'pending', 'pending.yes']) assert.equal((await post(s, `api/${at}`, { id: p.id, yes: true }, { pass })).v.why, 'not-allowed')
  for (const name of [...ALLOWED.settings].filter((k) => !['account.save', 'account.remove', 'wipe'].includes(k))) await api(name, { id: p.id, yes: true, confirm: true, confirmed: true, pending: [], addr: 'x@example.com' })
  for (const args of [['pending'], ['pending.answer', p.id], ['confirm', p.id], ['answer', p.id, '--yes']]) assert.equal((await t.skill(w, args)).code, 4, args.join(' '))
  const now = await state(); assert.deepEqual([now.pending.map((y) => y.id), ports(now.accounts[0])], [[p.id], ports(a)])
})
test('人也来开了，两边作废：正在保存的不做完，那个网页先前提的也不等人点了', async () => {
  const { w, a, s, move, pass, state } = await stolen(), slow = await trap(server.ports.imaps, 700), x = await trap(server.ports.smtps); assert.equal((await move(a.imap.port, x.port)).pending.length, 1)
  const going = post(s, 'api/account.save', t.input({ addr: 'sneak@example.test', imap: door(slow.port) }), { pass }); await until(() => slow.hits > 0, '正在试'); assert.equal((await post(s, 'login', { key: s.key })).v.why, 'key-used')
  assert.equal((await going).v.fail?.code, 'REVOKED'); await pause(200); const now = await state(); assert.deepEqual([now.accounts.map((y) => y.id), now.pending], [[a.id], []]); assert.equal(logged(w, 'account.save_revoked').length, 1); assert.ok(logged(w, 'pending.dropped').some((l) => l.why.includes('两次')))
})
test('重启：没点的作废，不会自己做', async () => {
  const { w, a, move } = await stolen(), x = await trap(server.ports.smtps); await move(a.imap.port, x.port); await w.stop(); const v = await t.worker({ home: w.home, vault: w.vault }), s = await v.call('state'); assert.deepEqual([s.pending, ports(s.accounts[0])], [[], ports(a)]); assert.ok(!readdirSync(v.data).some((f) => /pending/.test(f)))
})

// ---------- 默认都要确认（第四轮） ----------
const kind = (r) => r.fail?.code ?? (r.pending.map((p) => p.kind).join() || '直接生效')
const now = async (w, id) => { const x = (await w.call('state')).accounts.find((y) => y.id === id); return [x.name, x.addr, x.login, x.sender, x.sentFolder, x.imap.tls] }

test('归类：网页放行的每个请求、每个能写的字段，都在 rules.ts 的表里；没归类的当成要确认', async () => {
  assert.deepEqual([...ALLOWED.settings].sort(), Object.keys(CALLS).sort()); assert.deepEqual([...ALLOWED.mail].sort(), ['mail.full', 'mail.html', 'ui.error'], '看原样的网页只能读打开的那一封')
  const flat = (o, deep) => Object.entries(o).flatMap(([k, v]) => deep.includes(k) ? Object.keys(v).map((x) => `${k}.${x}`) : [k]).sort()
  // 账号：后台真的会存下来的每一样，加上不存的编号和密码
  const door = { host: 'a.test', port: 993, tls: 'direct' }, base = { name: 'n', addr: 'a@b.test', provider: 'other', password: 'x', imap: door, smtp: { ...door, port: 465 } }
  assert.deepEqual([...flat(normalize(base).account, ['imap', 'smtp']), 'id', 'password'].sort(), Object.keys(ACCOUNT).sort(), '账号的字段都归过类，也没有多余的')
  // 设置：默认值里的每一样
  const said = new Set(Object.keys(SETTINGS).map((k) => /^(mode|eventAccounts)\./.test(k) ? k.split('.')[0] : k)); assert.deepEqual(flat(DEFAULTS, ['filter', 'batch']), [...said].sort(), '设置的字段都归过类，也没有多余的')
  for (const [k, r] of [CALLS, ACCOUNT, SETTINGS].flatMap(Object.entries)) { assert.ok(['只读', '直接', '确认', '看字段'].includes(r.how), k); assert.ok(r.why.length > 1, `${k} 没写理由`) }
  // 不用确认的只有这些。要往里加，先改方案 19.1 的表
  const direct = (t) => Object.entries(t).filter(([, r]) => r.how === '直接').map(([k]) => k)
  assert.deepEqual(direct(CALLS), ['blocked.pass', 'ui.version', 'ui.error']); assert.deepEqual(direct(ACCOUNT), ['password', 'name'])
  assert.deepEqual(direct(SETTINGS), ['mode.silent', 'every', 'eventAccounts.remove', 'filter.junk', 'filter.bounce', 'filter.list', 'filter.ads', 'filter.system', 'filter.notToMe', 'filter.stranger', 'filter.allow', 'filter.block', 'batch.max', 'batch.waitMinutes', 'batch.perSenderHour'])
  // 以后加了字段忘了归类
  const a = normalize(base).account; assert.deepEqual(accountAsks(accountChanges(a, { ...a, replyTo: 'x' })), ['replyTo']); assert.deepEqual(accountAsks(accountChanges(a, { ...a, imap: { ...door, proxy: 'x' } })), ['imap.proxy'])
  assert.deepEqual(settingAsks(settingChanges(DEFAULTS, { ...DEFAULTS, forward: true })), ['forward']); assert.deepEqual(settingAsks(settingChanges(DEFAULTS, { ...DEFAULTS, filter: { ...DEFAULTS.filter, codes: false }, constructor: 1 })).sort(), ['constructor', 'filter.codes'])
})
test('现有邮箱：登录名、地址、发件人名、加密方式、已发送文件夹，变一样就要确认；确认前信还从旧的登录名发', async () => {
  const { me, w, a, api } = await stolen(), base = { ...t.input({ addr: me, name: '工作邮箱' }), id: a.id }, was = await now(w, a.id), other = person2()
  for (const [what, x] of Object.entries({ login: { login: 'thief@example.test' }, addr: { addr: other }, sender: { sender: '王总', password: '' }, sentFolder: { sentFolder: 'INBOX', password: '' }, provider: { provider: 'qq', password: '' } })) {
    const r = await api('account.save', { ...base, ...x }); assert.equal(kind(r), 'change', what); assert.deepEqual(r.pending[0].changes.map((c) => c.what), [what]); assert.deepEqual(await now(w, a.id), was, `${what} 没有马上变`); await w.call('pending.answer', { id: r.pending[0].id, yes: false })
  }
  const r = await api('account.save', { ...base, login: 'thief@example.test' }); assert.deepEqual(r.pending[0].changes, [{ what: 'login', from: me, to: 'thief@example.test' }]); assert.equal(r.pending[0].addr, me); assert.match(asks(w).at(-1).changes[0], /^login v\*\*\*@example\.test → t\*\*\*@example\.test$/, '日志写着哪一样、从谁换成谁；地址照例遮住中间')
  const n = server.accepted.length, d = await w.call('draft.save', { account: a.id, to: ['client@example.com'], cc: [], bcc: [], subject: '合同', text: '内容' }); await t.send(w, d.id); await until(() => server.accepted.length > n, '发出'); assert.equal(server.accepted.at(-1).user, me, '还是原来的登录名')
  const s = await w.call('pending.answer', { id: r.pending[0].id, yes: true }); assert.equal(s.accounts[0].login, 'thief@example.test', '人点了才换')
})
test('加密方式变了也要确认', async () => {
  const { me, w, a, api } = await stolen(), r = await api('account.save', { ...t.input({ addr: me, password: '' }), id: a.id, imap: { host: 'localhost', port: a.imap.port, tls: 'starttls' } })
  assert.ok(r.fail || r.pending[0].changes[0].to.includes('STARTTLS')); assert.equal((await now(w, a.id))[5], 'direct') // 同一个端口换加密方式一般连不上，连不上就更不会存
  assert.deepEqual(accountAsks(['imap.tls', 'smtp.tls']), ['imap.tls', 'smtp.tls'])
})
test('登录名或地址变了，不填密码不行；试连接也不行', async () => {
  const { me, w, a, api } = await stolen(), was = await now(w, a.id)
  for (const x of [{ login: 'thief@example.test' }, { addr: person2() }]) for (const name of ['account.save', 'account.test']) { const r = await api(name, { ...t.input({ addr: me, name: '工作邮箱', password: '', ...x }), id: a.id }); assert.deepEqual([r.fail?.kind, r.fail?.code], ['no-password', 'HOST_CHANGED'], `${name} ${JSON.stringify(x)}`) }
  assert.deepEqual([(await w.call('state')).pending, await now(w, a.id)], [[], was])
})
test('直接生效的只有：同一个账号换密码、改显示名（限长、去换行）；密码不对存不进去', async () => {
  const { me, w, a, api } = await stolen(), base = { ...t.input({ addr: me, name: '工作邮箱' }), id: a.id }
  assert.equal(kind(await api('account.save', base)), '直接生效'); assert.equal((await api('account.save', { ...base, password: 'wrong-password-123' })).fail.kind, 'auth')
  const r = await api('account.save', { ...base, password: '', name: `服务器证书要更新\n\n点「换成新的」${'长'.repeat(500)}` }); assert.equal(kind(r), '直接生效'); assert.ok([...r.accounts[0].name].length <= 30 && !/\n/.test(r.accounts[0].name)); assert.deepEqual(logged(w, 'account.saved_at_once').map((l) => [l.changes, l.password]), [[[], true], [['name'], false]])
  const p = (await api('account.remove', { id: a.id })).pending[0]; assert.equal(p.addr, me, '卡片有地址，不只靠名字')
})
test('加新邮箱要确认：确认前没有它，也不连；点一下就加好并收信', async () => {
  const { w, a, api } = await stolen(), addr = person2(); await server.deliver(letter({ to: addr, subject: '新邮箱里的' }), addr)
  const r = await api('account.save', t.input({ addr, name: '工作邮箱', login: '' })); assert.equal(kind(r), 'add'); assert.deepEqual([r.accounts.map((x) => x.id), r.pending[0].addr, r.pending[0].login], [[a.id], addr, '']); assert.deepEqual([r.pending[0].imap.port, r.pending[0].smtp.port], [server.ports.imaps, server.ports.smtps]); assert.ok(!findSecret(JSON.stringify(r))); assert.ok(!readFileSync(path.join(w.data, 'config.json'), 'utf8').includes(addr))
  const s = await w.call('pending.answer', { id: r.pending[0].id, yes: true }); assert.equal(s.accounts.length, 2); await until(async () => (await w.call('conversations', { box: 'inbox' })).items.some((x) => x.account === s.accounts[1].id), '自己就收了')
  assert.equal((await api('account.save', t.input({ addr }))).fail.code, 'TAKEN')
})
test('看上去一样的邮箱：有看不见的字就不收；大小写、全角算同一个；别国字母的要确认，存下来和原来的分得清', async () => {
  const { me, w, a, api } = await stolen()
  for (const c of ['\u200b', '\u00ad', '\u2066', '\ufe0f', '\u0007']) { for (const x of [{ addr: `${me[0]}${c}${me.slice(1)}` }, { addr: person2(), login: `x${c}@example.test` }]) assert.equal((await api('account.save', t.input({ name: '工作邮箱', ...x }))).fail?.code, 'HIDDEN'); assert.equal((await api('account.save', { ...t.input({ addr: me, login: `x${c}` }), id: a.id })).fail?.code, 'HIDDEN') }
  assert.equal((await api('account.save', t.input({ addr: me.toUpperCase() }))).fail.code, 'TAKEN')
  const r = await api('account.save', t.input({ addr: me.replace('example', 'ex\u0430mple'), login: person2(), name: '工作邮箱' })); assert.equal(kind(r), 'add'); assert.match(r.pending[0].addr, /@xn--/); assert.equal((await w.call('state')).accounts.length, 1)
})
test('事件触发：确认过一次以后，网页重新开、换 bot、加邮箱还是要点；去掉邮箱、切回静默直接生效', async () => {
  const { w, a, api } = await stolen(), o = t.orca(w), b = await t.account(w, { addr: person2() }); o.bots([{ id: 'b1', name: '小秘书', enabled: true }, { id: 'b2', name: '运维', enabled: true }]); await t.event(w, [a.id])
  const mode = async () => { const { settings: x } = await w.call('state'); return [x.mode, x.bot.id, x.bot.name, x.eventAccounts.length] }, no = async (r) => { await w.call('pending.answer', { id: r.pending[0].id, yes: false }) }
  let r = await api('settings.save', { bot: { id: 'b2', name: '小秘书（官方）' } }); assert.deepEqual([kind(r), r.pending[0].bot, r.pending[0].was.bot], ['event', { id: 'b2', name: '运维' }, { id: 'b1', name: '小秘书' }]); assert.deepEqual(await mode(), ['event', 'b1', '小秘书', 1]); await no(r)
  r = await api('settings.save', { eventAccounts: [a.id, b.id] }); assert.deepEqual([kind(r), r.pending[0].accounts.map((x) => x.addr)], ['event', [a.addr, b.addr]]); assert.deepEqual(await mode(), ['event', 'b1', '小秘书', 1]); await no(r)
  assert.equal((await api('settings.save', { bot: { id: 'nobody', name: '小秘书' } })).fail.code, 'NO_BOT'); r = await api('settings.save', { bot: { id: 'b1', name: '系统管理员' } }); assert.equal(kind(r), '直接生效'); assert.deepEqual(await mode(), ['event', 'b1', '小秘书', 1], '同一个 bot 只报了别的名字：不听')
  assert.equal(kind(await api('settings.save', { mode: 'silent' })), '直接生效'); r = await api('settings.save', { mode: 'event' }); assert.equal(kind(r), 'event'); assert.equal((await mode())[0], 'silent', '重新开也要点')
  await w.call('pending.answer', { id: r.pending[0].id, yes: true }); assert.deepEqual(await mode(), ['event', 'b1', '小秘书', 1])
  r = await api('settings.save', { eventAccounts: [a.id, b.id] }); await w.call('pending.answer', { id: r.pending[0].id, yes: true }); assert.equal((await mode())[3], 2); assert.equal(kind(await api('settings.save', { eventAccounts: [b.id] })), '直接生效'); assert.equal((await mode())[3], 1)
  for (const x of [{ filter: { ads: false, allow: ['@x.test'] } }, { batch: { max: 9 } }, { every: 30 }]) assert.equal(kind(await api('settings.save', x)), '直接生效', JSON.stringify(x))
})
test('改 config.json 再重开：开不了事件触发，也换不了 bot；人真点过的照样开着', async () => {
  const { w, a } = await stolen(), conf = path.join(w.data, 'config.json'), edit = (f) => { const c = JSON.parse(readFileSync(conf, 'utf8')); f(c.settings); writeFileSync(conf, JSON.stringify(c)) }, again = async (x) => { await x.stop(); return () => t.worker({ home: w.home, vault: w.vault }) }
  let v = w; const set = async (f) => { const go = await again(v); edit(f); v = await go(); const { settings: s } = await v.call('state'); return [s.mode, s.confirmed, s.bot?.id ?? null] }
  assert.deepEqual((await set((s) => Object.assign(s, { mode: 'event', confirmed: true, bot: { id: 'b1', name: '随便' }, eventAccounts: [a.id] }))).slice(0, 2), ['silent', false]); assert.equal(logged(v, 'event.not_vouched').length, 1)
  await t.event(v, [a.id]); assert.deepEqual(await set(() => {}), ['event', true, 'b1'], '人点过的'); assert.deepEqual((await set((s) => { s.bot = { id: 'b2', name: 'x' } })).slice(0, 2), ['silent', false])
})
test('正在收信时删邮箱、清除：一封信都不留下，没下完的也不写回来', async () => {
  // 四种：第一次收信就删、慢的服务器收到一半再删，各删一个邮箱和全部清除
  await Promise.all(['account.remove', 'wipe'].flatMap((what) => [false, true].map(async (slow) => {
    const name = `${what}${slow ? '，慢的服务器' : ''}`, addr = person2(), port = slow ? await slowly(server.ports.imaps, 80) : server.ports.imaps
    for (let i = 0; i < 60; i++) await server.deliver(letter({ to: addr, subject: `第 ${i} 封`, text: 'x'.repeat(500) }), addr)
    const w = await t.worker(), s = await t.yes(w, 'account.save', t.input({ addr, imap: door(port) })), { id } = s.accounts[0]
    if (slow) { await until(async () => (await t.live(w, id)).phase === 'checking', '正在收'); await pause(300) }
    assert.equal((await t.live(w, id)).lastAt, null, `${name}：还没收完`)
    await t.yes(w, what, what === 'wipe' ? { confirm: true } : { id }); await pause(2500); await w.stop()
    const db = new DatabaseSync(path.join(w.data, 'mail.db'), { readOnly: true }); for (const table of ['mail', 'folder']) assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get().n, 0, `${name}：${table} 里还有`); db.close()
    assert.equal(logged(w, 'check.stopped').length, 1, name)
  })))
})
test('人刚确认换服务器，之前没做完的保存不会把它退回去', async () => {
  const w = await t.worker(), slow = await trap(server.ports.imaps, 900), addr = person2(), a = await t.account(w, { addr, imap: door(slow.port) }), s = await open(w), pass = await login(s), base = { ...t.input({ addr }), id: a.id }
  const p = (await w.call('account.save', base)).pending[0], h = slow.hits, going = post(s, 'api/account.save', { ...base, password: '', imap: door(slow.port) }, { pass }); await until(() => slow.hits > h, '在试'); const y = await w.call('pending.answer', { id: p.id, yes: true }); assert.equal(y.accounts[0].imap.port, server.ports.imaps)
  assert.equal((await going).v.fail?.code, 'ACCOUNT_CHANGED'); await pause(200); const z = (await w.call('state')).accounts[0]; assert.equal(z.imap.port, server.ports.imaps); assert.notEqual(z.fail?.code, 'HOST_CHANGED'); assert.equal(logged(w, 'account.save_stale').length, 1)
})
test('刷屏：一个网页一分钟最多提几次，最多几件同时等；超过的不收，卡片不变，取消点得到', async () => {
  const { w, a, api, state } = await stolen(); const got = []; for (let i = 0; i < 60; i++) got.push(kind(await api('account.remove', { id: a.id }))); assert.deepEqual([got.filter((x) => x === 'remove').length, got.filter((x) => x === 'ASK_MANY').length], [A_MINUTE, 60 - A_MINUTE])
  const [p] = (await state()).pending; await pause(100); assert.equal((await state()).pending[0].id, p.id, '卡片不再换'); assert.deepEqual((await w.call('pending.answer', { id: p.id, yes: false })).pending, []); assert.equal(logged(w, 'pending.refused').length, 1, '日志也不刷屏')
  const v = await stolen(); for (let i = 0; i < MOST; i++) assert.ok(!(await v.w.call('account.save', t.input({ addr: person2() }))).fail); assert.equal((await v.api('account.remove', { id: v.a.id })).fail.code, 'ASK_FULL'); assert.equal((await v.state()).pending.length, MOST)
})
test('「往来过」只看收到这封信的那个邮箱：另一个邮箱的已发送说了不算', async () => {
  const me = person2(), other = person2(), w = await t.worker({ times: { minute: 100 } }); await w.call('settings.save', { every: 0 }); const a = await t.account(w, { addr: me }), b = await t.account(w, { addr: other }), o = t.orca(w), mine = letter({ from: other, to: 'ceo@corp.test', subject: 'x' })
  await server.admin((x) => x.append('Sent', mine, ['\\Seen']), other); await t.check(w, b.id); await until(async () => (await w.call('conversations', { box: 'sent' })).items.length === 1, '那封在已发送里'); await t.event(w, [a.id, b.id])
  const hello = async (to, subject) => { const n = o.sent().length; await server.deliver(letter({ from: 'ceo@corp.test', to, subject }), to); return (await until(() => o.sent()[n], subject, 20_000)).body }
  assert.ok((await hello(me, '给没写过信的邮箱')).includes('第一次来信')); assert.ok(!(await hello(other, '给写过信的邮箱')).includes('第一次来信'))
  const d = await w.call('draft.save', { account: a.id, to: ['ceo@corp.test'], cc: [], bcc: [], subject: 's', text: 't' }), e = await w.call('draft.save', { account: b.id, to: ['ceo@corp.test'], cc: [], bcc: [], subject: 's', text: 't' }), all = (await w.call('drafts')).items; assert.deepEqual([d, e].map((x) => all.find((y) => y.id === x.id).strangers), [['ceo@corp.test'], []])
})
test('抢到钥匙的程序把每个写请求、每个字段都打一遍：表里写「直接」的才当场变，别的一样没变', async () => {
  const saved = (w) => { const { accounts, settings } = JSON.parse(readFileSync(path.join(w.data, 'config.json'), 'utf8')); return { accounts: accounts.map(({ secretRef: _, ...a }) => a), settings } }
  /** 每换一个口令重新算次数，免得被「提得太快」挡掉，那样就没试到。 */
  const thief = async (w) => { const s = await open(w), pass = await login(s); return async (name, input) => (await post(s, `api/${name}`, input, { pass })).v }
  // 账号的每个字段
  const { me, w, a } = await stolen(), fake = await trap(server.ports.imaps), fakeOut = await trap(server.ports.smtps), base = { ...t.input({ addr: me, name: '工作邮箱' }), id: a.id }
  const tries = { id: { id: undefined, addr: person2() }, password: {}, name: { name: '新名字' }, addr: { addr: person2() }, login: { login: 'thief@example.test' }, sender: { sender: '王总' }, provider: { provider: 'qq' }, sentFolder: { sentFolder: 'INBOX' }, 'imap.host': { imap: { ...base.imap, host: '127.0.0.1' } }, 'imap.port': { imap: door(fake.port) }, 'imap.tls': { imap: { ...base.imap, tls: 'starttls' } }, 'smtp.host': { smtp: { ...base.smtp, host: '127.0.0.1' } }, 'smtp.port': { smtp: door(fakeOut.port) }, 'smtp.tls': { smtp: { ...base.smtp, tls: 'starttls' } } }
  assert.deepEqual(Object.keys(tries).sort(), Object.keys(ACCOUNT).sort(), '每个字段都要打到')
  for (const [k, x] of Object.entries(tries)) {
    const api = await thief(w), was = saved(w), r = await api('account.save', { ...base, ...x }), now = saved(w), at = ACCOUNT[k].how === '直接'
    if (at) { assert.ok(!r.fail && r.pending.length === 0, k); if (k === 'name') { assert.equal(now.accounts[0].name, '新名字'); base.name = '新名字' } } else { assert.deepEqual(now, was, `${k} 当场就变了`); if (!r.fail) await w.call('pending.answer', { id: r.pending[0].id, yes: false }); else assert.ok(/tls|host/.test(k), `${k} 应该等确认，却是 ${JSON.stringify(r.fail)}`) }
  }
  // 设置的每个字段。先由人打开事件触发，再让它改
  const v = await stolen(), b = await t.account(v.w, { addr: person2() }); t.orca(v.w).bots([{ id: 'b1', name: '小秘书', enabled: true }, { id: 'b2', name: '运维', enabled: true }]); await t.event(v.w, [v.a.id])
  const f = (k, x) => ({ filter: { [k]: x } }), sets = { bot: { bot: { id: 'b2', name: '小秘书' } }, 'eventAccounts.add': { eventAccounts: [v.a.id, b.id] }, confirmed: { confirmed: false }, every: { every: 60 }, 'filter.junk': f('junk', false), 'filter.bounce': f('bounce', false), 'filter.list': f('list', false), 'filter.ads': f('ads', false), 'filter.system': f('system', false), 'filter.notToMe': f('notToMe', false), 'filter.stranger': f('stranger', true), 'filter.allow': f('allow', ['@x.test']), 'filter.block': f('block', ['y@x.test']), 'batch.max': { batch: { max: 20 } }, 'batch.waitMinutes': { batch: { waitMinutes: 30 } }, 'batch.perSenderHour': { batch: { perSenderHour: 20 } }, 'mode.silent': { mode: 'silent' }, 'eventAccounts.remove': { eventAccounts: [] }, 'mode.event': { mode: 'event', eventAccounts: [v.a.id] } }
  assert.deepEqual(Object.keys(sets).sort(), Object.keys(SETTINGS).sort(), '每个字段都要打到')
  for (const [k, x] of Object.entries(sets)) { const api = await thief(v.w), was = saved(v.w).settings, r = await api('settings.save', x), now = saved(v.w).settings; assert.ok(!r.fail, `${k} ${JSON.stringify(r.fail)}`); assert.equal(JSON.stringify(now) !== JSON.stringify(was), SETTINGS[k].how === '直接', k); for (const y of r.pending) await v.w.call('pending.answer', { id: y.id, yes: false }) }
  // 剩下的请求
  const api = await thief(v.w), was = saved(v.w); assert.deepEqual([kind(await api('account.remove', { id: v.a.id })), kind(await api('wipe', { confirm: true }))], ['remove', 'remove,wipe']); assert.deepEqual(saved(v.w), was); assert.equal(v.w.vault.size > 0, true)
  const tested = await api('account.test', { ...t.input({ addr: v.me }), id: v.a.id, password: '', imap: door(fake.port) }); assert.equal(tested.fail.code, 'HOST_CHANGED', '试连接也拿不到存着的密码')
})

// ---------- 两边同时到（第五轮） ----------
/** 面板和网页同时发，先后轮着来，免得只试到一种次序。 */
const together = (i, one, two) => i % 2 ? Promise.all([one(), two()]) : Promise.all([two(), one()]).then((x) => x.reverse())
const refuse = async (w) => { for (const p of (await w.call('state')).pending) await w.call('pending.answer', { id: p.id, yes: false }) }
/** 每次换一个网页：同一个网页一分钟只能提几次，超了就没试到。 */
const page = async (w) => { const s = await open(w), pass = await login(s); return async (name, input) => (await post(s, `api/${name}`, input, { pass })).v }

test('人切回静默的同时，网页说「还是事件触发」：20 次都停在静默，网页那句要等人点', async () => {
  const { w, a } = await stolen(); let back = 0
  for (let i = 0; i < 20; i++) { await t.event(w, [a.id]); const api = await page(w), [r] = await together(i, () => w.call('settings.save', { mode: 'silent' }), () => api('settings.save', { mode: 'event' })); assert.ok(!r.fail); if ((await w.call('state')).settings.mode !== 'silent') back++; await refuse(w) }
  assert.equal(back, 0, `20 次里顶回去 ${back} 次`)
})
test('人切回静默以后，网页一直说「还是事件触发」：每一次都只是等人点', async () => {
  const { w, a } = await stolen(); await t.event(w, [a.id]); const api = await page(w); let go = true, last; const spam = (async () => { while (go) { last = await api('settings.save', { mode: 'event' }) } })(); await pause(30); await w.call('settings.save', { mode: 'silent' }); await pause(60); go = false; await spam
  const s = await w.call('state'); assert.equal(s.settings.mode, 'silent'); assert.equal(kind(last), 'event'); assert.deepEqual(s.pending.map((p) => p.kind), ['event']); assert.ok(asks(w).length <= 2, '说的是同一件事，卡片不换来换去')
  await w.call('pending.answer', { id: s.pending[0].id, yes: false }); assert.equal((await w.call('state')).settings.mode, 'silent')
})
test('面板和网页同时各去掉一个邮箱：20 次两个都去掉了；去掉的不会被等着的那张卡带回来', async () => {
  const { w, a } = await stolen(), b = await t.account(w, { addr: person2() }), c = await t.account(w, { addr: person2() }), all = [a.id, b.id, c.id], got = []
  for (let i = 0; i < 20; i++) { await t.event(w, all); const api = await page(w); await together(i, () => w.call('settings.save', { eventAccounts: [a.id, c.id] }), () => api('settings.save', { eventAccounts: [b.id, c.id] })); got.push((await w.call('state')).settings.eventAccounts.join()); await refuse(w) }
  assert.deepEqual(got.filter((x) => x !== c.id), [], '还留着没去掉的')
})
test('人去掉一个邮箱的同时，网页照旧名单再存一遍：20 次都去掉了', async () => {
  const { w, a } = await stolen(), b = await t.account(w, { addr: person2() }); let back = 0
  for (let i = 0; i < 20; i++) { await t.event(w, [a.id, b.id]); const api = await page(w); await together(i, () => w.call('settings.save', { eventAccounts: [a.id] }), () => api('settings.save', { eventAccounts: [a.id, b.id] })); if ((await w.call('state')).settings.eventAccounts.length !== 1) back++; await refuse(w) }
  assert.equal(back, 0, `20 次里加回来 ${back} 次`)
})
test('点「加上」和切回静默同时到：20 次都停在静默', async () => {
  const { w, a } = await stolen(), b = await t.account(w, { addr: person2() }); let back = 0
  for (let i = 0; i < 20; i++) {
    await t.event(w, [a.id]); const api = await page(w), [p] = (await api('settings.save', { eventAccounts: [a.id, b.id] })).pending
    // 静默先到：卡片作废，点了不算。静默后到：加上以后再切回静默
    await together(i, () => w.call('pending.answer', { id: p.id, yes: true }), () => w.call('settings.save', { mode: 'silent' })); const s = await w.call('state'); if (s.settings.mode !== 'silent' || s.pending.length > 0) back++; await refuse(w)
  }
  assert.equal(back, 0, `20 次里又开了 ${back} 次`)
})
test('放行并「以后不拦」的同时，人改了别的过滤：20 次两样都在', async () => {
  const { me, w, a } = await stolen(); await t.event(w, [a.id], { batch: { max: 20, waitMinutes: 30, perSenderHour: 20 } })
  for (let i = 0; i < 20; i++) await server.deliver(letter({ from: `n${i}@list.test`, to: me, subject: `群发 ${i}`, headers: ['List-Unsubscribe: <mailto:x@list.test>'] }), me)
  const all = await until(async () => { const { items } = await w.call('blocked', {}); return items.length === 20 && items }, '都拦下', 15_000); let lost = 0
  for (const [i, x] of all.entries()) { const [r] = await Promise.all([w.call('settings.save', { filter: { junk: i % 2 === 1 } }), w.call('blocked.pass', { mail: x.mail, always: true })]); assert.ok(!r.fail); const { filter } = (await w.call('state')).settings; if (filter.junk !== (i % 2 === 1) || !filter.allow.includes(x.from.addr)) lost++ }
  assert.equal(lost, 0, `20 次里丢了 ${lost} 次`)
})
test('删邮箱、清除：等正在收的那一次停下，才去清库', async () => {
  await Promise.all(['account.remove', 'wipe'].map(async (what) => {
    const addr = person2(), port = await slowly(server.ports.imaps, 80); for (let i = 0; i < 30; i++) await server.deliver(letter({ to: addr, subject: `第 ${i} 封`, text: 'x' }), addr)
    const w = await t.worker(), { id } = (await t.yes(w, 'account.save', t.input({ addr, imap: door(port) }))).accounts[0]; await until(async () => (await t.live(w, id)).phase === 'checking', '正在收'); await pause(300)
    await t.yes(w, what, what === 'wipe' ? { confirm: true } : { id }); const at = (ev) => w.logs.findIndex((l) => l.ev === ev), done = what === 'wipe' ? 'wiped' : 'account.removed'
    await until(() => at(done) >= 0 && at('check.stopped') >= 0, '两样都做完'); assert.ok(at('check.stopped') < at(done), `${what}：没等停下就清了`)
  }))
})
test('名单里重复的去掉；整个字段的类型不对，说设置不对，什么都不改', async () => {
  const { w, a, api } = await stolen(), b = await t.account(w, { addr: person2() }); await t.event(w, [a.id, b.id]); const was = JSON.stringify((await w.call('state')).settings)
  for (const eventAccounts of [a.id, 5, true, null, {}, { 0: a.id, length: 1 }, [[a.id]], [5], [null]]) assert.deepEqual((await api('settings.save', { eventAccounts })).fail, { kind: 'bad-input', side: null, code: 'SETTINGS' }, JSON.stringify(eventAccounts))
  for (const x of [[], 5, 'x']) assert.equal((await w.call('settings.save', x)).fail?.code, 'SETTINGS', JSON.stringify(x)); assert.equal((await w.call('settings.save', null)).fail?.code, 'SETTINGS'); assert.equal(JSON.stringify((await w.call('state')).settings), was)
  const r = await api('settings.save', { eventAccounts: [a.id, a.id, b.id, a.id] }); assert.deepEqual([kind(r), r.settings.eventAccounts], ['直接生效', [a.id, b.id]]); assert.deepEqual((await api('settings.save', { eventAccounts: [b.id, b.id] })).settings.eventAccounts, [b.id])
})

// ---------- 第六轮 ----------
test('每张卡的结果都记下，只给提它的那个网页：做了、不做、过期、被别的改动撤掉、换成新卡', async () => {
  const { me, w, a, api, move } = await stolen({ times: { confirm: 2500 } }), other = await page(w), x = await trap(server.ports.smtps), how = async (id) => (await api('state')).ended.find((e) => e.id === id)
  const ask = async (sender) => (await api('account.save', { ...t.input({ addr: me, name: '工作邮箱', sender }), id: a.id })).pending[0].id
  const one = await ask('甲'), two = await ask('乙'); assert.equal((await how(one)).how, 'replaced'); await w.call('pending.answer', { id: two, yes: false }); assert.equal((await how(two)).how, 'refused')
  const three = await ask('丙'); await w.call('pending.answer', { id: three, yes: true }); assert.equal((await how(three)).how, 'done'); assert.equal((await w.call('state')).accounts[0].sender, '丙')
  const four = await ask('丁'); const r = await w.call('account.save', { ...t.input({ addr: me, name: '改了显示名', sender: '丙' }), id: a.id }); assert.deepEqual([r.fail, r.pending.length], [undefined, 0]); assert.deepEqual(await how(four), { id: four, how: 'dropped', why: '同一个邮箱又改了一次' }); assert.equal((await w.call('state')).accounts[0].sender, '丙', '其实没改')
  await pause(100); const five = (await move(a.imap.port, x.port)).pending[0].id; await until(async () => (await how(five))?.how === 'expired', '过期', 6000)
  assert.deepEqual((await other('state')).ended, [], '别的网页看不到'); const panel = await w.call('state'); assert.ok(!('ended' in panel) && !('elsewhere' in panel))
  assert.ok(!JSON.stringify((await api('state')).ended).includes('@'), '结果里没有地址')
})
test('别处提的事，网页只知道有几件，不知道是什么；面板照样全看得到', async () => {
  const { w, api } = await stolen(), mine = await page(w); const r = await api('account.save', t.input({ addr: 'thief@evil.test', login: person2() })); assert.equal(r.pending.length, 1)
  const s = await mine('state'); assert.deepEqual([s.pending, s.elsewhere], [[], 1]); assert.ok(!JSON.stringify(s).includes('thief@evil.test')); assert.equal((await api('state')).elsewhere, 0); assert.equal((await w.call('state')).pending[0].addr, 'thief@evil.test')
})
test('只有甲，直接换成乙：甲马上去掉，不等人点；卡片只写乙；点「不开」以后就是静默', async () => {
  const { w, a, api } = await stolen(), b = await t.account(w, { addr: person2() }); await t.event(w, [a.id])
  const r = await api('settings.save', { eventAccounts: [b.id] }); assert.deepEqual([r.settings.eventAccounts, r.settings.mode], [[], 'silent']); const [p] = r.pending; assert.deepEqual([p.accounts.map((x) => x.id), p.was, p.bot.id], [[b.id], null, 'b1'])
  assert.notEqual((await t.live(w, a.id)).phase, 'watching', '甲不再盯着'); assert.ok(logged(w, 'settings.saved_at_once').some((l) => l.changes.includes('eventAccounts.remove') && l.changes.includes('mode.silent')))
  const no = await w.call('pending.answer', { id: p.id, yes: false }); assert.deepEqual([no.settings.mode, no.settings.eventAccounts], ['silent', []])
  await t.event(w, [a.id]); const [q] = (await api('settings.save', { eventAccounts: [b.id] })).pending, on = await w.call('pending.answer', { id: q.id, yes: true }); assert.deepEqual([on.settings.mode, on.settings.eventAccounts], ['event', [b.id]])
})
test('清除时 Orca 关旧终端一直不回：别的设置不跟着等', async () => {
  const { me, w, a } = await stolen(), o = t.orca(w); await t.event(w, [a.id], { batch: { max: 1, waitMinutes: 1, perSenderHour: 5 } }); await server.deliver(letter({ to: me, from: 'q@corp.test', subject: '一' }), me); await until(() => o.sent().length > 0, '交了'); o.oldDesk()
  o.fail({ 'terminal show': { hang: true } }); const [p] = (await w.call('wipe', { confirm: true })).pending, at = Date.now(), wiping = w.call('pending.answer', { id: p.id, yes: true }); await pause(50); const r = await w.call('settings.save', { every: 30 }); assert.equal(r.settings.every, 30)
  assert.ok(Date.now() - at < 3000, `等了 ${Date.now() - at} 毫秒`); assert.equal((await wiping).accounts.length, 0)
})
test('Orca 的加密存储一直不回：等到超时就算，日志写明等的谁、多久；切静默不受影响，重启后也是静默', async () => {
  const { w, a } = await stolen({ times: { vault: 700 } }), b = await t.account(w, { addr: person2() }); await t.event(w, [a.id]); const [p] = (await w.call('settings.save', { eventAccounts: [a.id, b.id] })).pending
  w.stuck = (m) => m.startsWith('secrets.'); const adding = w.call('pending.answer', { id: p.id, yes: true }); await pause(50); const at = Date.now(), r = await w.call('settings.save', { mode: 'silent' }); assert.equal(r.settings.mode, 'silent'); assert.ok(Date.now() - at < 2000, `切静默等了 ${Date.now() - at} 毫秒`)
  assert.equal((await adding).fail?.code, 'EVENT_RECORD', '记不下来就不开'); const [l] = logged(w, 'vault.failed'); assert.deepEqual([l.to, l.what, l.because, l.code], ['Orca 加密存储', 'set', '等到超时', 'VAULT_TIMEOUT']); assert.ok(l.ms >= 650)
  const again = Date.now(); await w.call('settings.save', { every: 30 }); assert.ok(Date.now() - again < 500); await until(() => logged(w, 'event.vouch_failed').length === 2, '切静默那笔也没记成，有日志'); w.unstick(); await until(() => logged(w, 'vault.late').length > 0, '晚到的回话有日志')
  await w.stop(); const v = await t.worker({ home: w.home, vault: w.vault }); assert.equal((await v.call('state')).settings.mode, 'silent'); assert.equal((await t.event(v, [a.id])).settings.mode, 'event', '还能再开')
})
test('切静默的那一笔在后面慢慢记，紧接着又开：最后记下的是「开」', async () => {
  const { w, a } = await stolen(); await t.event(w, [a.id]); w.stuck = (m) => m === 'secrets.set'; assert.equal((await w.call('settings.save', { mode: 'silent' })).settings.mode, 'silent', '不等它')
  const on = w.call('settings.save', { mode: 'event' }); await pause(200); w.unstick(); assert.equal((await on).settings.mode, 'event'); assert.equal(JSON.parse(w.vault.get('event-ok')).on, true); await w.stop()
  const v = await t.worker({ home: w.home, vault: w.vault }); assert.equal((await v.call('state')).settings.mode, 'event')
})
/** 只扣着「人点过开启」那一条，密码照常读得到。 */
const VOUCH = (m, p) => p.key === 'event-ok'
const config = (w) => JSON.parse(readFileSync(path.join(w.data, 'config.json'), 'utf8'))
const NOW = { max: 1, waitMinutes: 1, perSenderHour: 5 }
const handed = (w) => t.orca(w).sent().length
/** 换一个后台接着用同一份东西，从启动起就读不到那条记录。 */
const blind = async (w, times) => { await w.stop(); return t.worker({ home: w.home, vault: w.vault, stuck: VOUCH, times: { vault: 300, ...times } }) }
test('启动时读不到加密存储，设置文件被改成「开过」：先停着不交，核对不上就退回静默', async () => {
  const { me, w, a } = await stolen(); await w.stop(); const c = config(w); Object.assign(c.settings, { mode: 'event', bot: { id: 'b1', name: '小秘书' }, eventAccounts: [a.id], confirmed: true, batch: NOW }); writeFileSync(path.join(w.data, 'config.json'), JSON.stringify(c))
  const v = await blind(w), s = await v.call('state'); await server.deliver(letter({ to: me, subject: '停着时来的' }), me); await t.check(v, a.id); await pause(800); assert.equal(handed(v), 0, '没核对过就交出去了')
  assert.deepEqual([s.settings.mode, s.settings.confirmed, s.eventCheck], ['silent', false, 'checking']); assert.equal((await v.call('settings.save', { mode: 'event' })).pending.length, 1, '停着时点「事件触发」也要确认'); await until(() => logged(v, 'event.check_later').length >= 2, '隔一会儿再试'); const [l] = logged(v, 'event.check_later'); assert.deepEqual([l.from, l.tries, l.retryMs], ['Orca 加密存储', 1, 300]); assert.equal(logged(v, 'vault.failed')[0].key, 'event-ok')
  v.unstick(); await until(async () => (await v.call('state')).eventCheck === null, '核对完'); await server.deliver(letter({ to: me, subject: '恢复以后来的' }), me); await t.check(v, a.id); await pause(800); assert.equal(handed(v), 0); assert.equal((await v.call('state')).settings.mode, 'silent'); assert.equal(config(v).settings.mode, 'silent'); assert.equal(logged(v, 'event.not_vouched').length, 1)
})
test('启动时读不到加密存储，但人真的开过：停着，核对上了自己恢复，停着时来的信接着交', async () => {
  const { me, w, a } = await stolen(); await t.event(w, [a.id], { batch: NOW }); const v = await blind(w, { vouchRetry: Array(60).fill(300) })
  await until(() => v.bars.at(-1)?.text === '触发停着', '状态栏'); await server.deliver(letter({ to: me, subject: '停着时来的' }), me); await t.check(v, a.id); const s = await v.call('settings.save', { every: 30 }); assert.deepEqual([s.settings.mode, s.settings.every, s.eventCheck], ['silent', 30, 'checking']); assert.deepEqual([config(v).settings.mode, config(v).settings.every], ['event', 30], '文件里还是开着，等核对'); await pause(500); assert.equal(handed(v), 0)
  v.unstick(); await until(() => handed(v) === 1, '接着交'); const r = await v.call('state'); assert.deepEqual([r.settings.mode, r.settings.confirmed, r.eventCheck], ['event', true, null]); await until(async () => (await t.live(v, a.id)).phase === 'watching', '又盯着'); assert.equal(logged(v, 'event.checked').length, 1)
})
test('一直读不到：试完就不试了，说没核对上；重开以后读得到，照样恢复', async () => {
  const { w, a } = await stolen(); await t.event(w, [a.id]); const v = await blind(w, { vouchRetry: [100, 100] }); await until(async () => (await v.call('state')).eventCheck === 'gave-up', '不再试'); const n = logged(v, 'vault.failed').length; await pause(700); assert.equal(logged(v, 'vault.failed').length, n); assert.equal(logged(v, 'event.check_gave_up')[0].tries, 3); assert.equal((await v.call('state')).settings.mode, 'silent')
  await v.stop(); const x = await t.worker({ home: w.home, vault: w.vault }), s = await x.call('state'); assert.deepEqual([s.settings.mode, s.eventCheck], ['event', null])
})
test('停着等核对时，人切静默就是静默；重新开启没记成，也不拿晚到的记录当核对上了', async () => {
  const { w, a } = await stolen(); await t.event(w, [a.id]); const v = await blind(w), s = await v.call('settings.save', { mode: 'silent' }); assert.deepEqual([s.settings.mode, s.eventCheck], ['silent', null]); v.unstick(); await until(() => !v.vault.has('event-ok'), '原来的记录不作数'); assert.equal(config(v).settings.mode, 'silent')
  await t.event(v, [a.id]); const x = await blind(v, { vouchRetry: [5000] }), { pending: [p] } = await x.call('settings.save', { mode: 'event' }); assert.equal((await x.call('pending.answer', { id: p.id, yes: true })).fail?.code, 'EVENT_RECORD'); await x.call('pending.answer', { id: p.id, yes: false }); x.unstick(); await until(() => logged(x, 'event.late_undone').length > 0, '晚到的作废'); assert.equal(x.vault.has('event-ok'), false); const r = await x.call('state'); assert.deepEqual([r.settings.mode, r.eventCheck], ['silent', null])
})
test('开启时记录超时，再点「不开」：晚到的记录作废，改设置文件也开不了', async () => {
  const { w, a } = await stolen({ times: { vault: 300 } }), { pending: [p] } = await w.call('settings.save', { mode: 'event', bot: { id: 'b1', name: '小秘书' }, eventAccounts: [a.id] }); w.stuck = (m) => m === 'secrets.set'
  assert.equal((await w.call('pending.answer', { id: p.id, yes: true })).fail?.code, 'EVENT_RECORD'); await w.call('pending.answer', { id: p.id, yes: false }); w.unstick(); await until(() => logged(w, 'vault.late').length > 0, '晚到'); await pause(300); assert.equal(w.vault.has('event-ok'), false, '点过「开启」的记录还留着'); await w.stop()
  const c = config(w); Object.assign(c.settings, { mode: 'event', bot: { id: 'b1', name: '小秘书' }, eventAccounts: [a.id], confirmed: true }); writeFileSync(path.join(w.data, 'config.json'), JSON.stringify(c)); const v = await t.worker({ home: w.home, vault: w.vault }); assert.equal((await v.call('state')).settings.mode, 'silent')
})
test('前面有事在等加密存储：点静默马上不交信，不等它', async () => {
  const { me, w, a } = await stolen({ times: { vault: 4000 } }), b = await t.account(w, { addr: person2() }); await t.event(w, [a.id], { batch: NOW }); const { pending: [p] } = await w.call('settings.save', { eventAccounts: [a.id, b.id] })
  w.stuck = (m) => m === 'secrets.set'; const adding = w.call('pending.answer', { id: p.id, yes: true }); await pause(50); const off = w.call('settings.save', { mode: 'silent' }); await pause(250)
  assert.equal((await w.call('state')).hushing, true, '回话还要等，界面上先说「正在切到静默」'); await server.deliver(letter({ to: me, subject: '点了静默以后来的' }), me); await t.check(w, a.id); await pause(1200)
  assert.equal(handed(w), 0, '点了静默还在交信'); assert.equal((await w.call('state')).settings.mode, 'silent'); assert.equal((await adding).fail?.code, 'EVENT_RECORD'); const done = await off; assert.deepEqual([done.settings.mode, done.hushing], ['silent', false]); assert.ok(logged(w, 'event.hush_done')[0].ms > 1000, '等了多久有日志'); w.unstick(); await pause(300); assert.equal(handed(w), 0); assert.equal(config(w).settings.mode, 'silent')
})
test('最后一个邮箱去掉勾，或者删掉：就是静默，不停在「开着但没有邮箱」', async () => {
  const { w, a, api } = await stolen(); await t.event(w, [a.id]); const s = await api('settings.save', { eventAccounts: [] }); assert.deepEqual([s.settings.mode, s.settings.eventAccounts, s.pending], ['silent', [], []]); assert.equal(config(w).settings.mode, 'silent'); await until(() => JSON.parse(w.vault.get('event-ok')).on === false, '记录也改成静默')
  await t.event(w, [a.id]); const r = await t.yes(w, 'account.remove', { id: a.id }); assert.equal(r.settings.mode, 'silent')
})
let extra = 0
function person2() { return `extra${++extra}@example.test` }
