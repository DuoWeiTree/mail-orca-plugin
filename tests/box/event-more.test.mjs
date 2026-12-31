// 第 6 步：事件触发、过滤、攒批、交给 bot。这一份：不漏不重、切换、停用。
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

test('收到了还没来得及判、攒着还没到时间，各杀一次：都不漏', async () => {
  const { w, a, orca, mail } = await setup({ times: { minute: 60_000 } })
  await t.event(w, [a.id])
  for (let i = 0; i < 4; i++) await mail(`先来的${i}`, { from: `k${i}@x.test` })
  await until(() => logged(w, 'watch.heard').length > 0, '刚听到')
  await w.kill()
  const v = await t.worker({ home: w.home, vault: w.vault, times: { minute: 60_000 } })
  await until(async () => (await v.call('state')).handoff.waiting === 4, '攒着四封')
  await v.kill()
  await mail('第五封', { from: 'k5@x.test' })
  const z = await t.worker({ home: w.home, vault: w.vault, times: { minute: 60_000 } })
  await until(() => orca.sent().length === 1, '满五封就交')
  for (const s of ['先来的0', '先来的1', '先来的2', '先来的3', '第五封']) assert.ok(orca.sent()[0].body.includes(s), s)
  assert.ok(z)
})
test('切回静默：立刻断开，攒着的不交、留痕；再打开只算新的；换 bot 不重复交', async () => {
  const { w, a, orca, mail } = await setup({ times: { minute: 1000 } })
  await t.event(w, [a.id])
  await mail('交过的')
  await until(() => orca.sent().length === 1, '第一封')
  orca.oldDesk()
  await mail('攒着没交的')
  await until(async () => (await w.call('state')).handoff.waiting === 1, '攒着')
  const s = await w.call('settings.save', { mode: 'silent' })
  assert.deepEqual([s.settings.mode, s.handoff.waiting], ['silent', 0])
  assert.notEqual((await t.live(w, a.id)).phase, 'watching')
  assert.deepEqual((await w.call('blocked', { why: 'switched' })).items.map((x) => [x.subject, x.detail]), [['攒着没交的', '切回静默，没交']])
  await until(() => orca.calls('terminal close').length === 1, '0.1.0 留下的终端也关掉')
  await mail('静默时来的')
  await t.check(w, a.id)
  await pause(1100)
  orca.bots([{ id: 'b1', name: '小秘书' }, { id: 'b5', name: '另一个' }])
  await t.event(w, [a.id], { bot: { id: 'b5', name: '另一个' } })
  await mail('新的')
  await until(() => orca.sent().length === 2, '交给另一个')
  assert.equal(orca.sent()[1].to, 'bot:b5'); assert.ok(orca.sent()[1].body.includes('主题：「新的」'))
})
test('补回来的太多：30 封以上只给清单，不给正文', async () => {
  const { w, a, orca, mail } = await setup()
  await t.event(w, [a.id])
  await w.kill()
  for (let i = 0; i < 31; i += 1) await mail(`积压${i}`, { from: `m${i}@x.test`, text: '正文不该给' })
  await t.worker({ home: w.home, vault: w.vault, times: QUICK })
  await until(() => orca.sent().length === 1, '一批交')
  const [c] = orca.sent()
  assert.ok(c.subject.startsWith('【新邮件】31 封') && c.body.includes('只给清单') && !c.body.includes('正文不该给'))
  assert.equal(c.body.split('│ m_').length - 1, 31)
})
test('bot 一直没看信：到时间提醒，不重发；看了就不提醒', async () => {
  const { w, a, orca, mail } = await setup({ times: { answer: 700 } })
  await t.event(w, [a.id])
  await mail('等它看')
  await until(async () => (await w.call('state')).handoff.problem === 'unread', '提醒')
  assert.equal(orca.sent().length, 1)
  assert.ok(w.logs.find((l) => l.ev === 'handoff.unread').waitedMs >= 650)
  await until(() => w.bars.some((b) => b.text === 'bot 没看信'), '状态栏也说')
  orca.read(true)
  await until(async () => (await w.call('state')).handoff.problem === null, '不提醒了')
  assert.ok(w.logs.some((l) => l.ev === 'handoff.seen'))
  assert.equal(orca.sent().length, 1)
})
test('停用要快：挂着连接时，两秒内退干净；删掉邮箱、清除数据后不再盯', async () => {
  const { w, a, orca, mail } = await setup()
  await t.event(w, [a.id])
  await t.yes(w, 'account.remove', { id: a.id })
  await mail('删掉以后')
  await pause(600)
  assert.equal(orca.sent().length, 0)
  const b = await t.account(w, { addr: a.addr })
  await t.event(w, [b.id])
  const r = await w.stop()
  assert.ok(r.code === 0 && r.ms < 2000, JSON.stringify(r))
  const v = await t.worker({ home: w.home, vault: w.vault, times: QUICK })
  await until(async () => (await v.call('state')).accounts[0]?.phase === 'watching', '重开后自己接着盯')
  const s = await t.yes(v, 'wipe', { confirm: true })
  assert.deepEqual([s.settings.mode, s.accounts.length, s.blocked, s.handoff.waiting], ['silent', 0, 0, 0])
})
test('日志里没有主题、正文、完整地址；最多 6 个邮箱；没选 bot 不能开', async () => {
  const { w, a, orca, mail } = await setup()
  assert.equal((await w.call('settings.save', { mode: 'event', eventAccounts: [a.id] })).fail.kind, 'no-bot')
  assert.equal((await w.call('settings.save', { eventAccounts: ['a_没有'] })).fail.kind, 'not-found')
  assert.equal((await w.call('settings.save', { eventAccounts: Array.from({ length: 7 }, (_, i) => `a_${i}`) })).fail.code, 'TOO_MANY')
  await t.event(w, [a.id])
  await mail('机密主题', { from: '赵六 <zhaoliu.long@x.test>', text: '机密正文' })
  await until(() => orca.sent().length === 1, '交到')
  const all = JSON.stringify(w.logs) + w.out
  for (const s of ['机密', 'zhaoliu.long', '赵六']) assert.ok(!all.includes(s), s)
  assert.ok(FAST)
})
