// 第 1 步：账号设置、密码存储、测试连接、日志。
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test, { before } from 'node:test'
import { findSecret, lab, PASS, ROOT, pause, shapes, until, USER } from '../lib/kit.mjs'
import { echoes, remains } from '../lib/echoes.ts'
import { failText } from '../../src/copy.ts'

const t = await lab()
const { ports } = t.server
let w
before(async () => { w = await t.worker() })
const imap = (port, tls = 'direct', host = 'localhost') => ({ imap: { host, port, tls } })
const smtp = (port, tls = 'direct', host = 'localhost') => ({ smtp: { host, port, tls } })
const closed = await new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)) }) })

// 方案第 9 节的 11 种，收信和发信分开各来一遍
const cases = [
  ['收信密码错', { password: 'wrong-password-123' }, 'imap', 'auth', 'AUTHENTICATIONFAILED', '密码或授权码不对（收信）'],
  ['发信密码错', { password: 'wrong-password-123' }, 'smtp', 'auth-send', '535', '密码或授权码不对（发信）'],
  ['端口没开', imap(closed), 'imap', 'refused', 'ECONNREFUSED', '没有开这个端口'],
  ['端口没开', smtp(closed), 'smtp', 'refused', 'ECONNREFUSED', '没有开这个端口'],
  ['域名错', imap(993, 'direct', 'no-such-host.invalid'), 'imap', 'dns', /ENOTFOUND|EAI_AGAIN/, '找不到'],
  ['域名错', smtp(465, 'direct', 'no-such-host.invalid'), 'smtp', 'dns', /ENOTFOUND|EAI_AGAIN|EDNS/, '找不到'],
  ['连不上', imap(993, 'direct', '10.255.255.1'), 'imap', 'timeout', /TIMEOUT|ETIMEDOUT/, '连不上'],
  ['连不上', smtp(465, 'direct', '10.255.255.1'), 'smtp', 'timeout', /TIMEOUT|ETIMEDOUT/, '连不上'],
  ['连上了不说话', imap(ports.silent, 'starttls'), 'imap', 'silent', /TIMEOUT/, '没有回应'],
  ['连上了不说话', smtp(ports.silent, 'starttls'), 'smtp', 'silent', /TIMEOUT|ETIMEDOUT/, '没有回应'],
  ['连上了不说话（直接加密的端口）', imap(ports.silent), 'imap', 'silent', /TIMEOUT|ETIMEDOUT/, '没有回应'],
  ['连上了不说话（直接加密的端口）', smtp(ports.silent), 'smtp', 'silent', /TIMEOUT|ETIMEDOUT/, '没有回应'],
  ['证书过期', imap(ports.expired), 'imap', 'cert-expired', 'CERT_HAS_EXPIRED', '过期'],
  ['证书过期', smtp(ports.smtpExpired), 'smtp', 'cert-expired', 'CERT_HAS_EXPIRED', '过期'],
  ['证书名字不对', imap(ports.wrong), 'imap', 'cert-name', 'ERR_TLS_CERT_ALTNAME_INVALID', '对不上'],
  ['证书名字不对', smtp(ports.smtpWrong), 'smtp', 'cert-name', 'ERR_TLS_CERT_ALTNAME_INVALID', '对不上'],
  ['自己签的证书', imap(ports.self), 'imap', 'cert-untrusted', 'DEPTH_ZERO_SELF_SIGNED_CERT', '没有经过认证'],
  ['自己签的证书', smtp(ports.smtpSelf), 'smtp', 'cert-untrusted', 'DEPTH_ZERO_SELF_SIGNED_CERT', '没有经过认证'],
  ['不认识签发机构', imap(ports.unknown), 'imap', 'cert-untrusted', /UNABLE_TO/, '没有经过认证'],
  ['不支持加密', imap(ports.noTls, 'starttls'), 'imap', 'no-tls', /./, '不能加密'],
  ['不支持加密', smtp(ports.smtpNoTls, 'starttls'), 'smtp', 'no-tls', /./, '不能加密'],
  ['直接加密连到了明文端口', imap(ports.imap), 'imap', 'no-tls', /./, '不能加密']
]
test('11 种错误，收发两边各对应正确的提示，日志答得出连的谁、多久、为什么', { concurrency: true }, async (s) => {
  await Promise.all(cases.map(([name, more, side, kind, code, says]) => s.test(`${side} ${name}`, async () => {
    const r = await w.call('account.test', t.input(more))
    const fail = r[side]
    assert.equal(fail.kind, kind, JSON.stringify(fail))
    assert.equal(fail.side, side)
    assert.match(fail.code, code instanceof RegExp ? code : new RegExp(`^${code}$`))
    assert.ok(failText(fail).includes(says), failText(fail))
    if (!more.password) assert.equal(r[side === 'imap' ? 'smtp' : 'imap'], 'ok', '另一边应该是好的')
    const door = { ...t.input(), ...more }[side]
    const line = w.logs.find((l) => l.ev === `${side}.connect_failed` && l.host === door.host && l.port === door.port && l.kind === kind)
    assert.ok(line && Number.isInteger(line.ms) && line.code && line.error, '日志里没有主机、端口、耗时和原因码')
  })))
})
test('登录被拒：服务器说什么，回答和日志里都有；换一句也跟着换；把密码说回来的抹掉', async () => {
  const v = await t.worker(), { server } = t, b64 = Buffer.from(`\0echo@example.test\0${PASS}`).toString('base64')
  const ask = async (imapSays, smtpSays) => {
    let last = ''; v.logs.length = 0
    server.mean((s, tag) => { if (/^AUTHENTICATE \S+$/.test(s)) { last = tag; return undefined } if (s === '' && last) return { reply: `${last} NO ${imapSays}` }; return /^(AUTHENTICATE|LOGIN)/.test(s) ? { reply: `TAG NO ${imapSays}` } : undefined })
    server.refuse(() => smtpSays)
    try { return await v.call('account.test', { ...t.input({ ...imap(ports.mean) }), addr: 'echo@example.test' }) } finally { server.mean(); server.refuse() }
  }
  for (const [a, b] of [['[ALERT] Wrong username or password,used imap. hostname:pop-1', '5.7.8 Error: authentication failed'], ['[AUTHENTICATIONFAILED] IMAP service is not open', '5.7.0 please use authorization code']]) {
    const r = await ask(a, b); assert.deepEqual([r.imap.kind, r.smtp.kind, r.imap.said, r.smtp.said], ['auth', 'auth-send', a, `535 ${b}`])
    for (const [side, said] of [['imap', a], ['smtp', `535 ${b}`]]) assert.equal(v.logs.find((l) => l.ev === `${side}.connect_failed`)?.said, said)
  }
  const r = await ask(`bad ${PASS} or ${b64}`, `bad ${b64.slice(12)} ${PASS.slice(0, 9)}`), all = JSON.stringify([r, v.logs]) + v.out
  assert.ok(r.imap.said.startsWith('bad [已隐藏]') && r.smtp.said.startsWith('535 bad [已隐藏]'), JSON.stringify(r)); assert.ok(!findSecret(all) && !all.includes(b64.slice(12, 40)) && !all.includes(PASS.slice(0, 9)), all.slice(0, 2000))
})
test('登录被拒：密码换个写法说回来，回答、日志、日志文件里都没有；整句没留的，日志里说一声', async () => {
  const v = await t.worker(), { server } = t; let said = '', last = ''
  // 收信：先开口要密码的和直接带着密码来的，两种都这么答
  server.mean((s, tag) => { if (/^AUTHENTICATE \S+$/.test(s)) { last = tag; return undefined } if (s === '' && last) return { reply: `${last} NO bad login ${said} try again` }; return /^(AUTHENTICATE|LOGIN)/.test(s) ? { reply: `TAG NO bad login ${said} try again` } : undefined }); server.refuse(() => `bad login ${said} try again`)
  let withheld = 0
  for (const [name, echo] of echoes(PASS)) {
    said = echo; v.logs.length = 0
    const r = await v.call('account.test', { ...t.input({ ...imap(ports.mean) }), addr: 'echo@example.test' })
    for (const side of ['imap', 'smtp']) {
      const { said: out, code } = r[side]; assert.ok(out && code, `${name}：${JSON.stringify(r)}`); assert.ok(!remains(out, echo) && !out.includes(PASS), `${side} ${name}：${out}`)
      const line = v.logs.find((l) => l.ev === `${side}.said_withheld`); assert.equal(line !== undefined, out.includes('疑似'), name)
      if (line) { withheld++; assert.ok(line.host && line.port && line.form && line.why.includes('疑似带密码')) }
    }
    const all = JSON.stringify(v.logs) + v.out; assert.ok(!remains(all, echo, 12) && !findSecret(all), `${name}：日志里还有`)
  }
  server.mean(); server.refuse(); assert.ok(withheld > 20, `只有 ${withheld} 次整句没留`)
  const files = readdirSync(path.join(v.data, 'logs')).map((f) => readFileSync(path.join(v.data, 'logs', f), 'utf8')).join(''); assert.ok(files.includes('said_withheld')); for (const [name, echo] of echoes(PASS)) assert.ok(!remains(files, echo, 12), `${name}：日志文件里还有`)
})
test('发信库问不到域名服务器：自己换系统的办法查，邮箱照样存上、信照样发，日志里留着', async () => {
  const v = await t.worker({ times: { dns: 1 } }), b = await t.account(v), of = (ev) => v.logs.filter((l) => l.ev === ev)
  const [slow] = of('dns.timeout'), [again] = of('dns.again'); assert.deepEqual([slow.host, slow.by, slow.code], ['localhost', '发信库', 'ETIMEOUT']); assert.ok(slow.servers.length > 0 && slow.ms >= 0); assert.deepEqual([again.host, again.by, again.tries], ['localhost', '系统', 2]); assert.ok(again.found.length > 0 && again.ms >= 0)
  assert.equal(of('smtp.connect_failed').length, 0); assert.equal((await v.call('account.test', { ...t.input(), id: b.id })).smtp, 'ok')
})
test('证书名字对不上：回答和日志里都有证书上的名字', async () => {
  const r = await w.call('account.test', t.input({ ...imap(ports.wrong), ...smtp(ports.smtpWrong) })), cert = { names: ['mail.other.test'], try: 'mail.other.test' }
  assert.deepEqual([r.imap.cert, r.smtp.cert], [cert, cert]); assert.ok(failText(r.imap).includes('mail.other.test')); assert.deepEqual(w.logs.findLast((l) => l.ev === 'imap.connect_failed' && l.port === ports.wrong)?.cert, cert)
})
test('版本号：后台报的就是 orca-plugin.json 里的；界面对不上的记一条日志', async () => {
  const { version } = JSON.parse(readFileSync(path.join(ROOT, 'orca-plugin.json'), 'utf8')); assert.equal((await w.call('state')).version, version)
  await w.call('ui.version', { where: 'panel', version }); await w.call('ui.version', { where: 'panel', version: '0.0.9' })
  assert.deepEqual(w.logs.filter((l) => l.ev === 'version.mismatch').map((l) => [l.where, l.page, l.worker]), [['panel', '0.0.9', version]]); assert.equal(w.logs.filter((l) => l.ev === 'ui.version').length, 1)
})
test('不加密的端口上，密码一个字节也没有发出去', async () => {
  const heard = []
  const s = net.createServer((c) => { c.write('* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN LOGIN] hi\r\n'); c.on('error', () => {}); c.on('data', (d) => { heard.push(d.toString()); const tag = d.toString().split(' ')[0]; c.write(/CAPABILITY/i.test(d) ? `* CAPABILITY IMAP4rev1 AUTH=PLAIN LOGIN\r\n${tag} OK\r\n` : `${tag} BAD no\r\n`) }) })
  const port = await new Promise((ok) => s.listen(0, '127.0.0.1', () => ok(s.address().port)))
  const r = await w.call('account.test', t.input(imap(port, 'starttls')))
  s.close()
  assert.equal(r.imap.kind, 'no-tls')
  assert.ok(!/LOGIN|AUTHENTICATE/i.test(heard.join('')), heard.join(''))
})
test('587 先明文再升级成加密，能用', async () => {
  assert.deepEqual(await w.call('account.test', t.input(smtp(ports.submission, 'starttls'))), { imap: 'ok', smtp: 'ok', push: true })
  assert.equal((await w.call('account.test', t.input(imap(ports.noIdle)))).push, false)
})
test('服务器填的是 IP 地址', async () => {
  const r = await w.call('account.test', t.input({ ...imap(ports.imaps, 'direct', '127.0.0.1'), ...smtp(ports.smtps, 'direct', '127.0.0.1') }))
  assert.deepEqual([r.imap.kind, r.smtp.kind], ['cert-name', 'cert-name'], '证书里没有这个 IP，要说对不上，不能是别的错')
})
test('填错的当场说清楚是哪一处', async () => {
  for (const [more, code] of [[{ addr: '不对' }, 'ADDR'], [smtp(25, 'starttls'), 'HOST'], [{ password: '' }, 'NO_PASSWORD']]) assert.equal((await w.call('account.test', t.input(more))).fail.code, code)
})

