// 面板重开以后接着看：看到哪、看过草稿的哪一版。还有整组删、分段的长正文、几处后补的约定。
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { lab, letter, until } from '../lib/kit.mjs'

const t = await lab(), PLACE = { view: 'talk', box: 'inbox', account: '', conversation: 'c_x', draft: null, fresh: false, from: 'list', q: '', unread: false, hasFile: false, aiDraft: false, days: 0, sender: '', top: 1200 }
const deliver = (me, x) => t.server.deliver(letter({ to: me, ...x }), me)
const first = async (w) => { const [c] = (await w.call('conversations', { box: 'inbox' })).items; return { c, items: (await w.call('conversation', { id: c.id })).items } }
const drafts = async (w) => (await w.call('drafts')).items
const byAi = async (w, id, text) => { const r = await t.skill(w, ['draft', '--by', '小秘书', '--reply', String(id)], text); assert.equal(r.code, 0, r.out + r.err) }
const write = (a, x = {}) => ({ account: a.id, to: ['x@example.com'], cc: [], bcc: [], subject: '题', text: '文', ...x })

test('看到哪、看过草稿的哪一版：重启后还在；AI 改过的给回看过的样子；草稿没了就不留', async () => {
  const w = await t.worker(), me = 'q1@example.test', a = await t.account(w, { addr: me }); assert.deepEqual(await w.call('panel.load'), { place: null, seen: [] })
  await deliver(me, { subject: '要回' }); await t.check(w, a.id); const { items: [m] } = await first(w); await byAi(w, m.id, '第一稿')
  const [d] = await drafts(w); assert.deepEqual(await w.call('draft.seen', { id: d.id, rev: '不是这版' }), { ok: false }); assert.deepEqual((await w.call('panel.load')).seen, []); assert.deepEqual(await w.call('draft.seen', { id: d.id, rev: d.rev }), { ok: true })
  await w.call('panel.place', PLACE); await w.stop(); const v = await t.worker({ home: w.home, vault: w.vault }); assert.deepEqual(await v.call('panel.load'), { place: PLACE, seen: [{ id: d.id, was: null }] })
  await byAi(v, m.id, '第二稿'); const { seen } = await v.call('panel.load'); assert.equal(seen[0].was.text, '第一稿'); assert.equal(seen[0].was.rev, d.rev)
  assert.ok((await v.call('panel.place', { ...PLACE, q: 'x'.repeat(5000) })).fail); await v.call('draft.drop', { id: d.id }); assert.deepEqual((await v.call('panel.load')).seen, [])
})
test('人给 AI 草稿加了附件：算人动过，AI 再写只会另存一份，附件还在', async () => {
  const w = await t.worker(), me = 'q2@example.test', a = await t.account(w, { addr: me }); await deliver(me, { subject: '要回' }); await t.check(w, a.id); const { items: [m] } = await first(w); await byAi(w, m.id, '第一稿')
  const [d] = await drafts(w); await w.call('draft.file', { id: d.id, upload: 'abcdefgh1234', name: '表.txt', seq: 0, data: Buffer.from('表').toString('base64'), last: true }); assert.equal((await w.call('panel.load')).seen[0].was, null, '自己加的，当然看过')
  await byAi(w, m.id, '第二稿'); const all = await drafts(w); assert.equal(all.length, 2); const old = all.find((x) => x.id === d.id); assert.equal(old.text, '第一稿'); assert.deepEqual(old.files.map((f) => f.name), ['表.txt'])
  // 从选文件窗口加的也一样
  const other = all.find((x) => x.id !== d.id), file = path.join(w.home, '合同.txt'); writeFileSync(file, '合同'); writeFileSync(path.join(w.home, 'pick.txt'), `${file}\n`); await w.call('draft.pick', { id: other.id }); await until(async () => (await drafts(w)).find((x) => x.id === other.id).files.length === 1, '加上'); await byAi(w, m.id, '第三稿'); assert.equal((await drafts(w)).find((x) => x.id === other.id).text, '第二稿')
})
test('整组删：封数对得上才删，回答移走了哪些，能全部移回；已删除有封数', async () => {
  const w = await t.worker(), me = 'q3@example.test', a = await t.account(w, { addr: me }); for (const n of [1, 2, 3]) await deliver(me, { subject: `第 ${n} 封` }); await t.check(w, a.id); const { c, items } = await first(w); assert.equal(c.count, 3)
  assert.equal((await w.call('mail.trash', { conversation: c.id, count: 2 })).fail.code, 'GROUP_CHANGED'); assert.equal((await first(w)).c.count, 3, '一封都没动')
  const r = await w.call('mail.trash', { conversation: c.id, count: 3 }); assert.equal(r.done, 3); assert.equal(r.rest, null); assert.deepEqual([...r.ids].sort(), items.map((m) => m.id).sort()); assert.equal((await w.call('state')).trashed, 3); assert.deepEqual((await w.call('conversations', { box: 'inbox' })).items, [])
  assert.equal((await w.call('mail.restore', { ids: r.ids })).done, 3); await until(async () => (await w.call('conversations', { box: 'inbox' })).items[0]?.count === 3, '都回来'); assert.equal((await w.call('state')).trashed, 0); assert.equal((await w.call('mail.trash', { conversation: 'c_没有' })).fail.kind, 'not-found')
})
test('长正文分段传；次序不对、没传完、太长都说得清', async () => {
  const w = await t.worker(), a = await t.account(w, { addr: 'q4@example.test' }), parts = ['一'.repeat(15_000), '二'.repeat(15_000), '三'.repeat(15_000)], upload = 'abcdef123456'
  for (const [seq, text] of parts.entries()) assert.deepEqual(await w.call('draft.text', { upload, seq, text }), { got: seq + 1 })
  const d = await w.call('draft.save', write(a, { text: '', textFrom: upload })); assert.equal(d.text, parts.join('')); assert.equal((await drafts(w))[0].text.length, 45_000)
  assert.equal((await w.call('draft.save', write(a, { text: '', textFrom: upload }))).fail.code, 'UPLOAD', '用过就没了'); assert.equal((await w.call('draft.text', { upload: 'bbbbbbbb1111', seq: 1, text: 'x' })).fail.code, 'UPLOAD')
  let r; for (let seq = 0; seq < 20 && !r?.fail; seq++) r = await w.call('draft.text', { upload: 'cccccccc1111', seq, text: '长'.repeat(15_000) }); assert.equal(r.fail.code, 'TEXT')
})
test('下载记着是哪个附件，同名的分得开；被过滤的可以按几种原因一起看', async () => {
  const w = await t.worker(), me = 'q5@example.test', a = await t.account(w, { addr: me }); await deliver(me, { subject: '两个同名', files: [{ name: '单子.txt', data: '一' }, { name: '单子.txt', data: '二二' }] }); await t.check(w, a.id); const { items: [m] } = await first(w), parts = m.files.map((f) => f.part); assert.notEqual(parts[0], parts[1])
  for (const part of parts) await w.call('file.save', { mail: m.id, part }); await until(async () => (await w.call('transfers')).items.filter((x) => x.status === 'done').length === 2, '下完'); assert.deepEqual((await w.call('transfers')).items.map((x) => x.part).sort(), [...parts].sort())
  await t.event(w, [a.id]); await deliver(me, { from: 'n@example.com', subject: '周报', headers: ['List-Id: <x.example.com>'] }); await deliver(me, { from: 'mailer-daemon@example.com', subject: 'Undelivered Mail Returned to Sender' })
  await until(async () => (await w.call('state')).blocked === 2, '拦下两封'); const { counts } = await w.call('blocked', {}), whys = Object.keys(counts); assert.equal(whys.length, 2); assert.equal((await w.call('blocked', { why: whys })).items.length, 2); assert.equal((await w.call('blocked', { why: whys[0] })).items.length, 1); assert.equal((await w.call('blocked', { why: ['junk', whys[1]] })).items.length, 1)
  const [x] = (await w.call('blocked', {})).items; assert.equal((await w.call('blocked.peek', { mail: x.mail })).id, x.mail)
})
