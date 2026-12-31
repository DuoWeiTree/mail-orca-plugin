// 人删信：只移到「已删除」，能移回；半路断了、被杀了也说得清在哪；AI 碰不到（见 skill 那一份）。
import assert from 'node:assert/strict'
import test from 'node:test'
import { lab, letter, pause, until } from '../lib/kit.mjs'

const t = await lab()
const { server } = t
let n = 0
const setup = async (port = 'imaps', o = {}) => {
  const me = `tr${++n}@example.test`
  const mail = (subject, more = {}) => server.deliver(letter({ to: me, subject, ...more }), me)
  /** 服务器上某个文件夹里有哪些主题；连打了删除标记的也算。 */
  const there = (folder) => server.admin(async (x) => { const box = await x.mailboxOpen(folder, { readOnly: true }).catch(() => null); const out = []; if (box?.exists) for await (const m of x.fetch('1:*', { envelope: true, flags: true })) out.push(m); return out }, me)
  const names = async (folder) => (await there(folder)).map((m) => m.envelope.subject).sort()
  await server.admin((x) => x.mailboxCreate('Trash').catch(() => {}), me)
  if (o.before) await o.before({ me, mail })
  const w = await t.worker(o)
  await w.call('settings.save', { every: 0 })
  const a = await t.account(w, { addr: me, imap: { host: 'localhost', port: server.ports[port], tls: 'direct' } })
  const mails = async (box = 'inbox') => { const out = []; for (const c of (await w.call('conversations', { box, account: a.id })).items) out.push(...(await w.call('conversation', { id: c.id })).items); return out }
  const id = async (subject, box) => (await mails(box)).find((m) => m.subject === subject)?.id
  const trash = async () => (await w.call('trash', { account: a.id })).items
  return { me, mail, there, names, w, a, mails, id, trash }
}
const two = async ({ mail }) => { await mail('要删的', { from: '王五 <wang@x.test>', text: '正文甲' }); await mail('留着的', { from: 'li@x.test' }) }

