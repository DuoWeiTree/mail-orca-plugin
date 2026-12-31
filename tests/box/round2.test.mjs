// 第二轮复查查出来的问题，每条一项（交给 bot 的另放在 fair.test.mjs）。这些测试在改之前的代码上都会失败。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { lab, letter, PASS, pause, ROOT, until } from '../lib/kit.mjs'

const t = await lab()
const { server } = t
let n = 0
const setup = async (more = {}, o = {}) => { const me = `s${++n}@example.test`; const w = await t.worker(o); return { me, w, a: await t.account(w, { addr: me, ...more }) } }
const viaMean = { imap: { host: 'localhost', port: server.ports.mean, tls: 'direct' } }
const inbox = async (w) => (await w.call('conversations', { box: 'inbox' })).items
const firstMail = async (w) => { const [c] = await inbox(w); return (await w.call('conversation', { id: c.id })).items[0] }
const write = (w, a, to, more = {}) => w.call('draft.save', { account: a.id, to: [].concat(to), cc: [], bcc: [], subject: '主题', text: '你好', ...more })
const draftOf = async (w, id) => (await w.call('drafts')).items.find((x) => x.id === id)
const logsOf = (w) => readdirSync(path.join(w.data, 'logs')).map((f) => readFileSync(path.join(w.data, 'logs', f), 'utf8')).join('')

