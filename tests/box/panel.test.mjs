// 12.1「面板和后台之间的约定」里，前几步没碰到的那几个请求，以及推送和清除。
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { lab, letter, pause, ROOT, until, USER } from '../lib/kit.mjs'

const t = await lab()
const { server } = t
test('约定里的每个请求后台都接了，填错也只返回 fail，不会炸', async () => {
  const w = await t.worker()
  const names = [...readFileSync(path.join(ROOT, 'src/protocol.ts'), 'utf8').split('export type Calls = {')[1].matchAll(/^ {2}'([\w.]+)':/gm)].map((m) => m[1])
  assert.ok(names.length >= 28, String(names.length))
  await assert.rejects(w.call('mail.html', { id: 'x' }), '看原样的代码只给本机网页，面板没有这个请求')
  for (const name of names.filter((x) => x !== 'mail.html')) for (const input of [{}, { id: 'x', ids: ['x'], mail: 'x', part: 'x', draft: 'x', account: 'x', q: 'x', box: 'inbox', addr: 'x', kind: 'reply', page: 'mailbox', to: [], cc: [], bcc: [], subject: '', text: '' }]) {
    const r = await w.call(name, input)
    assert.ok(r && typeof r === 'object', name)
  }
  assert.equal(w.child.exitCode, null)
  for (const name of ['conversations', 'account.save', 'draft.save', 'mail.seen']) assert.ok((await w.call(name, null))?.fail, `${name} 传空的应该说填的不对`)
})
test('推送 changed：rev 只会变大，重启后也是；多次变化合成一次', async () => {
  const w = await t.worker()
  const a = await t.account(w, { addr: 'p1@example.test' })
  const revs = () => w.posts.filter((p) => JSON.stringify(p).includes('rev')).map((p) => Number(/"rev":(\d+)/.exec(JSON.stringify(p))[1]))
  await until(() => revs().length > 0, '推送')
  await w.call('settings.save', { every: 5 })
  await t.check(w, a.id)
  await pause(200)
  const all = revs()
  assert.deepEqual(all, [...all].sort((x, y) => x - y))
  assert.ok(all.length < 25, `推送太多：${all.length}`)
  const last = (await w.call('state')).rev
  await w.stop()
  const v = await t.worker({ home: w.home, vault: w.vault })
  assert.ok((await v.call('state')).rev >= last)
})
test('bot 列表、设置，第一次开事件触发要确认', async () => {
  const w = await t.worker()
  const a = await t.account(w, { addr: 'p2@example.test' })
  assert.deepEqual(await w.call('bots'), { bots: [{ id: 'b1', name: '小秘书', paused: false }, { id: 'b2', name: '停着的', paused: true }], elsewhere: 1 })
  assert.equal((await w.call('settings.save', { mode: 'event' })).fail.kind, 'no-bot')
  const s = await w.call('settings.save', { batch: { max: 9, waitMinutes: 3, perSenderHour: 2 }, filter: { ads: false, allow: ['@example.com'] } })
  assert.deepEqual([s.settings.mode, s.settings.bot, s.settings.batch.max, s.settings.filter.ads, s.settings.filter.junk], ['silent', null, 9, false, true])
  assert.deepEqual(await w.call('blocked', {}), { items: [], counts: {}, next: null })
  assert.equal((await w.call('blocked.pass', { mail: 'x', always: false })).fail.kind, 'no-bot')
  const asked = await w.call('settings.save', { mode: 'event', bot: { id: 'b1', name: '随便写的' }, eventAccounts: [a.id], confirmed: true, every: 30 })
  assert.deepEqual([asked.settings.mode, asked.settings.confirmed, asked.settings.every, asked.pending.map((p) => [p.kind, p.bot, p.accounts])], ['silent', false, 30, [['event', { id: 'b1', name: '小秘书' }, [{ id: a.id, addr: 'p2@example.test' }]]]], '自己说确认过不算数')
  const on = await w.call('pending.answer', { id: asked.pending[0].id, yes: true }); assert.deepEqual([on.settings.mode, on.settings.confirmed, on.pending], ['event', true, []])
  assert.equal((await w.call('blocked.pass', { mail: 'x', always: false })).fail.kind, 'not-found')
  await w.call('settings.save', { mode: 'silent' })
  assert.equal((await w.call('settings.save', { mode: 'event' })).settings.mode, 'event', '确认过一次，以后在面板上点就直接开')
  assert.equal((await w.call('settings.save', { eventAccounts: Array.from({ length: 7 }, (_, i) => `a_${i}`) })).fail.code, 'TOO_MANY')
})
test('刚启动、设置还没读完时来问：等读完再答，不能答「没有邮箱」', async () => {
  const w = await t.worker()
  const a = await t.account(w, { addr: 'p9@example.test' })
  await w.stop()
  for (let i = 0; i < 3; i++) {
    const v = await t.worker({ home: w.home, vault: w.vault })
    assert.deepEqual((await v.call('state')).accounts.map((x) => x.id), [a.id])
    await v.stop()
  }
})
test('没有「已发送」文件夹：说出来，能列文件夹让人选，选了就用', async () => {
  const me = 'p3@example.test'
  await server.admin(async (x) => { await x.mailboxDelete('Sent').catch(() => {}); await x.mailboxCreate('存档') }, me)
  const w = await t.worker()
  const a = await t.account(w, { addr: me })
  const missing = (await t.live(w, a.id)).sentMissing
  const { folders } = await w.call('account.folders', { id: a.id })
  assert.ok(folders.some((f) => f.path === '存档') && folders.find((f) => f.path === 'INBOX').use === 'inbox')
  // 这个服务器会自己把 Sent 建回来，所以只在真的没有时才验「说出来」
  assert.equal(missing, !folders.some((f) => f.use === 'sent'))
  await t.yes(w, 'account.save', t.input({ addr: me, id: a.id, password: '', sentFolder: '存档' }))
  assert.equal((await w.call('account.folders', { id: a.id })).folders.find((f) => f.path === '存档').use, 'sent')
  const d = await w.call('draft.save', { account: a.id, to: ['x@example.com'], cc: [], bcc: [], subject: '存到存档', text: '好' })
  await t.send(w, d.id)
  await until(async () => (await w.call('drafts')).sent[0]?.copy === 'saved', '补存')
  assert.equal(await server.admin(async (x) => (await x.mailboxOpen('存档')).exists, me), 1)
})
test('选文件：取消、多选、没有选择窗口', async () => {
  const w = await t.worker()
  const a = await t.account(w, { addr: 'p4@example.test' })
  const d = await w.call('draft.save', { account: a.id, to: [], cc: [], bcc: [], subject: '', text: '' })
  assert.deepEqual(await w.call('draft.pick', { id: d.id }), { opened: true })
  await until(() => w.logs.some((l) => l.ev === 'pick.done' && l.count === null), '取消')
  const two = [path.join(w.home, '甲.txt'), path.join(w.home, '乙 丙.txt')]
  for (const f of two) writeFileSync(f, 'x')
  writeFileSync(path.join(w.home, 'pick.txt'), two.join('\n') + '\n')
  await w.call('draft.pick', { id: d.id })
  await until(async () => (await w.call('drafts')).items[0].files.length === 2, '选了两个')
  assert.ok(!JSON.stringify(w.logs).includes('甲.txt'), '日志里不该有本机路径')
  writeFileSync(path.join(w.home, 'pick.txt'), path.join(w.home, '没有这个') + '\n')
  await w.call('draft.pick', { id: d.id })
  await until(() => w.posts.some((p) => JSON.stringify(p).includes('pick.failed')), '说出来')
})
test('清除本机所有数据：信、草稿、密码、日志都没了，服务器上的不动，还能重新加', async () => {
  const me = 'p5@example.test'
  await server.deliver(letter({ to: me, subject: '绝密标题' }), me)
  const w = await t.worker()
  const a = await t.account(w, { addr: me })
  await w.call('draft.save', { account: a.id, to: [], cc: [], bcc: [], subject: '草稿标题', text: '' })
  assert.equal((await w.call('wipe', {})).fail.code, 'CONFIRM')
  const s = await t.yes(w, 'wipe', { confirm: true })
  assert.deepEqual([s.accounts.length, s.drafts, w.vault.size], [0, 0, 0])
  const walk = (d) => readdirSync(d, { withFileTypes: true, recursive: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name))
  for (const f of walk(w.data)) { const raw = readFileSync(f); for (const word of ['绝密标题', '草稿标题', 'p5@example']) assert.ok(!raw.includes(word), `${f} 里还有 ${word}`) }
  assert.ok(existsSync(path.join(w.data, 'mail.db')))
  assert.equal(await server.admin(async (x) => (await x.mailboxOpen('INBOX')).exists, me), 1)
  await t.account(w, { addr: me })
  assert.equal((await w.call('conversations', { box: 'inbox' })).items.length, 1)
})
test('日志里没有完整主题、正文和地址', async () => {
  const me = 'p6longname@example.test'
  await server.deliver(letter({ to: me, from: '王五 <wangwu.long@example.com>', subject: '机密主题三个字', text: '机密正文' }), me)
  const w = await t.worker()
  const a = await t.account(w, { addr: me })
  const [c] = (await w.call('conversations', { box: 'inbox' })).items
  await w.call('conversation', { id: c.id })
  await t.skill(w, ['search', '机密'])
  const d = await w.call('draft.save', { account: a.id, to: ['wangwu.long@example.com'], cc: [], bcc: [], subject: '回机密', text: '回机密正文' })
  await t.send(w, d.id)
  await until(async () => (await w.call('drafts')).sent.length === 1, '发出')
  const all = JSON.stringify(w.logs) + w.out
  for (const s of ['机密', 'wangwu.long', 'p6longname', '王五']) assert.ok(!all.includes(s), s)
  assert.ok(USER)
})