test('删一封：服务器上移到「已删除」，本机列表里没了；移回来原样还在', async () => {
  const s = await setup('imaps', { before: two })
  const id = await s.id('要删的')
  await s.w.call('mail.seen', { ids: [id], seen: true })
  assert.deepEqual(await s.w.call('mail.trash', { ids: [id] }), { done: 1, ids: [id], rest: null })
  assert.deepEqual([await s.names('INBOX'), await s.names('Trash')], [['留着的'], ['要删的']])
  assert.equal(await s.id('要删的'), undefined)
  const [it] = await s.trash()
  assert.deepEqual([it.id, it.box, it.from.addr, it.subject, it.snippet], [id, 'inbox', 'wang@x.test', '要删的', '正文甲'])
  await t.check(s.w, s.a.id)
  assert.equal((await s.trash()).length, 1, '收完信还记得')
  assert.equal((await s.w.call('mail.restore', { ids: [id] })).done, 1)
  assert.deepEqual([await s.names('INBOX'), await s.names('Trash')], [['留着的', '要删的'].sort(), []])
  const m = await until(async () => (await s.mails()).find((x) => x.subject === '要删的'), '重新出现')
  assert.deepEqual([m.text, m.unread], ['正文甲', false])
  assert.deepEqual(await s.trash(), [])
  assert.deepEqual((await s.w.call('mail.restore', { ids: [id] })).fail, { kind: 'not-found', side: 'imap', code: 'TRASH_GONE' })
  const log = s.w.logs.filter((l) => l.ev === 'trash.moved')
  assert.ok(log.length === 1 && log[0].count === 1 && log[0].ms >= 0 && !JSON.stringify(log).includes('要删的'))
})
test('「已发送」里有两份的一起移、一起回，只算一封', async () => {
  const id = '<twice@x>'
  const raw = (me) => letter({ from: me, to: 'li@x.test', subject: '我发的', id })
  const s = await setup('imaps', { before: async ({ me }) => { await server.admin(async (x) => { await x.append('Sent', raw(me), ['\\Seen']); await x.append('Sent', raw(me), ['\\Seen']) }, me) } })
  assert.equal((await s.w.call('mail.trash', { ids: [await s.id('我发的', 'sent')] })).done, 1)
  assert.deepEqual([await s.names('Sent'), (await s.names('Trash')).length, (await s.mails('sent')).length], [[], 2, 0])
  const [it, ...rest] = await s.trash()
  assert.deepEqual([it.box, rest.length], ['sent', 0])
  assert.equal((await s.w.call('mail.restore', { ids: [it.id] })).done, 1)
  assert.equal((await s.names('Sent')).length, 2)
})
test('没有「已删除」：不删、不乱建，说明白', async () => {
  const s = await setup('imaps', { before: two })
  await server.admin(async (x) => { for (const f of await x.list()) if (f.specialUse === '\\Trash' || /^trash$/i.test(f.name)) await x.mailboxDelete(f.path) }, s.me)
  const left = await server.admin((x) => x.list(), s.me)
  if (left.some((f) => f.specialUse === '\\Trash')) server.mean((line) => (/^LIST /.test(line) ? { reply: '* LIST () "/" INBOX\r\n* LIST (\\Sent) "/" Sent\r\nTAG OK done' } : undefined))
  const s2 = left.some((f) => f.specialUse === '\\Trash') ? await setup('mean', { before: two }) : s
  try {
    assert.deepEqual((await s2.w.call('mail.trash', { ids: [await s2.id('要删的')] })).fail, { kind: 'unsupported', side: 'imap', code: 'NO_TRASH' })
    assert.equal((await s2.names('INBOX')).length, 2)
    assert.ok(await s2.id('要删的'))
  } finally { server.mean() }
})
test('服务器不会单独移：拒绝；会单独清除的照移。两种都不连累别处标了删除的信', async () => {
  for (const [port, ok] of [['plain', false], ['noMove', true]]) {
    const s = await setup(port, { before: two })
    await server.admin(async (x) => { await x.mailboxOpen('INBOX'); const [uid] = await x.search({ subject: '留着的' }, { uid: true }); await x.messageFlagsAdd(String(uid), ['\\Deleted'], { uid: true }) }, s.me)
    const r = await s.w.call('mail.trash', { ids: [await s.id('要删的')] })
    if (ok) assert.equal((r).done, 1)
    else assert.equal(r.fail.code, 'NO_MOVE')
    assert.deepEqual([await s.names('INBOX'), await s.names('Trash')], ok ? [['留着的'], ['要删的']] : [['留着的', '要删的'].sort(), []], port)
  }
})
test('移完不说新编号的服务器：自己找到，照样移得回', async () => {
  const s = await setup('noMap', { before: two })
  // 「已删除」里先放一封抄了同一个编号的，不能认错
  const id = await s.id('要删的')
  const [src] = (await s.there('INBOX')).filter((m) => m.envelope.subject === '要删的')
  await server.admin((x) => x.append('Trash', letter({ from: 'bad@x.test', subject: '抄编号的', id: src.envelope.messageId })), s.me)
  assert.deepEqual(await s.w.call('mail.trash', { ids: [id] }), { done: 1, ids: [id], rest: null })
  assert.equal((await s.w.call('mail.restore', { ids: [id] })).done, 1)
  assert.deepEqual([await s.names('INBOX'), await s.names('Trash')], [['留着的', '要删的'].sort(), ['抄编号的']])
})
test('服务器拒绝移动：算失败，信还在原处，「已删除」里也不记', async () => {
  const s = await setup('mean', { before: two })
  const id = await s.id('要删的')
  server.mean((line) => (/^UID MOVE/.test(line) ? { reply: 'TAG NO [CANNOT] not allowed' } : undefined))
  try { assert.equal((await s.w.call('mail.trash', { ids: [id] })).fail.code, 'MOVE_REFUSED') } finally { server.mean() }
  assert.deepEqual([(await s.names('INBOX')).length, await s.trash()], [2, []])
  assert.equal(await s.id('要删的'), id)
  assert.ok(s.w.logs.some((l) => l.ev === 'trash.failed' && l.error))
})
test('刚移走后台就被杀：重开后对上账，找得到、移得回；移回时被杀也一样', async () => {
  const s = await setup('mean', { before: two })
  const id = await s.id('要删的')
  const killOn = (w) => server.mean((line) => { if (/^UID MOVE/.test(line)) w.child.kill('SIGKILL'); return undefined })
  const again = async (w) => { await w.exited; server.mean(); return t.worker({ home: w.home, vault: w.vault }) }
  killOn(s.w)
  void s.w.call('mail.trash', { ids: [id] }).catch(() => {})
  const w2 = await again(s.w)
  await until(async () => (await s.names('Trash')).length === 1, '服务器上移走了')
  await w2.call('check', {})
  const it = await until(async () => (await w2.call('trash', {})).items[0], '对上账')
  assert.equal(it.id, id)
  assert.ok(w2.logs.some((l) => l.ev === 'trash.settled' && l.moved === 1))
  killOn(w2)
  void w2.call('mail.restore', { ids: [id] }).catch(() => {})
  const w3 = await again(w2)
  await until(async () => (await s.names('INBOX')).length === 2, '服务器上移回了')
  await w3.call('check', {})
  await until(async () => (await w3.call('conversations', { box: 'inbox' })).items.some((c) => c.subject === '要删的'), '列表里有了')
  await until(async () => (await w3.call('trash', {})).items.length === 0, '不再算删掉的')
})
test('正在移的时候断网：自己重连接着办，不多移也不丢', async () => {
  const s = await setup('mean', { before: two })
  const id = await s.id('要删的') // 刚看过信，连接是热的
  let cut = 0
  server.mean((line) => { if (/^UID MOVE/.test(line) && cut++ === 0) setTimeout(() => server.dropAll(), 0); return undefined })
  try {
    const r = await s.w.call('mail.trash', { ids: [id] })
    assert.equal((r).done, 1)
  } finally { server.mean() }
  assert.deepEqual([await s.names('INBOX'), await s.names('Trash'), (await s.trash()).length], [['留着的'], ['要删的'], 1])
})
test('「已删除」被人清空了：说没有了，不再列出来', async () => {
  const s = await setup('imaps', { before: two })
  const id = await s.id('要删的')
  await s.w.call('mail.trash', { ids: [id] })
  await server.admin(async (x) => { await x.mailboxOpen('Trash'); await x.messageDelete('1:*') }, s.me)
  assert.equal((await s.w.call('mail.restore', { ids: [id] })).fail.code, 'TRASH_GONE')
  assert.deepEqual(await s.trash(), [])
})
test('同时点几次：只移一次，移回也是', async () => {
  const s = await setup('imaps', { before: two })
  const id = await s.id('要删的')
  const all = await Promise.all([1, 2, 3].map(() => s.w.call('mail.trash', { ids: [id] })))
  assert.ok(all.every((r) => !r.fail), JSON.stringify(all))
  assert.deepEqual([await s.names('INBOX'), await s.names('Trash')], [['留着的'], ['要删的']])
  const back = await Promise.all([1, 2, 3].map(() => s.w.call('mail.restore', { ids: [id] })))
  assert.ok(back.every((r) => !r.fail), JSON.stringify(back))
  assert.deepEqual([(await s.names('INBOX')).length, await s.names('Trash')], [2, []])
})
test('事件触发：交过的删了再移回，不再交一次；还没交的删了就不交，移回来才交', async () => {
  const s = await setup('imaps', { times: { minute: 1500 } })
  const orca = t.orca(s.w)
  await t.event(s.w, [s.a.id], { batch: { max: 1, waitMinutes: 1, perSenderHour: 20 } })
  await s.mail('交过的', { from: 'a@x.test' })
  await until(() => orca.sent().length === 1, '交到')
  const one = await s.id('交过的')
  await s.w.call('mail.trash', { ids: [one] })
  await s.w.call('mail.restore', { ids: [one] })
  await until(() => s.id('交过的'), '移回来了')
  await pause(800)
  assert.equal(orca.sent().length, 1)
  assert.ok(s.w.logs.some((l) => l.ev === 'gate.sifted' && l.restored === 1))
  await s.w.call('settings.save', { batch: { max: 20, waitMinutes: 2, perSenderHour: 20 } }) // 攒 3 秒
  await s.mail('没交的', { from: 'b@x.test' })
  const two = await until(() => s.id('没交的'), '收到')
  await s.w.call('mail.trash', { ids: [two] })
  await pause(3500)
  assert.equal(orca.sent().length, 1, '删掉的不该交')
  await s.w.call('mail.restore', { ids: [two] })
  await until(() => orca.sent().length === 2, '移回来以后交到')
  assert.ok(orca.sent()[1].body.includes('没交的'))
})
