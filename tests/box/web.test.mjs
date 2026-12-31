// 本机网页的服务端：谁能进来、进来能做什么、什么时候关。浏览器里的样子在 ui 和 ui-real 里测。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, readlinkSync as readlink, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import http from 'node:http'
import path from 'node:path'
import { test } from 'node:test'
import { ownerOf } from '../../src/worker/web/peer.ts'
import { findSecret, lab, letter, PASS, pause, until } from '../lib/kit.mjs'
import { ask, login, open, post } from '../lib/web.mjs'

const t = await lab()
const refused = (w, why) => w.logs.filter((l) => l.ev === 'web.refused' && l.why === why)
const dead = async (s) => { const e = await ask(s.base).then(() => null, (x) => x); return e?.code === 'ECONNREFUSED' }

test('没开网页就没有端口；开了只听本机，端口和路径都是随机的', async () => {
  const w = await t.worker(), listens = () => {
    const inodes = new Set(readdirSync(`/proc/${w.child.pid}/fd`).flatMap((f) => { try { return /socket:\[(\d+)\]/.exec(String(readlink(`/proc/${w.child.pid}/fd/${f}`)))?.[1] ?? [] } catch { return [] } }))
    return ['tcp', 'tcp6'].flatMap((f) => readFileSync(`/proc/${w.child.pid}/net/${f}`, 'utf8').split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((c) => c[3] === '0A' && inodes.has(c[9])).map((c) => c[1]))
  }
  await until(() => w.logs.some((l) => l.ev === 'agent.listening'), '命令行用的那个口先开好')
  const before = listens(); const a = await open(w), now = listens().filter((x) => !before.includes(x))
  assert.equal(now.length, 1, now.join('、')); assert.match(now[0], /^0100007F:/, '只听 127.0.0.1')
  const v = await t.worker(), b = await open(v); assert.notEqual(a.base.slice(a.origin.length), b.base.slice(b.origin.length)); assert.match(a.base, /\/[0-9a-f]{32}\/$/)
})
test('没有钥匙、钥匙不对、Host 不对、别的网页来的、路径不对：都不行，都有日志', async () => {
  const w = await t.worker(), s = await open(w)
  for (const [name, r, status, why] of [
    ['没有口令', await post(s, 'api/state'), 401, 'pass'],
    ['口令是猜的', await post(s, 'api/state', {}, { pass: 'x'.repeat(43) }), 401, 'pass'],
    ['钥匙是猜的', await post(s, 'login', { key: 'x'.repeat(43) }), 401, 'key'],
    ['没有钥匙', await post(s, 'login', {}), 401, 'key'],
    ['DNS 重绑定：名字是别人的', await ask(s.base, { host: `evil.example:${s.host.split(':')[1]}` }), 403, 'host'],
    ['localhost 也不行', await ask(s.base, { host: `localhost:${s.host.split(':')[1]}` }), 403, 'host'],
    ['Origin 是别人的', await post(s, 'login', { key: s.key }, { headers: { origin: 'https://evil.example' } }), 403, 'origin'],
    ['Origin 是本机别的端口', await post(s, 'login', { key: s.key }, { headers: { origin: 'http://127.0.0.1:1' } }), 403, 'origin'],
    ['隔离框里发的，Origin 是 null', await post(s, 'login', { key: s.key }, { headers: { origin: 'null' } }), 403, 'origin'],
    ['没有 Origin', await ask(`${s.base}login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: s.key }) }), 403, 'origin'],
    ['别的网页拿脚本标签来取', await ask(`${s.base}web.js`, { headers: { 'sec-fetch-site': 'cross-site' } }), 403, 'cross-site'],
    ['本机别的端口的网页来取', await ask(`${s.base}web.js`, { headers: { 'sec-fetch-site': 'same-site' } }), 403, 'cross-site'],
    ['表单能发的那种类型', await post(s, 'login', { key: s.key }, { headers: { 'content-type': 'text/plain' } }), 415, 'type'],
    ['没有前面那段随机的字', await ask(`${s.origin}/`), 404, 'path'],
    ['想取别的文件', await ask(`${s.base}..%2f..%2fworker.ts`), 404, 'file'],
    ['想取看原样的文件', await ask(`${s.base}mail.html`), 404, 'file'],
    ['别的动作', await ask(s.base, { method: 'PUT' }), 405, 'method']
  ]) { assert.equal(r.status, status, name); assert.equal(r.v.why, why, name); assert.equal(r.headers['access-control-allow-origin'], undefined, name); await until(() => refused(w, why).length > 0, `${name} 的日志`) }
  assert.ok(refused(w, 'key')[0].from.startsWith('127.0.0.1:'), '记得住是谁')
  assert.ok(await login(s), '上面那些都没把真钥匙用掉')
})
test('钥匙只能用一次：第二次来，两边都作废，日志里说得明白', async () => {
  const w = await t.worker(), s = await open(w), pass = await login(s); assert.equal((await post(s, 'api/state', {}, { pass })).status, 200)
  const again = await post(s, 'login', { key: s.key }); assert.deepEqual([again.status, again.v.why], [401, 'key-used']); assert.equal((await post(s, 'api/state', {}, { pass })).status, 401, '先登进去的那个也不能用了')
  const l = await until(() => w.logs.find((x) => x.ev === 'web.key_reused'), '日志'); assert.equal(l.revoked, true)
})
test('过期：钥匙没人用、口令没动静、用完离开，都会关掉端口；定时问的 state 不算动静', async () => {
  const w = await t.worker({ times: { webKey: 300, webIdle: 1200, webLinger: 1500 } })
  // 钥匙 300 毫秒过期，端口再留 1500 毫秒：等 700 毫秒去问，前后都有几百毫秒余量，机器忙也不会正好撞上关端口
  const a = await open(w); await pause(700); assert.equal((await post(a, 'login', { key: a.key })).v.why, 'key'); await until(() => dead(a), '没人用就关', 8000)
  const b = await open(w); assert.notEqual(a.host + a.base, b.host + b.base); const pass = await login(b); let r
  const start = Date.now(); while ((r = await post(b, 'api/state', {}, { pass }).catch(() => null))?.status === 200) { await pause(60); assert.ok(Date.now() - start < 9000) } assert.ok(Date.now() - start > 700); await until(() => dead(b), '没动静就关', 8000)
  const c = await open(w), p = await login(c); assert.equal((await post(c, 'bye', {}, { pass: p })).status, 200); assert.equal((await post(c, 'api/state', {}, { pass: p }).catch(() => ({ status: 401 }))).status, 401); await until(() => dead(c), '离开就关', 8000)
  assert.ok(w.logs.some((l) => l.ev === 'web.key_expired') && w.logs.some((l) => l.ev === 'web.pass_expired') && w.logs.some((l) => l.ev === 'web.left') && w.logs.filter((l) => l.ev === 'web.closed').length === 3)
})
test('拿到设置页的口令，也发不了信、删不了信、看不了别的信、读不出密码', async () => {
  const w = await t.worker(), a = await t.account(w, { addr: 'w1@example.test' }), s = await open(w), pass = await login(s)
  await t.server.deliver(letter({ to: 'w1@example.test', subject: '私事' }), 'w1@example.test'); await t.check(w, a.id); const [c] = (await w.call('conversations', { box: 'inbox' })).items, m = (await w.call('conversation', { id: c.id })).items[0]
  const d = await w.call('draft.save', { account: a.id, to: ['x@example.com'], cc: [], bcc: [], subject: '草稿', text: '好' })
  const calls = [...readFileSync(path.join(import.meta.dirname, '../../src/protocol.ts'), 'utf8').split('export type Calls = {')[1].matchAll(/^ {2}'([\w.]+)':/gm)].map((x) => x[1]), ok = ['state', 'bots', 'account.guess', 'account.test', 'account.save', 'account.remove', 'account.folders', 'settings.save', 'blocked', 'blocked.pass', 'blocked.peek', 'wipe', 'ui.version', 'ui.error']
  for (const name of [...calls.filter((x) => !ok.includes(x)), 'nothing', '__proto__', 'constructor']) { const r = await post(s, `api/${name}`, { id: m.id, ids: [m.id], mail: m.id, draft: d.id, rev: d.rev, conversation: c.id }, { pass }); assert.deepEqual([r.status, r.v.why], [403, 'not-allowed'], name) }
  assert.equal((await w.call('drafts')).items.length, 1); assert.equal((await w.call('state')).trashed, 0)
  assert.equal((await post(s, 'api/blocked.peek', { mail: m.id }, { pass })).v.fail.kind, 'not-found', '不在被过滤的里面，看不了')
  for (const name of ['state', 'account.folders', 'blocked', 'bots']) { const r = await post(s, `api/${name}`, { id: a.id }, { pass }); assert.equal(r.status, 200, name); assert.ok(!findSecret(JSON.stringify(r)), name) }
  const saved = await post(s, 'api/account.save', { ...t.input({ addr: 'w1@example.test' }), id: a.id }, { pass }); assert.ok(!saved.v.fail, JSON.stringify(saved.v)); assert.ok(!findSecret(JSON.stringify(saved)))
  const broken = await post(s, 'api/account.save', `{"password":"${PASS}",`, { pass }); assert.equal(broken.status, 400); assert.ok(!findSecret(JSON.stringify(broken)))
  assert.equal((await post(s, 'api/state', `"${'x'.repeat(70_000)}"`, { pass })).status, 413)
})
test('看原样：另开一个端口，只能看打开的那一封；两边的口令不通用；图片按 cid 给', async () => {
  const w = await t.worker(), me = 'w2@example.test', a = await t.account(w, { addr: me }), png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
  const raw = (subject) => [`From: a@example.com`, `To: ${me}`, `Subject: ${subject}`, `Message-ID: <${subject}@example.com>`, `Date: ${new Date().toUTCString()}`, 'MIME-Version: 1.0', 'Content-Type: multipart/related; boundary=r', '', '--r', 'Content-Type: text/html; charset=utf-8', '', '<p>hello<img src="cid:logo@x"></p><script>1</script>', '--r', 'Content-Type: image/png', 'Content-Transfer-Encoding: base64', 'Content-ID: <logo@x>', '', png, '--r', 'Content-Type: image/svg+xml', 'Content-ID: <bad@x>', '', '<svg onload="1"/>', '--r--', ''].join('\r\n')
  await t.server.deliver(raw('one'), me); await t.server.deliver(raw('two'), me); await t.check(w, a.id); const ids = []; for (const c of (await w.call('conversations', { box: 'inbox' })).items) for (const m of (await w.call('conversation', { id: c.id })).items) ids.push(m.id); assert.equal(ids.length, 2)
  const set = await open(w), s = await open(w, { page: 'mailbox', mail: ids[0] }); assert.notEqual(s.host, set.host); assert.equal(s.mail, ids[0])
  const page = await ask(`${s.base}mail.html`); assert.match(page.headers['content-security-policy'], /script-src 'self'/); assert.doesNotMatch(page.headers['content-security-policy'], /script-src[^;]*unsafe/); assert.equal(page.headers['x-frame-options'], 'DENY'); assert.equal(page.headers['x-dns-prefetch-control'], 'off'); assert.equal(page.headers['cache-control'], 'no-store')
  const pass = await login(s), r = await post(s, 'api/mail.html', { id: ids[0] }, { pass }); assert.match(r.v.html, /hello/); assert.deepEqual(Object.keys(r.v.images), ['logo@x']); assert.equal(r.v.images['logo@x'], `data:image/png;base64,${png}`); assert.equal(r.v.cut, false)
  for (const name of ['mail.html', 'mail.full']) assert.equal((await post(s, `api/${name}`, { id: ids[1] }, { pass })).v.why, 'other-mail')
  for (const name of ['state', 'account.remove', 'settings.save', 'wipe', 'send']) assert.equal((await post(s, `api/${name}`, { id: a.id, confirm: true }, { pass })).v.why, 'not-allowed', name)
  assert.equal((await post(set, 'api/state', {}, { pass })).status, 401, '看原样的口令到设置页那边不认'); assert.equal((await post(set, 'login', { key: s.key })).status, 401)
  assert.equal((await w.call('web.open', { page: 'mailbox', mail: 'm_没有' })).fail.kind, 'not-found')
})
test('钥匙和口令不进日志和本机文件；停用就关；清除所有数据也关', async () => {
  const w = await t.worker(), s = await open(w), pass = await login(s), u = await open(w)
  await post(s, `api/${pass}`, {}, { pass }); await post(s, 'api/ui.error', { where: 'settings', what: `出错 ${u.key} ${pass}` }, { pass }); await until(() => w.logs.some((l) => l.ev === 'ui.error'), '记下界面的错')
  const files = (d) => readdirSync(d, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(path.join(d, f.name)) : [path.join(d, f.name)])), all = JSON.stringify(w.logs) + w.out + files(w.data).filter((f) => existsSync(f) && !f.endsWith('.sock')).map((f) => { try { return readFileSync(f, 'latin1') } catch (e) { if (e.code === 'ENXIO') return ''; throw e } }).join('')
  for (const x of [s.key, u.key, pass]) assert.ok(!all.includes(x))
  await w.stop(); assert.ok(await dead(s)); assert.ok(w.logs.some((l) => l.ev === 'web.closed' && l.why === '插件停下'), '是停用时主动关的，不是进程没了才关的')
})
test('浏览器打不开：把网址给面板，记下原因', async () => {
  const w = await t.worker(); writeFileSync(path.join(w.home, 'no-browser'), '')
  const r = await w.call('web.open', { page: 'filter' }); assert.equal(r.opened, false); assert.match(r.url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/#key=[\w-]{43}&page=filter$/)
  const l = await until(() => w.logs.find((x) => x.ev === 'web.open_failed'), '日志'); assert.ok(l.code); assert.ok(!JSON.stringify(w.logs).includes(new URL(r.url).hash.slice(5, 30)))
  rmSync(path.join(w.home, 'no-browser')); await open(w)
})
test('状态栏那一项：问清插件全名，请 Orca 打开面板；打不开说怎么办', async () => {
  const w = await t.worker(), o = t.orca(w); await w.command('open'); assert.deepEqual(o.calls('plugin open').map((c) => c.args.slice(2, 5)), [['local.mail', '--panel', 'mail']])
  o.fail({ 'plugin open': { code: 'no_workspace', message: 'no workspace' } }); assert.match(await w.command('open'), /先点开左边/); assert.ok(w.logs.some((l) => l.ev === 'panel.open_failed'))
  // 真的 Orca 1.4.327 回的是这样，而且从状态栏点时它不显示我们的回答
  const v = await t.worker({ times: { hint: 1500 } }), q = t.orca(v); q.fail({ 'plugin open': { code: 'invalid_argument', message: 'Orca shows plugin panels and editors beside an open workspace, and none is showing or could be selected.' } }); assert.match(await v.command('open'), /先点开左边/)
  await until(() => v.bars.at(-1)?.text === '先打开一个项目', '状态栏上说出来'); assert.match(v.logs.find((l) => l.ev === 'panel.open_failed').said, /open workspace/); await until(() => v.bars.at(-1)?.text === '', '过一会儿换回来', 5000)
})
test('不成样子的请求、CONNECT：也有日志，写着从哪来；真钥匙没被用掉', async () => {
  const w = await t.worker(), s = await open(w), port = Number(s.host.split(':')[1])
  const raw = (text) => new Promise((ok) => { const x = net.connect(port, '127.0.0.1'); let o = ''; x.on('data', (d) => { o += d }); x.on('error', () => ok(o)); x.on('close', () => ok(o)); x.write(text); setTimeout(() => x.destroy(), 1500) })
  assert.doesNotMatch(await raw('\x16\x03\x01 garbage\r\n\r\n'), /200/); await until(() => refused(w, 'bad-request').length > 0, '坏请求的日志'); assert.match(refused(w, 'bad-request')[0].from, /^127\.0\.0\.1:\d+$/)
  assert.doesNotMatch(await raw(`CONNECT 127.0.0.1:1 HTTP/1.1\r\nHost: ${s.host}\r\n\r\n`), / 200/); await until(() => refused(w, 'connect').length > 0, 'CONNECT 的日志'); assert.equal(refused(w, 'connect')[0].host, '127.0.0.1:1')
  assert.ok(await login(s))
})
test('被拒得太多：只逐条记 30 条，关端口时补记剩下的总数', async () => {
  const w = await t.worker(), s = await open(w); await until(() => new Date().getSeconds() < 55, '避开换分钟的时候', 8000); for (let i = 0; i < 45; i++) await post(s, 'api/state')
  await w.stop(); assert.equal(refused(w, 'pass').length, 30); assert.deepEqual(w.logs.filter((l) => l.ev === 'web.refused_more').map((l) => l.count), [15])
})
test('别的系统用户抢到钥匙：不认，也不算用过', { skip: process.platform !== 'linux' }, async () => {
  const w = await t.worker(), s = await open(w)
  const code = `const r=require('http').request({host:'127.0.0.1',port:${s.host.split(':')[1]},path:'${new URL(s.base).pathname}login',method:'POST',headers:{origin:'${s.origin}','content-type':'application/json'}},(x)=>{let o='';x.on('data',(d)=>o+=d).on('end',()=>console.log(x.statusCode+o))});r.end(JSON.stringify({key:'${s.key}'}))`
  const libs = [...execFileSync('ldd', [process.execPath], { encoding: 'utf8' }).matchAll(/(libatomic\S*) => (\S+)/g)].flatMap((m) => ['-v', `${m[2]}:/lib/x86_64-linux-gnu/${m[1]}:ro`])
  const got = execFileSync('docker', ['run', '--rm', '--name', `mail-orca-test-${process.pid}-other`, '--network', 'host', '--user', '12345', '-v', `${process.execPath}:/node:ro`, ...libs, '--entrypoint', '/node', 'dovecot/dovecot:latest', '-e', code], { encoding: 'utf8' })
  assert.match(got, /^403\{"why":"other-user"\}/); assert.equal((await until(() => refused(w, 'other-user')[0], '日志')).uid, 12345); assert.ok(await login(s), '本人的照样能用'); assert.ok(!w.logs.some((l) => l.ev === 'web.peer_unknown'))
})
test('网页可以直接打开「只看验证码」', async () => { const w = await t.worker(); assert.equal((await open(w, { page: 'blocked', why: 'code' })).why, 'code'); assert.equal((await open(w, { page: 'blocked', why: '<x>' })).why, null) })
test('来源不是 127.0.0.1 的不认；连接表里找不到的不认；只有表读不了才放行', { skip: process.platform !== 'linux' }, async () => {
  const w = await t.worker(), s = await open(w), u = new URL(s.base)
  for (const localAddress of ['127.0.0.2', '127.9.9.9']) {
    const status = await new Promise((ok, no) => { const r = http.request({ host: '127.0.0.1', port: u.port, localAddress, path: `${u.pathname}login`, method: 'POST', headers: { origin: s.origin, 'content-type': 'application/json' } }, (x) => { x.resume(); ok(x.statusCode) }); r.on('error', no); r.end(JSON.stringify({ key: s.key })) }); assert.equal(status, 403, localAddress)
  }
  assert.equal((await until(() => refused(w, 'peer')[0], '日志')).why, 'peer'); assert.ok(await login(s), '钥匙没算用过，本人照样能用')
  assert.match(ownerOf('127.0.0.1', 1, 2).refuse, /没有这一行/); assert.match(ownerOf('::1', 1, 2).refuse, /::1/); assert.deepEqual(ownerOf('127.0.0.1', 1, 2, ['/没有/a', '/没有/b']), { uid: null, why: 'ENOENT' })
})
test('一个口令一分钟最多六百次，超过的不理，不拖慢面板', async () => {
  const w = await t.worker(), s = await open(w), pass = await login(s), got = []; for (let i = 0; i < 65; i++) got.push(...await Promise.all(Array.from({ length: 10 }, () => post(s, 'api/state', {}, { pass }).then((r) => r.status))))
  assert.equal(got.filter((x) => x === 429).length, 50); assert.ok(refused(w, 'too-many').length > 0 && refused(w, 'too-many').length < 50, '有日志，但不刷屏'); assert.ok(!(await w.call('state')).fail)
})