test('账号：没通过测试不保存；存好后密码只在加密存储里；换密码不通过时旧的还在；重启后照用；删掉就删干净', async () => {
  const vault = new Map()
  const v = await t.worker({ vault })
  assert.equal((await v.call('account.save', t.input({ password: 'wrong-password-123' }))).fail.kind, 'auth')
  assert.equal((await v.call('state')).accounts.length, 0)
  assert.equal(vault.size, 0)
  const a = await t.account(v)
  assert.deepEqual([a.passwordInMemoryOnly, a.push, 'password' in a], [false, true, false])
  assert.deepEqual([...vault.values()].map((v) => JSON.parse(v)), [{ password: PASS, imap: `localhost:${t.server.ports.imaps}`, smtp: `localhost:${t.server.ports.smtps}`, login: '', addr: USER }])
  assert.equal((await v.call('account.save', t.input())).fail.code, 'TAKEN')
  const config = () => readFileSync(path.join(v.data, 'config.json'), 'utf8')
  assert.ok(!findSecret(config()) && config().includes('pw-'))
  // 换成错的：不动旧的
  assert.equal((await v.call('account.save', t.input({ id: a.id, password: 'wrong-password-123' }))).fail.kind, 'auth')
  assert.deepEqual([...vault.values()].map((v) => JSON.parse(v)), [{ password: PASS, imap: `localhost:${t.server.ports.imaps}`, smtp: `localhost:${t.server.ports.smtps}`, login: '', addr: USER }])
  // 密码空着：沿用旧的，只改名字
  assert.equal((await v.call('account.save', t.input({ id: a.id, password: '', name: '改了名' }))).accounts[0].name, '改了名')
  // 重填一次：新编号，旧的删掉
  const before = [...vault.keys()][0]
  await v.call('account.save', t.input({ id: a.id, name: '改了名' }))
  assert.equal(vault.size, 1)
  assert.notEqual([...vault.keys()][0], before)
  await v.stop()
  const again = await t.worker({ vault, home: v.home })
  const b = await until(async () => { const x = (await again.call('state')).accounts[0]; return x?.lastAt && x }, '重启后自动收信')
  assert.equal(b.name, '改了名')
  assert.equal((await t.yes(again, 'account.remove', { id: a.id })).accounts.length, 0)
  assert.equal(vault.size, 0)
  assert.equal((await again.call('conversations', { box: 'inbox' })).items.length, 0)
})
test('没有系统密码库：只放内存，界面看得出来，重启后说要重填', async () => {
  const v = await t.worker({ protection: 'unavailable' })
  const a = await t.account(v)
  assert.equal(a.passwordInMemoryOnly, true)
  assert.equal(v.vault.size, 0)
  assert.ok(v.logs.some((l) => l.ev === 'secret.memory_only'))
  await v.stop()
  const again = await t.worker({ home: v.home, protection: 'unavailable' })
  const b = await until(async () => { const x = (await again.call('state')).accounts[0]; return x?.phase === 'failed' && x }, '说要重填')
  assert.equal(b.fail.kind, 'no-password')
  assert.ok(again.logs.some((l) => l.ev === 'config.loaded' && JSON.stringify(l).includes('要重填')))
})
test('设置文件坏了：启动时就报，留着旧文件，插件照样能用', async () => {
  const v = await t.worker()
  await v.stop()
  for (const bad of ['{ 坏的', JSON.stringify({ version: 1, accounts: [{ id: 'x' }] }), JSON.stringify({ version: 1, accounts: [], settings: { every: 7 } })]) {
    writeFileSync(path.join(v.data, 'config.json'), bad)
    const x = await t.worker({ home: v.home })
    await until(() => x.logs.some((l) => l.ev === 'config.broken' && l.level === 'error'), '启动时报错')
    assert.equal((await x.call('state')).settings.every, 15)
    await x.stop()
    assert.ok(readdirSync(v.data).some((f) => f.startsWith('config.broken-')))
  }
})
test('走代理：收信发信都能用；代理坏了说是代理的问题', async () => {
  const via = []
  const proxy = http.createServer()
  proxy.on('connect', (req, a) => { const [host, port] = req.url.split(':'); via.push(host); const b = net.connect(Number(port), '127.0.0.1', () => { a.write('HTTP/1.1 200 OK\r\n\r\n'); a.pipe(b); b.pipe(a) }); for (const s of [a, b]) s.on('error', () => { a.destroy(); b.destroy() }) })
  const port = await new Promise((ok) => proxy.listen(0, '127.0.0.1', () => ok(proxy.address().port)))
  const v = await t.worker({ env: { https_proxy: `http://127.0.0.1:${port}` } })
  const r = await v.call('account.test', t.input({ ...imap(ports.wrong, 'direct', 'mail.other.test'), ...smtp(ports.smtpWrong, 'direct', 'mail.other.test') }))
  assert.deepEqual([r.imap, r.smtp, via], ['ok', 'ok', ['mail.other.test', 'mail.other.test']])
  assert.ok(v.logs.some((l) => l.ev === 'imap.connected' && l.via === `代理 127.0.0.1:${port}`))
  proxy.close()
  proxy.closeAllConnections()
  const x = await t.worker({ env: { https_proxy: `http://127.0.0.1:${closed}` } })
  const bad = await x.call('account.test', t.input({ ...imap(993, 'direct', 'mail.other.test'), ...smtp(465, 'direct', 'mail.other.test') }))
  assert.deepEqual([bad.imap.kind, bad.smtp.kind], ['proxy', 'proxy'])
})
test('搜密码的办法本身是灵的', () => {
  for (const s of shapes(PASS)) assert.ok(findSecret(`x${s}y`), s)
  assert.ok(!findSecret(USER))
  assert.ok(existsSync(path.join(w.data, 'logs')))
})
