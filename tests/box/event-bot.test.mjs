// 第 6 步：事件触发、过滤、攒批、交给 bot。这一份：bot 暂停、被删，命令出错，交到一半被杀。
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

test('bot 暂停：攒着，恢复了再交，一封不漏', async () => {
  const { w, a, orca, mail } = await setup()
  orca.bots([{ id: 'b1', name: '小秘书', paused: true }])
  await t.event(w, [a.id])
  await mail('停着时来的')
  await until(async () => (await w.call('state')).handoff.problem === 'bot-paused', '说停着')
  await mail('停着时来的二')
  await until(async () => (await w.call('state')).handoff.waiting === 2, '攒着')
  assert.ok(w.bars.some((b) => b.text === 'bot 停着'))
  assert.equal(orca.sent().length, 0)
  orca.bots([{ id: 'b1', name: '小秘书' }])
  await until(() => orca.sent().length === 1, '恢复后交')
  assert.ok(orca.sent()[0].subject.startsWith('【新邮件】2 封'))
  // 假 Orca 先记下，后台随后才收到回答，所以要等
  await until(async () => (await w.call('state')).handoff.problem === null, '不再说停着')
})
test('刚要退回静默，人已经点了换 bot：不退，照新的来', async () => {
  const { w, a, orca, mail } = await setup()
  const two = [{ id: 'b1', name: '小秘书' }, { id: 'b9', name: '新秘书' }]
  orca.bots(two)
  await t.event(w, [a.id])
  const [p] = (await w.call('settings.save', { bot: two[1] })).pending
  orca.bots(two.slice(1))
  await mail('换的时候来的')
  await until(() => logged(w, 'handoff.bot_missing').length > 0, '找不到旧的')
  // 人点了「换」，存到一半；这时认定旧 bot 不在了，要退回静默，排在后面
  w.stuck = (m) => m === 'secrets.set'
  const swapping = w.call('pending.answer', { id: p.id, yes: true })
  await until(() => logged(w, 'handoff.bot_gone').length > 0, '认定不在了')
  await pause(100)
  w.unstick()
  assert.equal((await swapping).settings.bot.id, 'b9')
  await until(() => logged(w, 'handoff.not_fallen_back').length === 1, '核对过，没有退')
  await until(() => orca.sent().some((c) => c.to === 'bot:b9'), '交给新的')
  const s = await w.call('state')
  assert.deepEqual([s.settings.mode, s.settings.bot.id, s.handoff.problem], ['event', 'b9', null])
})
test('bot 被删：连着找不到才算；退回静默，攒着的和这之后的新信都留着，选了新 bot 全交', async () => {
  const { w, a, orca, mail } = await setup()
  await t.event(w, [a.id])
  orca.bots([])
  await mail('删掉以后来的')
  await until(() => logged(w, 'handoff.bot_missing').length > 0, '先再找找')
  assert.equal((await w.call('state')).settings.mode, 'event')
  const s = await until(async () => { const x = await w.call('state'); return x.handoff.problem === 'bot-gone' && x.settings.mode === 'silent' && x }, '退回静默')
  assert.equal(s.handoff.waiting, 1)
  assert.notEqual((await t.live(w, a.id)).phase, 'watching')
  await until(() => w.bars.some((b) => b.tooltip.includes('请重新选 bot')), '状态栏说要重新选')
  await mail('没有 bot 时来的')
  await t.check(w, a.id)
  // 重启以后还记得
  await w.stop()
  const v = await t.worker({ home: w.home, vault: w.vault, times: QUICK })
  await until(async () => (await v.call('state')).handoff.waiting === 2, '都攒着')
  assert.equal((await v.call('state')).handoff.problem, 'bot-gone')
  orca.bots([{ id: 'b9', name: '新秘书' }])
  await t.event(v, [a.id], { bot: { id: 'b9', name: '新秘书' } })
  await until(() => orca.sent().length === 1, '交给新的')
  const [c] = orca.sent()
  assert.ok(c.to === 'bot:b9' && c.subject.startsWith('【新邮件】2 封') && c.body.includes('没有 bot 时来的'))
  assert.equal((await v.call('state')).handoff.problem, null)
})
test('bot 只是一时找不到：不退回静默，找到了接着交', async () => {
  const { w, a, orca, mail } = await setup({ times: { gone: 60_000 } })
  await t.event(w, [a.id])
  orca.bots([])
  await mail('一时找不到')
  await until(() => logged(w, 'handoff.bot_missing').length >= 2, '再找')
  orca.bots([{ id: 'b1', name: '小秘书' }])
  await until(() => orca.sent().length === 1, '交到')
  assert.equal((await w.call('state')).settings.mode, 'event')
})
test('Orca 的命令出错、回答看不懂、不回答：攒着重试；说不准交到没有的，再交时写明', async () => {
  const { w, a, orca, mail } = await setup()
  await t.event(w, [a.id])
  orca.fail({ 'bot list': { garbage: true } })
  await mail('命令坏了')
  await until(async () => (await w.call('state')).handoff.problem === 'cli', '说没交成')
  await until(() => w.bars.some((b) => b.text === '没交成'), '状态栏说没交成')
  assert.ok(logged(w, 'orca.failed').every((l) => l.command && l.ms >= 0 && l.code), '日志答得出哪条命令、多久、怎么失败')
  orca.fail({ 'orchestration send': { code: 'internal', message: '出错了' } })
  await until(() => orca.calls('orchestration send').length > 0, '试着交')
  orca.fail({})
  await until(() => orca.sent().length === 1, '交到')
  assert.ok(orca.sent()[0].body.includes('可能已经交过一次'))
  await until(async () => (await w.call('state')).handoff.waiting === 0, '记下交到了')
  assert.ok(logged(w, 'handoff.sent')[0].tries > 1, '重试成功也留痕')
})
test('Orca 明确拒绝：信留着，恢复后只交一次，不写「可能已经交过」', async () => {
  const { w, a, orca, mail } = await setup()
  await t.event(w, [a.id])
  orca.fail({ 'orchestration send': { code: 'invalid_argument', message: 'unknown sender' } })
  await mail('被拒过的')
  await until(() => orca.calls('orchestration send').length > 1, '试了不止一次')
  assert.ok(logged(w, 'handoff.later').every((l) => l.code === 'invalid_argument' && l.unsure === false))
  orca.fail({})
  await until(() => orca.sent().length === 1, '交到')
  assert.ok(orca.sent()[0].body.includes('被拒过的') && !orca.sent()[0].body.includes('可能已经交过'), '明明没交过')
  // 先说不准、后来又被明确拒绝的，前面那次还是说不准
  orca.fail({ 'orchestration send': { code: 'internal', message: '出错了' } })
  await mail('先说不准')
  await until(() => logged(w, 'handoff.later').some((l) => l.code === 'internal'), '说不准')
  orca.fail({ 'orchestration send': { code: 'invalid_argument', message: 'unknown sender' } })
  await until(() => logged(w, 'handoff.later').at(-1).code === 'invalid_argument', '又被拒')
  orca.fail({})
  await until(() => orca.sent().length === 2, '交到')
  assert.ok(orca.sent()[1].body.includes('可能已经交过一次'))
})
test('0.1.0 留下的「邮件」终端：交信时顺手关掉；标题对不上的不关', async () => {
  const { w, a, orca, mail } = await setup()
  await t.event(w, [a.id])
  orca.oldDesk()
  await mail('一')
  await until(() => orca.sent().length === 1 && orca.calls('terminal close').length === 1, '交到、关掉')
  assert.ok(orca.calls('terminal close')[0].args.includes('term_old'))
  orca.oldDesk('别人的')
  await mail('二')
  await until(() => orca.sent().length === 2 && logged(w, 'desk.not_ours').length === 1, '交到、没关')
  await mail('三')
  await until(() => orca.sent().length === 3, '第三封')
  assert.deepEqual([orca.calls('terminal close').length, orca.calls('terminal show').length], [1, 2])
})
test('正在交的时候杀掉进程：重开后再交一次，写明可能重复；攒着的也不丢', async () => {
  const { w, a, orca, mail } = await setup()
  await t.event(w, [a.id])
  orca.fail({ 'orchestration send': { hang: 'after' } })
  await mail('交到一半')
  await until(() => orca.calls('orchestration send').length === 1, '正在交')
  await w.kill()
  await mail('关着时来的')
  orca.fail({})
  const v = await t.worker({ home: w.home, vault: w.vault, times: QUICK })
  await until(() => orca.sent().filter((c) => !c.hung).some((c) => c.body.includes('关着时来的')), '都交到')
  const body = orca.sent().filter((c) => !c.hung).map((c) => c.body).join('\n')
  assert.ok(body.includes('交到一半') && body.includes('可能已经交过一次'))
  assert.equal(logged(v, 'handoff.recovered')[0].count, 1)
  assert.equal(body.split('主题：「交到一半」').length - 1, 1, '只再交一次')
})
