// 第 6 步：事件触发、过滤、攒批、交给 bot。这一份：断线、假死、休眠、不支持即时通知、密码不对。
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { FAST, lab, letter, pause, until } from '../lib/kit.mjs'

const t = await lab()
const { server } = t
let n = 0
const person = () => `ev${++n}@example.test`
/** 攒批的「一分钟」改成 100 毫秒：等 2 分钟就是 200 毫秒。 */
const QUICK = { minute: 100 }
const setup = async (o = {}, account = {}) => {
  const me = person()
  const w = await t.worker({ ...o, times: { ...QUICK, ...o.times } })
  await w.call('settings.save', { every: 0 }) // 关掉定时收信，免得分不清是谁收的
  const a = await t.account(w, { addr: me, ...account })
  const mail = (subject, more = {}) => server.deliver(letter({ to: me, subject, ...more }), me)
  return { me, w, a, orca: t.orca(w), mail }
}
const blocked = async (w) => (await w.call('blocked', {})).items.map((x) => [x.subject, x.why])
const subjects = (orca) => orca.sent().map((c) => c.body).join('\n')
const logged = (w, ev) => w.logs.filter((l) => l.ev === ev)

test('断线：自动重连，断着时来的信补交，断开、重试、连回来都有日志；旧信不重复交', async () => {
  const { w, a, orca, mail } = await setup({}, { imap: { host: 'localhost', port: server.ports.flaky, tls: 'direct' } })
  await t.event(w, [a.id])
  await mail('断线以前')
  await until(() => orca.sent().length === 1, '第一封')
  await until(async () => (await t.live(w, a.id)).phase === 'watching', '又挂上')
  server.offline(true)
  await until(async () => (await t.live(w, a.id)).phase === 'reconnecting', '显示重连中')
  await mail('断着时来的一')
  await mail('断着时来的二')
  await pause(1200)
  server.offline(false)
  await until(() => orca.sent().length === 2, '补交', 10_000)
  assert.ok(orca.sent()[1].body.includes('断着时来的一') && orca.sent()[1].body.includes('断着时来的二') && !orca.sent()[1].body.includes('断线以前'))
  const [dropped] = logged(w, 'watch.dropped')
  assert.ok(dropped.heldMs >= 0 && dropped.retryMs > 0)
  assert.ok(logged(w, 'imap.connect_failed').every((l) => l.host === 'localhost' && l.port && l.ms >= 0 && l.code))
  const [ok] = logged(w, 'check.recovered')
  assert.ok(ok.tries > 1 && ok.downMs > 500, JSON.stringify(ok))
  assert.ok(logged(w, 'watch.back')[0].downMs > 1000)
})
test('连接假死（没断但不通）：能发现，重连后补交', async () => {
  const { w, a, orca, mail } = await setup({ times: { silence: 1500 } }, { imap: { host: 'localhost', port: server.ports.flaky, tls: 'direct' } })
  await t.event(w, [a.id])
  server.freeze(true)
  await mail('假死时来的')
  await until(() => logged(w, 'watch.dropped').length > 0, '发现', 15_000)
  server.freeze(false)
  server.dropAll()
  await until(() => orca.sent().length === 1, '补交', 15_000)
})
test('休眠醒来（用暂停进程来模拟）：发现时钟跳了，丢掉旧连接，补取补交', async () => {
  const { w, a, orca, mail } = await setup({ times: { clock: 200, asleep: 1500 } }, { imap: { host: 'localhost', port: server.ports.flaky, tls: 'direct' } })
  await t.event(w, [a.id])
  w.child.kill('SIGSTOP')
  await mail('睡着时来的')
  await pause(2500)
  server.freeze(true) // 睡了一觉，旧连接已经死了，但没人告诉它
  await pause(100)
  server.freeze(false)
  w.child.kill('SIGCONT')
  await until(() => logged(w, 'clock.jumped').length === 1, '发现刚醒')
  assert.ok(logged(w, 'clock.jumped')[0].gapMs >= 2000)
  await until(() => orca.sent().length === 1, '补交')
  await until(async () => (await t.live(w, a.id)).phase === 'watching', '重新挂上')
  assert.ok(orca.sent()[0].body.includes('主题：「睡着时来的」'))
  assert.ok(logged(w, 'imap.connected').filter((l) => l.what === '收信').length >= 1)
})
test('服务器不支持即时通知：隔一会儿看一次，照样交', async () => {
  const { w, a, orca, mail } = await setup({}, { imap: { host: 'localhost', port: server.ports.noIdle, tls: 'direct' } })
  const s = await t.event(w, [a.id])
  assert.equal(s.accounts.find((x) => x.id === a.id).push, false)
  assert.ok((await t.live(w, a.id)).nextAt > 0)
  await mail('慢慢来')
  await until(() => orca.sent().length === 1, '交到')
  assert.ok(logged(w, 'watch.on')[0].how.includes('不支持'))
})
test('说会通知但不通知的服务器：自己隔一会儿看到，照样交，记警告；连着两次就改成定时看', async () => {
  const { w, a, orca, mail } = await setup({ times: { grace: 0 } }, { imap: { host: 'localhost', port: server.ports.deaf, tls: 'direct' } })
  const s = await t.event(w, [a.id])
  assert.equal(s.accounts.find((x) => x.id === a.id).push, true, '它自己说会')
  assert.ok(logged(w, 'imap.can').some((l) => l.host === 'localhost' && / IDLE /.test(` ${l.can} `)), '能力清单在日志里')
  await until(() => logged(w, 'watch.wait').some((l) => l.looks >= 1), '没有新信时看过、又挂上')
  for (const [n, subject] of [[1, '没通知的一'], [2, '没通知的二']]) {
    const at = Date.now()
    await mail(subject)
    await until(() => orca.sent().length === n, subject)
    assert.ok(Date.now() - at < FAST.poll + 2500, `${Date.now() - at} 毫秒才交到`)
    const l = logged(w, 'watch.missed')[n - 1]
    assert.deepEqual([l.level, l.account, l.host, l.misses], ['warn', a.id, 'localhost', n])
    assert.ok(l.lateMs >= 0 && l.lateMs < FAST.poll + 2500, JSON.stringify(l))
  }
  assert.deepEqual(logged(w, 'watch.deaf').map((l) => [l.level, l.host, l.misses]), [['warn', 'localhost', 2]])
  await until(async () => { const x = await t.live(w, a.id); return x.phase === 'watching' && x.push === false && x.nextAt > 0 }, '显示成不会通知的')
  await mail('改成定时看以后的')
  await until(() => orca.sent().length === 3, '第三封')
  assert.equal(logged(w, 'watch.missed').length, 2)
  assert.equal(logged(w, 'watch.heard').filter((l) => l.新信 > 0).length, 0)
})
test('刚到的信正好被自己看到：不算服务器漏了', async () => {
  const { w, a, orca, mail } = await setup({ times: { grace: 60_000 } }, { imap: { host: 'localhost', port: server.ports.deaf, tls: 'direct' } })
  await t.event(w, [a.id])
  for (const n of [1, 2, 3]) { await mail(`第 ${n} 封`); await until(() => orca.sent().length === n, `第 ${n} 封`) }
  assert.deepEqual([logged(w, 'watch.just_came').length, logged(w, 'watch.missed').length, logged(w, 'watch.deaf').length], [3, 0, 0])
})
test('会通知的服务器：自己看的那几眼不误报', async () => {
  const { w, a } = await setup({ times: { grace: 0, poll: 200 } })
  await t.event(w, [a.id])
  await until(() => logged(w, 'watch.wait').some((l) => l.looks >= 4), '看过四眼')
  assert.deepEqual([logged(w, 'watch.missed').length, logged(w, 'watch.heard').length, logged(w, 'watch.dropped').length], [0, 0, 0])
})
test('会通知的服务器：进入等待、收到哪种通知、重新进入等待都有日志', async () => {
  const { w, a, orca, mail } = await setup({ times: { poll: 100_000 } }) // 不让自己看的那一眼抢在通知前面
  await t.event(w, [a.id])
  await mail('会通知的')
  const l = await until(() => logged(w, 'watch.heard').find((x) => x.新信 > 0), '收到通知', 45_000) // 本机的 inotify 名额紧张时，服务器自己要过一阵才发现
  await until(() => orca.sent().length === 1, '交到')
  const [on] = logged(w, 'watch.on')
  assert.deepEqual([on.host, on.says, on.push, l.新信], ['localhost', true, true, 1]); assert.ok(l.waitedMs >= 0)
  await until(() => logged(w, 'watch.wait').length === 2, '重新进入等待')
  assert.equal(logged(w, 'watch.missed').length, 0)
})
test('密码不对：停下来等人，不反复试；改对了自动接着盯', async () => {
  const { w, a } = await setup()
  await w.stop()
  const vault = t.badVault(w.vault)
  const v = await t.worker({ home: w.home, vault, times: QUICK })
  await t.yes(v, 'settings.save', { mode: 'event', bot: { id: 'b1', name: '小秘书' }, eventAccounts: [a.id] })
  await until(async () => (await t.live(v, a.id)).phase === 'failed', '停下')
  const tried = logged(v, 'imap.connect_failed').length
  await pause(1500)
  assert.equal(logged(v, 'imap.connect_failed').length, tried)
  assert.equal(logged(v, 'watch.halted').length, 1)
  await v.call('account.save', t.input({ id: a.id, addr: a.addr }))
  await until(async () => (await t.live(v, a.id)).phase === 'watching', '接着盯')
})