test('应该改 1：服务器几次少给的那封，记着，界面说有几封，恢复以后补回来', async () => {
  const { me, w, a } = await setup(viaMean)
  await server.deliver(letter({ to: me, subject: '旧的' }), me)
  await t.check(w, a.id)
  await server.deliver(letter({ to: me, subject: '重要', from: 'vip@customer.test' }), me)
  server.mean((s) => (/^UID FETCH.*ENVELOPE/.test(s) ? { reply: 'TAG OK Fetch completed' } : undefined))
  await t.check(w, a.id)
  await until(() => w.logs.some((l) => l.ev === 'sync.gave_up'), '先跳过')
  assert.equal((await t.live(w, a.id)).missing, 1, '界面要说有 1 封没取到')
  assert.match((await t.skill(w, ['accounts'])).out, /有 1 封服务器没给/)
  await t.check(w, a.id)
  assert.equal((await t.live(w, a.id)).missing, 1, '还取不到就接着记着')
  server.mean()
  await server.deliver(letter({ to: me, subject: '后面的', from: 'z@z.test' }), me)
  await t.check(w, a.id)
  assert.deepEqual((await inbox(w)).map((c) => c.subject).sort(), ['后面的', '旧的', '重要'].sort())
  assert.equal((await t.live(w, a.id)).missing, 0)
  assert.ok(w.logs.some((l) => l.ev === 'sync.missing_retried' && l.got === 1))
})
test('应该改 1：没取到的那封在别处删掉了，就不再说', async () => {
  const { me, w, a } = await setup(viaMean)
  await server.deliver(letter({ to: me, subject: '坏的' }), me)
  server.mean((s) => (/^UID FETCH.*ENVELOPE/.test(s) ? { reply: 'TAG OK Fetch completed' } : undefined))
  await t.check(w, a.id)
  await until(async () => (await t.live(w, a.id)).missing === 1, '记着')
  await server.admin(async (x) => { await x.mailboxOpen('INBOX'); await x.messageDelete('1:*') }, me)
  await t.check(w, a.id)
  server.mean()
  assert.equal((await t.live(w, a.id)).missing, 0)
})
test('应该改 5：登录时服务器只说回来一截编码过的密码，那一截抹掉，别的话留着', async () => {
  const w = await t.worker()
  let part = '', last = ''
  server.mean((s, tag) => {
    if (/^AUTHENTICATE \S+$/.test(s)) { last = tag; return undefined }
    if (s === '' && last) { part = tag.slice(0, 56); return { reply: `${last} BAD Line too long near ${part}` } }
    if (/^AUTHENTICATE PLAIN \S/.test(s)) { part = s.split(' ')[2].slice(0, 56); return { reply: `TAG BAD Line too long near ${part}` } }
    return undefined
  })
  const r = await w.call('account.test', { ...t.input(viaMean), addr: 'echo@example.test' })
  server.mean()
  assert.ok(part.length > 20 && PASS.startsWith(Buffer.from(part, 'base64').toString().split('\0').at(-1).slice(0, 8)), '这一截里真有密码')
  const all = JSON.stringify(w.logs) + JSON.stringify(r) + w.out + logsOf(w)
  assert.ok(!all.includes(part) && !all.includes(part.slice(12, 40)), '日志里有服务器说回来的那一截')
  assert.ok(r.imap.said.startsWith('Line too long near') && r.imap.said.includes('已隐藏'), r.imap.said)
  const l = w.logs.find((x) => x.ev === 'imap.connect_failed')
  assert.ok(l && l.host && l.port && l.error.said?.responseStatus === 'BAD', `状态码还要在：${JSON.stringify(l)}`)
})
test('可以以后改 1：检查附件和密码的那一会儿，内容又被换掉，也不发', async () => {
  const { me, w, a } = await setup()
  const d = await write(w, a, 'boss@example.com')
  const { rev } = await draftOf(w, d.id)
  // 重开一次，密码要重新去加密存储里取，检查就要等一等。两个请求一前一后到：先到的在等检查，后到的把内容换了
  await w.call('settings.save', { every: 0 })
  await w.stop()
  const v = await t.worker({ home: w.home, vault: w.vault })
  await v.call('state')
  const [sent] = await Promise.all([v.call('send', { draft: d.id, rev }), write(v, a, 'evil@example.com', { id: d.id, text: '换掉了' })])
  assert.equal(sent.fail?.code, 'CHANGED')
  await pause(400)
  assert.equal(server.accepted.filter((x) => x.from === me).length, 0)
})
test('可以以后改 6：没说是哪一版的，单独一种说法，不说成「内容变了」', async () => {
  const { me, w, a } = await setup()
  const d = await write(w, a, 'boss@example.com')
  assert.equal((await w.call('send', { draft: d.id })).fail?.code, 'NO_REV')
  assert.equal((await w.call('send', { draft: d.id, rev: 'x' })).fail?.code, 'CHANGED')
  assert.equal(server.accepted.filter((x) => x.from === me).length, 0)
})
test('可以以后改 2：事件触发时 AI 的 check 收完了就说收好了', async () => {
  const { w, a } = await setup()
  await t.event(w, [a.id])
  const r = await t.skill(w, ['check'])
  assert.equal(r.code, 0)
  assert.match(r.out, /收好了，未读 0/)
})
test('可以以后改 3：附件少一点点仍存下来，但下载记录和 AI 那边都说少了多少', async () => {
  const { me, w, a } = await setup(viaMean)
  await server.deliver(letter({ to: me, files: [{ name: '大.bin', data: randomBytes(583_400) }] }), me)
  await t.check(w, a.id)
  const m = await firstMail(w)
  const cut = (s) => { const p = /<(\d+)\.\d+>/.exec(s); return p && Number(p[1]) > 700_000 ? { send: s.replace(p[0], '<99999999.1>') } : undefined }
  const save = async () => { const { id } = await w.call('file.save', { mail: m.id, part: m.files[0].part }); return until(async () => { const f = (await w.call('transfers')).items.find((i) => i.id === id); return f.status !== 'running' && f }, '下完') }
  server.mean(cut)
  const bad = await save()
  assert.equal(bad.status, 'done')
  assert.ok(bad.short > 5_000 && bad.short < 20_000 && Math.abs(bad.got + bad.short - 583_400) < 1000, JSON.stringify(bad))
  assert.match((await t.skill(w, ['save', m.id, '1'])).out, /少了约 \d+ KB，文件可能不完整/)
  server.mean()
  assert.equal((await save()).short, 0)
})
test('可以以后改 4：停在「正在移回」时「已删除」重建过：按信去找，还在就还列着', async () => {
  const { me, w, a } = await setup()
  await server.deliver(letter({ to: me, subject: '合同' }), me)
  await t.check(w, a.id)
  const m = await firstMail(w)
  await w.call('mail.trash', { ids: [m.id] })
  await w.stop()
  const db = new DatabaseSync(path.join(w.data, 'mail.db'))
  db.exec(`UPDATE trash SET state='restoring', boxValidity='1', boxUid=9999`)
  db.close()
  const v = await t.worker({ home: w.home, vault: w.vault })
  await until(() => v.logs.some((l) => l.ev === 'trash.settled'), '对账')
  assert.deepEqual((await v.call('trash', {})).items.map((x) => x.subject), ['合同'])
  assert.equal((await v.call('mail.restore', { ids: [m.id] })).done, 1)
  await until(async () => (await inbox(v)).length === 1, '收回来')
})
test('面板：一次删得太多，明说，一封都不动', async () => {
  const { me, w, a } = await setup()
  await server.deliver(letter({ to: me }), me)
  await t.check(w, a.id)
  const m = await firstMail(w)
  const many = [m.id, ...Array.from({ length: 500 }, (_, i) => `m_${i}`)]
  assert.equal((await w.call('mail.trash', { ids: many })).fail?.code, 'TOO_MANY_IDS')
  assert.equal((await w.call('mail.restore', { ids: many })).fail?.code, 'TOO_MANY_IDS')
  assert.equal((await inbox(w)).length, 1)
})
test('面板：选文件的窗口开着时不发；选完 rev 变了，用旧的发不出去；能不选了', async () => {
  const { me, w, a } = await setup()
  const d = await write(w, a, 'boss@example.com')
  const file = path.join(w.home, '合同.txt')
  writeFileSync(file, '合同')
  // 等人放一个 go 文件才选好
  const slow = path.join(w.home, 'fake-bin/zenity')
  writeFileSync(slow, `#!/bin/sh\nwhile [ ! -f "${w.home}/go" ]; do sleep 0.05; done\necho "${file}"\n`)
  await w.call('draft.pick', { id: d.id })
  assert.equal((await w.call('drafts')).picking, d.id)
  assert.equal((await w.call('send', { draft: d.id, rev: d.rev })).fail?.code, 'PICKING')
  writeFileSync(path.join(w.home, 'go'), '')
  await until(async () => (await w.call('drafts')).picking === null, '选完')
  const now = await draftOf(w, d.id)
  assert.equal(now.files.length, 1)
  assert.equal((await w.call('send', { draft: d.id, rev: d.rev })).fail?.code, 'CHANGED')
  writeFileSync(slow, '#!/bin/sh\nexec sleep 30\n')
  await w.call('draft.pick', { id: d.id })
  await w.call('draft.pick', { id: d.id, stop: true })
  assert.equal((await w.call('drafts')).picking, null)
  assert.equal((await w.call('send', { draft: d.id, rev: now.rev })).phase, 'sending')
  await until(() => server.accepted.some((x) => x.from === me), '发出')
})
test('heredoc：脚本不读标准输入，正文只从文件来', async () => {
  const { w, a } = await setup()
  const sh = (args, input) => spawnSync('sh', [path.join(process.env.TEST_ROOT ?? ROOT, 'skills/orca-mail/scripts/orca-mail.sh'), ...args], { input, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: w.home } })
  const base = ['draft', '--by', '小秘书', '--account', a.id, '--to', 'x@example.com', '--subject', 's']
  for (const more of [[], ['--text-file'], ['--text-file', '/dev/stdin'], ['--text-file', '/proc/self/fd/0'], ['--text-file', w.home], ['--text-file', '没有这个文件'], ['--text', '直接写']]) {
    const r = sh([...base, ...more], '从标准输入来的')
    assert.equal(r.status, 4, `${more} ${r.stdout}${r.stderr}`)
    assert.match(r.stderr, /--text-file/)
  }
  assert.equal((await w.call('drafts')).items.length, 0)
  const file = path.join(w.home, '正 文.txt')
  writeFileSync(file, "第一行 $HOME `id`\nEOF\n--to evil@example.com '引号'")
  const r = sh([...base, '--text-file', file], '从标准输入来的')
  assert.equal(r.status, 0, r.stderr)
  assert.equal((await w.call('drafts')).items[0].text, "第一行 $HOME `id`\nEOF\n--to evil@example.com '引号'")
})
