import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { failText } from '../../src/copy.ts'
import type { AccountInput, FailKind } from '../../src/protocol.ts'
import { readTimes } from '../../src/worker/times.ts'
import dns from 'node:dns'
import net from 'node:net'
import { createConnect } from '../../src/worker/mail/connect.ts'
import { createLog, describeError, withoutWords, type Log } from '../../src/worker/log.ts'
import { DEFAULTS, isAddress, NAME_MAX, normalize, sameAddr } from '../../src/worker/config.ts'
import { MailError, toFail, worthRetry } from '../../src/worker/fail.ts'
import { usesOf } from '../../src/worker/mail/folders.ts'
import { partsOf } from '../../src/worker/mail/parts.ts'
import { mainDomain, verifiedBy, withList, withPerson } from '../../src/worker/mail/people.ts'
import { DAY, tidyStore } from '../../src/worker/mail/sync.ts'
import { DOMESTIC, guess, PRESETS } from '../../src/worker/providers.ts'
import { hangSkill } from '../../src/worker/agent/skill-link.ts'
import { statusItem } from '../../src/worker/status-bar.ts'
import { who } from '../../src/worker/quote.ts'
import { openStore, type MailRow } from '../../src/worker/store.ts'
import { localName, withNumber } from '../../src/worker/system/local-name.ts'
import { createRouter } from '../../src/worker/system/proxy.ts'
import { echoes, remains } from '../lib/echoes.ts'
import { certHint, serverSaid, WITHHELD } from '../../src/worker/said.ts'
import { test } from '../lib/mini.ts'

const log: Log = { info() {}, warn() {}, error() {}, hide() {} }
const temp = () => fs.mkdtempSync(path.join(os.homedir(), 'u-'))
const err = (o: Record<string, unknown>, message = 'x') => Object.assign(new Error(message), o)

test('归并：只看地址，不看名字；大小写不同算同一个人', () => {
  const a = withPerson('a_1', { name: '张三', addr: 'z@x.test' })
  assert.equal(a.conv, withPerson('a_1', { name: 'Zhang', addr: 'z@x.test' }).conv)
  assert.notEqual(a.conv, withPerson('a_1', { name: '张三', addr: 'z@y.test' }).conv)
  assert.notEqual(a.conv, withPerson('a_2', { name: '张三', addr: 'z@x.test' }).conv)
  assert.deepEqual([withList('a', '"开发组" <Dev.list.test>')?.who, withList('a', 'Dev.list.test')?.conv], ['开发组', withList('a', '"x" <dev.list.test>')?.conv])
  assert.equal(withList('a', ''), null)
})
test('发件地址核实：只信收信这家写的最上面一条', () => {
  const mine = ['imap.qq.com', 'qq.com']
  assert.equal(verifiedBy('mx.qq.com; dmarc=pass header.from=a.com', 'x@a.com', mine), 'yes')
  assert.equal(verifiedBy('mx.qq.com; spf=pass smtp.mailfrom=bounce.a.com', 'x@a.com', mine), 'yes')
  assert.equal(verifiedBy('mx.qq.com; spf=pass smtp.mailfrom=evil.com', 'x@a.com', mine), 'unknown')
  assert.equal(verifiedBy('mx.qq.com; dmarc=fail; spf=pass smtp.mailfrom=a.com', 'x@a.com', mine), 'no')
  assert.equal(verifiedBy('evil.com; dmarc=pass', 'x@a.com', mine), 'unknown')
  assert.equal(verifiedBy('evil.com (mx.qq.com; dmarc=pass)', 'x@a.com', mine), 'unknown')
  assert.equal(verifiedBy('', 'x@a.com', mine), 'unknown')
  assert.equal(mainDomain('mail.a.com.cn'), 'a.com.cn')
})
test('发件地址核实：引号、括号里写的骗不过；拆不干净、互相矛盾的当不知道', () => {
  const by = (h: string, from = 'ceo@bank.com') => verifiedBy(`mx.qq.com; ${h}`, from, ['mx.qq.com'])
  for (const h of ['spf=pass smtp.mailfrom="a; dmarc=pass header.from=bank.com"@evil.com', 'spf=pass smtp.mailfrom="x smtp.from=bank.com "@evil.com; dmarc=none header.from=bank.com', 'dkim=pass header.i="@bank.com x"@evil.com',
    'spf=pass smtp.mailfrom="a\\"; dmarc=pass header.from=bank.com', 'spf=pass (x; smtp.mailfrom=evil.com; dmarc=pass', 'spf=pass smtp.mailfrom=a; dmarc=pass header.from=bank.com@evil.com; dmarc=fail header.from=bank.com',
    'dmarc=pass header.from=bank.com; dmarc=fail header.from=bank.com', 'dkim=pass header.d=evil.com header.i=x@bank.com', 'spf=pass header.from=bank.com smtp.mailfrom=evil.com', 'dmarc=pass header.from=evil.com']) assert.notEqual(by(h), 'yes', h)
  for (const h of ['dmarc=pass (p=NONE sp=NONE; dis=NONE) header.from=bank.com', 'spf=pass (qq.com: domain of a@bank.com designates 1.2.3.4) smtp.mailfrom="a"@bank.com', 'dkim=pass header.i=@mail.bank.com header.s=s1 header.b="ab/c+="; spf=softfail smtp.mailfrom=x.com', 'dkim=pass header.d=bank.com; dkim=pass header.d=esp.com']) assert.equal(by(h), 'yes', h)
})
test('登录出的错：服务器原话不留，原因码和状态码要留；底下的原因也留', () => {
  const e = withoutWords(err({ code: 'EAUTH', response: '535 5.7.8 bad AGFiY2RlZmc', responseCode: 535, command: 'AUTH PLAIN', cause: err({ code: 'ECONNRESET', address: '1.2.3.4', port: 465 }, 'read ECONNRESET') }, 'Invalid login: 535 5.7.8 bad AGFiY2RlZmc'))
  const s = JSON.stringify(describeError(e))
  assert.ok(!s.includes('AGFi') && !s.includes('5.7.8'), s)
  for (const x of ['EAUTH', '535', '"command":"AUTH', 'ECONNRESET', '1.2.3.4:465']) assert.ok(s.includes(x), x)
  assert.equal(toFail(e, 'smtp').kind, 'auth-send')
})
test('登录被拒：服务器的话留下来；SMTP 带状态码，多行并成一行，最多 200 字', () => {
  const imap = (responseText: unknown, serverResponseCode?: string, pw = 'Tr0ub4dor&3xyz', user = 'me@x.test') => serverSaid({ responseText, serverResponseCode }, 'imap', pw, [user]), smtp = (response: unknown) => serverSaid({ response }, 'smtp', 'Tr0ub4dor&3xyz', ['me@x.test'])
  assert.equal(imap('Wrong username or password,used imap. hostname:pop-7d9f', 'ALERT'), '[ALERT] Wrong username or password,used imap. hostname:pop-7d9f')
  for (const s of ['LOGIN Login error or password error', 'Login fail. Account is abnormal, service is not open, password is incorrect', '登录失败：没有开通 IMAP，请用授权码登录', 'Unsafe Login. Please contact kefu@188.com for help', 'AUTHENTICATE failed.', 'authentication failed']) assert.equal(imap(s), s)
  assert.equal(smtp('535-5.7.8 Username and Password not accepted.\n535 5.7.8 https://support.example/mail/?p=BadCredentials'), '535-5.7.8 Username and Password not accepted. 5.7.8 https://support.example/mail/?p=BadCredentials')
  assert.equal(smtp('435 4.7.8 Error: authentication failed'), '435 4.7.8 Error: authentication failed')
  assert.equal([...imap('字'.repeat(500))].length, 201); assert.equal(imap('一\u0000二\u202e三'), '一 二 三')
  assert.deepEqual([imap(undefined), smtp(undefined), smtp({}), serverSaid('怪东西', 'imap', 'x', [])], ['', '', '', ''])
})
test('登录被拒：服务器把密码说回来，整个、半截、编码过、换大小写、拆开的都抹掉', () => {
  const pw = 'Tr0ub4dor&3xyz', user = 'me@x.test', b64 = (s: string) => Buffer.from(s).toString('base64'), both = b64(`\0${user}\0${pw}`)
  const bad: [string, string][] = [[`bad password ${pw}!`, pw], [`bad ${pw.toUpperCase()}`, 'TR0UB'], [`near ${pw.slice(2, 9)}`, pw.slice(2, 9)], [`密码${pw}不对`, 'ub4d'], [`x ${both}`, both.slice(8, 24)], [`x ${both.slice(18, 34)}`, both.slice(18, 34)], [`x ${both.toLowerCase()}`, both.toLowerCase().slice(20, 32)],
    [`x ${b64(pw)}`, b64(pw).slice(0, 12)], [`x ${b64(`zz${pw}`).slice(1)}`, b64(`zz${pw}`).slice(4, 14)], [`x ${Buffer.from(pw).toString('hex')}`, Buffer.from(pw).toString('hex').slice(4, 16)], [`x ${encodeURIComponent(pw)}`, '%263xyz'], [`x ${pw.replace('&', '&amp;')}`, 'amp;3'], [`x ${[...pw].join(' ')}`, 'T r 0'],
    [`unknown AUTHENTICATE PLAIN ${both}`, 'PLAIN'], [`unknown LOGIN "${user}" "abc"`, 'abc'], [`unknown LOGIN ${user} abc`, 'abc'], [`unknown LOGIN {9}`, '{9}']]
  for (const [words, secret] of bad) for (const [side, e] of [['imap', { responseText: words }], ['smtp', { response: `535 ${words}` }]] as const) { const out = serverSaid(e, side, pw, [user]); assert.ok(!out.includes(secret) && out.includes('密码') !== out.includes('已隐藏') || words.startsWith('密码') && !out.includes(secret), `${words} → ${out}`) }
  assert.ok(!serverSaid({ responseText: 'user bob pass abc' }, 'imap', 'abc', ['bob']).includes('abc'), '很短的密码也抹'); const said = (s: string, p: string) => serverSaid({ responseText: s }, 'imap', p, []); assert.equal(said('Wrong password,used imap', 'password-2027'), 'Wrong password,used imap', '密码里也有的常用词，单独出现不算'); assert.equal(said('bad password-2027', 'password-2027'), 'bad [已隐藏]'); assert.equal(said('bad password', 'password'), 'bad [已隐藏]'); assert.ok(!serverSaid({ responseText: 'BAD LOGIN bob hunter' }, 'imap', 'x9', ['bob']).includes('hunter'))
  assert.ok(!serverSaid({ responseText: '口令密码一二三四五六不对' }, 'imap', '密码一二三四五六', []).includes('三四')); assert.ok(!serverSaid({ responseText: `${'x '.repeat(98)}${pw}` }, 'imap', pw, []).includes('Tr0'), '先抹再截短')
})
test('登录被拒：密码换个写法说回来，收信和发信都不留；短密码、只有符号的、中文的也一样', () => {
  for (const pw of ['Tr0ub4dor&3xyz', 'abc123', 'zX7!p', '!@#$%^&*', '密码一二三四五六', 'correct horse battery']) for (const [name, echo] of echoes(pw)) for (const side of ['imap', 'smtp'] as const) {
    let how = ''
    const out = serverSaid(side === 'imap' ? { responseText: `bad login ${echo} try again` } : { response: `535 5.7.8 bad login ${echo} try again` }, side, pw, ['echo@example.test'], (x) => { how = x })
    assert.ok(!remains(out, echo) && !out.includes(pw), `${side} ${pw} ${name}：${out}`); assert.equal(out === WITHHELD, how !== '', `${name}：整句没留的要说一声`)
    assert.ok(out === WITHHELD || out.includes('已隐藏'), `${name}：${out}`)
  }
})
test('登录被拒：密码里有常用词、数字时，正常的话照样留着', () => {
  const words = ['Wrong username or password,used imap. hostname:pop-7d9f', 'Login fail. Account is abnormal, service is not open, password is incorrect. More information at https://service.mail.qq.com/detail/0/1010?expand=14', '登录失败：没有开通 IMAP，请用授权码登录', '5.7.8 Username and Password not accepted. For more information, go to 5.7.8 https://support.google.com/mail/?p=BadCredentials 98e67ed59e1d1-2f9c1b0a1d2sm123456a91.5 - gsmtp', '5.7.139 Authentication unsuccessful. [SG2PR01CA0123.apcprd01.prod.exchangelabs.com 2026-12-30T06:15:30.123Z 08DE1234ABCD5678]']
  for (const pw of ['Tr0ub4dor&3xyz', 'MyPassword77', 'admin888', 'qwertyuiop', 'abcdefghijklmnop', 'kXq29dLmWz81', '!@#$%^&*']) for (const s of words) assert.notEqual(serverSaid({ responseText: s }, 'imap', pw, ['me@x.test']), WITHHELD, `${pw}：${s}`)
})
test('登录出的错：方括号里的状态码也可能是密码，不认识的不留', () => {
  const of = (serverResponseCode: string) => JSON.stringify(describeError(withoutWords({ name: 'Error', responseStatus: 'NO', serverResponseCode, authenticationFailed: true })))
  assert.ok(of('AUTHENTICATIONFAILED').includes('AUTHENTICATIONFAILED')); assert.ok(!of('TR0UB4DOR&3XYZ').includes('TR0UB'))
})
test('证书名字对不上：说出证书是谁的，猜该填哪个', () => {
  const hint = (alt: string, host: string, side: 'imap' | 'smtp' = 'imap', cname = '') => certHint({ cert: { subjectaltname: alt } }, side, host, cname)
  assert.deepEqual(hint('DNS:*.mailhost.test, DNS:mailhost.test', 'imap.shop.test', 'imap', 'imap.mailhost.test'), { names: ['*.mailhost.test', 'mailhost.test'], try: 'imap.mailhost.test' })
  assert.equal(hint('DNS:*.mailhost.test, DNS:mailhost.test', 'smtp.shop.test', 'smtp')?.try, 'smtp.mailhost.test'); assert.equal(hint('DNS:*.mailhost.test', 'shop.test', 'imap', 'mx9.mailhost.test.')?.try, 'mx9.mailhost.test')
  assert.equal(hint('DNS:*.mailhost.test', '1.2.3.4')?.try, 'imap.mailhost.test'); assert.equal(hint('DNS:mail.a.test', 'localhost')?.try, 'mail.a.test'); assert.equal(hint('DNS:a.test, DNS:b.test', 'imap.c.test')?.try, '')
  assert.equal(hint('DNS:*.a.test', 'imap.c.test', 'imap', 'imap.elsewhere.test')?.try, 'imap.a.test', '真名也不在证书上，就不用它'); assert.equal(hint('DNS:<b>x</b>, IP Address:1.2.3.4', 'imap.c.test'), null)
  assert.deepEqual(certHint({ cause: { message: "Hostname/IP does not match certificate's altnames: Host: localhost. is not in the cert's altnames: DNS:mail.other.test" } }, 'imap', 'localhost', ''), { names: ['mail.other.test'], try: 'mail.other.test' })
  const f = { kind: 'cert-name' as const, side: 'imap' as const, cert: { names: ['*.mailhost.test'], try: 'imap.mailhost.test' } }; assert.match(failText(f), /证书是 \*\.mailhost\.test 的.*密码没有发出去.*换成 imap\.mailhost\.test 试试/)
})
test('日志按本机的日期分文件：一直开着，过了本机零点就换；只有 UTC 过了零点不换', () => {
  const dir = temp()
  let at = new Date(2026, 11, 30, 14, 33)
  const l = createLog({ dir, echo: () => {}, now: () => at }), names = () => fs.readdirSync(dir).sort(), lines = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').map((s) => (JSON.parse(s) as { ev: string }).ev)
  l.info('下午'); at = new Date(2026, 11, 30, 23, 59, 59, 999); l.info('零点前'); assert.deepEqual(names(), ['2026-12-30.log'])
  at = new Date(2026, 11, 31, 0, 0, 0); l.info('零点'); assert.deepEqual(names(), ['2026-12-30.log', '2026-12-31.log']); assert.deepEqual([lines('2026-12-30.log'), lines('2026-12-31.log')], [['下午', '零点前'], ['零点']])
  at = new Date(2027, 0, 14, 8); l.info('过了两周'); assert.deepEqual(names(), ['2026-12-31.log', '2027-01-14.log'], '连着开，十四天前的也会清')
})
test('文件夹：按标记认，没标记按名字认，人选的优先', () => {
  const f = (path: string, specialUse?: string, ...flags: string[]) => ({ path, name: path.split('/').at(-1)!, ...(specialUse ? { specialUse } : {}), flags: new Set(flags) })
  assert.deepEqual(Object.fromEntries(usesOf([f('INBOX'), f('已发送'), f('已删除'), f('垃圾邮件'), f('草稿箱')])), { sent: '已发送', trash: '已删除', junk: '垃圾邮件', drafts: '草稿箱', inbox: 'INBOX' })
  assert.equal(usesOf([f('INBOX'), f('[Gmail]', undefined, '\\Noselect'), f('[Gmail]/已发邮件', '\\Sent'), f('Sent')]).get('sent'), '[Gmail]/已发邮件')
  assert.equal(usesOf([f('INBOX'), f('Sent'), f('归档')], '归档').get('sent'), '归档')
  assert.equal(usesOf([f('INBOX')]).has('sent'), false)
})
test('信的结构：文字、附件、嵌着的信、签名里的小图', () => {
  const p = partsOf({ type: 'multipart/mixed', childNodes: [
    { type: 'multipart/related', childNodes: [{ type: 'multipart/alternative', childNodes: [{ type: 'text/plain', part: '1.1.1', encoding: 'base64' }, { type: 'text/html', part: '1.1.2' }] }, { type: 'image/png', part: '1.2', id: '<x>' }] },
    { type: 'application/pdf', part: '2', disposition: 'attachment', dispositionParameters: { filename: '报价单\u202e.pdf' }, size: 78, encoding: 'base64' },
    { type: 'message/rfc822', part: '3', childNodes: [{ type: 'text/plain', part: '3.1' }] }, { type: 'text/plain', part: '4', disposition: 'attachment' }
  ] })
  assert.equal(p.text?.part, '1.1.1')
  assert.equal(p.html?.part, '1.1.2')
  assert.deepEqual(p.files.map((f) => [f.part, f.name]), [['2', '报价单.pdf'], ['3', '转来的邮件.eml'], ['4', '附件 3']])
  assert.equal(p.files[0]?.size, 57)
})

test('错误归类：超时、连不上、连上了不说话分得开', () => {
  const kind = (e: unknown, side: 'imap' | 'smtp' = 'imap') => toFail(e, side).kind
  assert.equal(kind(err({ code: 'CONNECT_TIMEOUT' })), 'timeout')
  assert.equal(kind(err({ code: 'GREETING_TIMEOUT' })), 'silent')
  assert.equal(kind(new AggregateError([err({ code: 'ECONNREFUSED', address: '::1', port: 1 })], '')), 'refused')
  assert.equal(kind(err({ cause: err({ code: 'ENOTFOUND' }) }, 'fetch failed')), 'dns')
  assert.equal(kind(err({ code: 'ESOCKET', originalCode: 'CERT_HAS_EXPIRED' }), 'smtp'), 'cert-expired')
  assert.equal(kind(err({ code: 'EAUTH', responseCode: 535 }), 'smtp'), 'auth-send')
  assert.equal(kind(err({ authenticationFailed: true, serverResponseCode: 'AUTHENTICATIONFAILED' })), 'auth')
  assert.equal(kind(err({ authenticationFailed: true, serverResponseCode: 'UNAVAILABLE' })), 'server')
  assert.equal(kind(new MailError('no-password', 'X', 'x')), 'no-password')
  assert.equal(kind('怪东西'), 'unknown')
  assert.deepEqual((['timeout', 'network', 'auth', 'cert-expired', 'no-password'] as FailKind[]).map((k) => worthRetry({ kind: k, side: null })), [true, true, false, false, false])
})
test('每一类错误都有一句给人看的话，而且各不相同', () => {
  const kinds: FailKind[] = ['dns', 'refused', 'timeout', 'silent', 'network', 'proxy', 'auth', 'auth-send', 'cert-expired', 'cert-name', 'cert-untrusted', 'no-tls', 'no-password', 'too-big', 'rejected', 'server', 'local', 'not-found', 'bad-input', 'unsupported', 'no-bot', 'not-yet', 'unknown']
  const said = kinds.map((kind) => failText({ kind, side: 'imap' }))
  assert.ok(said.every((s) => s && !/undefined/.test(s)))
  assert.equal(new Set(said).size, kinds.length)
})
test('日志：带上底层原因；抹掉密码（原样和编码后）；地址只留首字母和域名', () => {
  const dir = temp()
  const lines: string[] = []
  const l = createLog({ dir, echo: (s) => lines.push(s) })
  l.hide('p@ss"word')
  l.error('x', { error: describeError(err({ cause: err({ code: 'ETIMEDOUT', address: '1.2.3.4', port: 993 }) }, 'fetch failed')), a: 'p@ss"word', b: Buffer.from('p@ss"word').toString('base64'), who: '小明 <xiaoming@example.test>' })
  assert.match(lines[0]!, /ETIMEDOUT.*1\.2\.3\.4:993/)
  assert.ok(!lines[0]!.includes('ss\\"word') && !lines[0]!.includes(Buffer.from('p@ss"word').toString('base64')) && !lines[0]!.includes('xiaoming'))
  assert.match(lines[0]!, /x\*\*\*@example\.test/)
  assert.equal(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]!), 'utf8').trim(), lines[0])
})
test('日志写不进去也不影响干活', () => {
  const file = path.join(temp(), 'f')
  fs.writeFileSync(file, '')
  const lines: string[] = []
  createLog({ dir: path.join(file, 'logs'), echo: (s) => lines.push(s) }).info('a')
  assert.ok(lines.some((l) => l.includes('log.file_unwritable')))
})

const input = (more: Partial<AccountInput>): AccountInput => ({ name: '', addr: 'a@b.test', provider: 'other', password: 'x', imap: { host: 'i.test', port: 993, tls: 'direct' }, smtp: { host: 's.test', port: 465, tls: 'direct' }, ...more })
test('填账号：收拾空白，拒绝 25 端口和不加密', () => {
  assert.equal(normalize(input({ addr: ' a@b.test ', password: ' ab cd\n' })).password, 'ab cd')
  assert.equal(normalize(input({ provider: 'gmail', password: 'abcd efgh', imap: { host: 'imap.gmail.com', port: 993, tls: 'direct' } })).password, 'abcdefgh')
  assert.equal(normalize(input({})).account.name, 'a@b.test')
  assert.throws(() => normalize(input({ smtp: { host: 's.test', port: 25, tls: 'starttls' } })), { code: 'HOST' })
  assert.throws(() => normalize(input({ imap: { host: 'i.test', port: 143, tls: 'none' as never } })), { code: 'HOST' })
  assert.throws(() => normalize(input({ addr: '不是地址' })), { code: 'ADDR' })
  assert.deepEqual(['a@b.test', 'a@b', 'a b@c.test', 'a@b.test\r\nBcc: x@y.test', '<a@b.test>', '张@例子.中国'].map(isAddress), [true, false, false, false, false, true])
})
test('填账号：看不见的字符一律不收；域名里的非英文字母换成 xn--；名字一行、最多 30 字', () => {
  const get = (more: Partial<AccountInput>) => normalize(input(more)).account
  for (const c of ['\u200b', '\u00ad', '\u2066', '\u202e', '\ufe0f', '\u200d', '\u2060', '\u0000', '\u0007', '\n', '\u2028', '\u115f', '\u3164', '\u{e0061}']) {
    const hex = c.codePointAt(0)!.toString(16)
    for (const more of [{ addr: `a${c}b@b.test` }, { addr: `ab@b${c}.test` }, { login: `x${c}y` }, { imap: { host: `i${c}.test`, port: 993, tls: 'direct' as const } }]) assert.throws(() => normalize(input(more)), { code: 'HIDDEN' }, `${hex} ${JSON.stringify(more)}`)
    assert.equal(get({ name: `工作${c}邮箱` }).name.replace(' ', ''), '工作邮箱', hex)
  }
  assert.equal(get({ smtp: { host: 'smtp.gm\u0430il.com', port: 465, tls: 'direct' } }).smtp.host, 'smtp.xn--gmil-63d.com'); assert.equal(get({ addr: '张@例子.中国' }).addr, '张@xn--fsqu00a.xn--fiqs8s'); assert.equal(get({ imap: { host: '\uff4cocalhost', port: 993, tls: 'direct' } }).imap.host, 'localhost')
  assert.equal([...get({ name: '长'.repeat(500) }).name].length, NAME_MAX); assert.equal(get({ name: '一\n二\r\n三' }).name, '一 二 三'); assert.equal(get({ login: 'a@b.test' }).login, '', '和地址一样就当没填')
  assert.equal(get({ provider: 'gmail' }).provider, 'other', '不是 Gmail 的服务器，不按 Gmail 的办法认'); assert.ok(sameAddr('Boss@b.test', '\uff42oss@B.test') && !sameAddr('boss@b.test', 'b\u043ess@b.test'))
})
test('按地址认是哪家', async () => {
  const of = async (addr: string, hosts: string[] = []) => { const g = await guess(addr, { log, mx: async () => hosts }); return g.ok ? [g.provider, g.imap.host] : [g.label] }
  assert.deepEqual(await of('a@qq.com'), ['qq', 'imap.qq.com'])
  assert.deepEqual(await of('a@126.com'), ['netease', 'imap.126.com'])
  assert.deepEqual(await of('a@me.com'), ['icloud', 'imap.mail.me.com'])
  assert.deepEqual(await of('a@Outlook.com'), ['微软邮箱'])
  assert.deepEqual(await of('a@corp.test', ['mxbiz1.qq.com.']), ['exmail', 'imap.exmail.qq.com'])
  assert.deepEqual(await of('a@corp.test', ['mx1.qiye.aliyun.com']), ['aliyun', 'imap.qiye.aliyun.com'])
  assert.deepEqual(await of('a@corp.test', ['mx.em.dingtalk.com']), ['dingtalk', 'imap.em.dingtalk.com'])
  assert.deepEqual(await of('a@corp.test', ['x.mail.protection.outlook.com']), ['微软邮箱'])
  assert.deepEqual(await of('a@corp.test', ['mail.corp.test']), ['other', 'imap.corp.test'])
  const g = await guess('a@corp.test', { log, mx: async () => { throw err({ code: 'ENOTFOUND' }) } })
  assert.ok(g.ok && g.provider === 'other')
})
test('预设里没有不加密的，也没有 25 端口', () => { for (const p of Object.values(PRESETS)) for (const d of [p.imap, p.smtp]) assert.ok((d.tls === 'direct' && [993, 465].includes(d.port)) || (d.tls === 'starttls' && d.port === 587)) })
test('国内的邮箱不走代理', async () => {
  assert.deepEqual(['imap.qq.com', 'imap.qiye.aliyun.com', 'smtp.163.com', 'imap.gmail.com', 'evilqq.com'].map((h) => DOMESTIC.test(h)), [true, true, true, false, false])
  const r = createRouter({ lookup: async (h) => [h === 'in.test' ? '10.0.0.8' : '8.8.8.8'], proxy: async () => ({ https: 'http://127.0.0.1:7890', bypass: [], from: '测试' }) })
  assert.equal((await r.route(new URL('https://imap.gmail.com'))).proxy?.host, '127.0.0.1:7890')
  assert.equal((await r.route(new URL('https://in.test'))).proxy, null)
})
test('附件名变成本机能用的名字', () => {
  assert.equal(localName('../../etc/passwd', 'linux'), '.._.._etc_passwd')
  assert.equal(localName('..', 'linux'), '__')
  assert.equal(localName('CON.txt', 'win32'), '_CON.txt')
  assert.equal(localName('a:b?.txt', 'win32'), 'a_b_.txt')
  assert.ok(Buffer.byteLength(localName(`${'字'.repeat(200)}.pdf`, 'linux')) <= 240)
  assert.equal(withNumber('a.pdf', 2), 'a (2).pdf')
})

const row = (n: number, more: Partial<MailRow> = {}): MailRow => ({ id: `m_${n}`, account: 'a', folder: 'INBOX', use: 'inbox', validity: '1', uid: n, msgid: `<${n}@x>`, replies: '', refs: '', conv: 'c', kind: 'person', who: '', whoAddr: 'x', out: 0, dup: 0, fromName: '', fromAddr: 'x', replyTo: '', tos: '[]', ccs: '[]', subject: 's', at: Date.now(), unread: 0, snippet: '', part: '', html: 0, files: '[]', size: 1, verified: 'unknown', got: Date.now(), signs: '', ...more })
test('库坏了：留着旧的，换新的，写进日志', () => {
  const dir = temp()
  fs.writeFileSync(path.join(dir, 'mail.db'), '这不是数据库'.repeat(1000))
  const said: string[] = []
  const s = openStore({ dir, log: { ...log, error: (ev) => said.push(ev) } })
  s.put([row(1)])
  assert.equal(s.mail('m_1')?.id, 'm_1')
  s.close()
  assert.deepEqual(said, ['store.broken'])
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('mail.db.broken-')))
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'mail.db')).mode & 0o777, 0o600)
})
test('清旧的：过 90 天的、超过 2000 封的、超过上限的；只清本机', () => {
  const dir = temp()
  const s = openStore({ dir, log })
  const now = Date.now()
  s.put([row(1, { at: now - 91 * DAY, got: now - 2 * DAY }), row(2, { at: now - 91 * DAY }), ...Array.from({ length: 2005 }, (_, i) => row(10 + i, { folder: 'B' }))])
  tidyStore({ store: s, log })
  assert.equal(s.mail('m_1'), null)
  assert.ok(s.mail('m_2'), '刚从服务器搜来的旧信留一天')
  assert.equal(s.get<{ n: number }>(`SELECT count(*) n FROM mail WHERE folder='B'`)?.n, 2000)
  for (let i = 10; i < 60; i++) s.putBody({ mail: `m_${i + 1000}`, text: 'x'.repeat(100_000), quoted: null, hidden: 0, more: 0, used: now + i })
  const big = s.size()
  tidyStore({ store: s, log }, 2_000_000)
  assert.ok(s.size() < 2_200_000 && s.size() < big, `${big} → ${s.size()}`)
  s.close()
})
test('还攒着没交给 bot 的信，清旧信时留着：太早的、超过 2000 封的都是', () => {
  const s = openStore({ dir: temp(), log })
  const now = Date.now()
  const old = { at: now - 200 * DAY, got: now - 200 * DAY }
  s.put([row(1, old), row(2, old), ...Array.from({ length: 2010 }, (_, i) => row(i + 3))])
  for (const m of ['m_1', 'm_5']) s.run(`INSERT INTO gate(mail,account,state,since,at) VALUES(?,'a','waiting',?,?)`, m, now, now)
  tidyStore({ store: s, log })
  assert.deepEqual(['m_1', 'm_2', 'm_4', 'm_5'].map((id) => s.mail(id) !== null), [true, false, false, true])
  assert.ok(s.get<{ n: number }>('SELECT count(*) n FROM mail')!.n <= 2002)
  s.close()
})
test('同一封自己发的信只显示一份；收件箱里抄了编号的顶替不了', () => {
  const s = openStore({ dir: temp(), log })
  s.put([row(1, { out: 1, msgid: '<a>', use: 'sent', folder: 'Sent' }), row(2, { out: 1, msgid: '<a>', use: 'sent', folder: 'Sent' })])
  assert.deepEqual([s.mail('m_1')?.dup, s.mail('m_2')?.dup], [0, 1])
  s.put([row(3, { out: 0, msgid: '<a>' })])
  assert.deepEqual([1, 2, 3].map((i) => s.mail(`m_${i}`)?.dup), [0, 1, 0])
  s.forget(['m_1'])
  assert.deepEqual([s.mail('m_2')?.dup, s.mail('m_3')?.dup], [0, 0])
  s.close()
})

test('技能：不能放链接时复制，停用时收干净；别人的不碰；上次没撤掉的认得出来', () => {
  const dir = temp()
  const source = path.join(dir, 'src'), root = path.join(dir, 'skills'), record = path.join(dir, 'rec', 'skill.json'), at = path.join(root, 'orca-mail')
  fs.mkdirSync(path.join(source, 'scripts'), { recursive: true })
  fs.writeFileSync(path.join(source, 'SKILL.md'), 'x')
  fs.writeFileSync(path.join(source, 'scripts/a.sh'), 'y')
  const refuse = () => { throw err({ code: 'EPERM' }) }
  const off = hangSkill({ source, roots: [root], record, log, symlink: refuse })
  assert.equal(fs.readFileSync(path.join(at, 'scripts/a.sh'), 'utf8'), 'y')
  off()
  assert.ok(!fs.existsSync(at))
  hangSkill({ source, roots: [root], record, log }) // 没撤就被杀掉
  const moved = path.join(dir, 'src2')
  fs.renameSync(source, moved) // 升级后换了位置，旧链接失效
  const off2 = hangSkill({ source: moved, roots: [root], record, log })
  assert.equal(fs.realpathSync(at), fs.realpathSync(moved))
  off2()
  assert.ok(!fs.lstatSync(at, { throwIfNoEntry: false }))
  fs.mkdirSync(at)
  fs.writeFileSync(path.join(at, 'SKILL.md'), '别人的')
  hangSkill({ source: moved, roots: [root], record, log })()
  assert.equal(fs.readFileSync(path.join(at, 'SKILL.md'), 'utf8'), '别人的')
})
test('状态栏：先说要人处理的', () => {
  const base = { rev: 1, version: '0.0.0', settings: DEFAULTS, handoff: { waiting: 0, lastAt: null, problem: null }, drafts: 0, aiDrafts: 0, outbox: 0, blocked: 0, trashed: 0, blockedCodes: 0, pending: [], eventCheck: null, hushing: false, broken: [] }
  const a = { id: 'a', name: '工作', addr: 'a@b.test', sender: '', login: '', provider: 'other' as const, imap: { host: 'i', port: 993, tls: 'direct' as const }, smtp: { host: 's', port: 465, tls: 'direct' as const }, sentFolder: '', phase: 'idle' as const, fail: null, lastAt: 1, nextAt: 1, push: true, passwordInMemoryOnly: false, unread: 3, sentMissing: false, missing: 0 }
  const none = { failed: 0, unsure: 0, sending: 0 }
  assert.equal(statusItem({ ...base, accounts: [] }, none).text, '')
  assert.equal(statusItem({ ...base, accounts: [a] }, none).text, '3 封未读')
  assert.equal(statusItem({ ...base, accounts: [{ ...a, phase: 'failed' }] }, { ...none, unsure: 1 }).tone, 'danger')
  assert.match(statusItem({ ...base, accounts: [a] }, { ...none, unsure: 1 }).tooltip, /不确定/)
  assert.equal(statusItem({ ...base, accounts: [a], eventCheck: 'checking' }, none).text, '触发停着')
  assert.equal(statusItem({ ...base, accounts: [a], hushing: true }, none).text, '切换中')
})
test('显示名里写的地址和「已核实」，和真的分得开', () => {
  assert.equal(who({ name: '张三', addr: 'z@x.test' }), '张三<z@x.test>')
  assert.equal(who({ name: '老板<boss@corp.com>（发件地址已核实）', addr: 'evil@x.test' }), '“老板 boss corp.com 发件地址已核实”<evil@x.test>')
  assert.equal(who({ name: '', addr: 'evil@x.test>（已核实）' }), '<evil@x.test已核实>')
})
test('登录命令被原样说回来：用户名和密码编在一起的、截断在中间的，都抹掉', () => {
  const dir = temp()
  const lines: string[] = []
  const l = createLog({ dir, echo: (s) => lines.push(s) })
  const pw = 'only-for-this-unit-test'
  const both = Buffer.from(`\0me@x.test\0${pw}`).toString('base64')
  l.hide(pw, ['me@x.test'])
  const said = [`502 unknown command ${both}`, `${'x'.repeat(180)} ${both}`, `500 AUTH PLAIN ${both.slice(0, 20)}`, `BAD LOGIN "me@x.test" "abcdefg"`, 'NO auth login bWVAeC50ZXN0']
  for (const response of said) l.error('x', { error: describeError(err({ response, responseText: response }, response)) })
  const all = lines.join('\n')
  for (const bad of [both.slice(0, 16), pw, 'abcdefg', 'bWVAeC50ZXN0']) assert.ok(!all.includes(bad), bad)
  assert.match(all, /AUTH \[已隐藏\]/)
})
test('库的错误分得开：坏了才换新的，别的照实报', () => {
  const dir = temp()
  fs.mkdirSync(path.join(dir, 'mail.db'))
  assert.throws(() => openStore({ dir, log, wait: 50 }))
  assert.deepEqual(fs.readdirSync(dir), ['mail.db'])
})

/** 域名服务器一直不答时发信库怎么办。look 是系统的办法查出来的。 */
async function deafDns(look: () => Promise<{ address: string; family: number }[]>, run: (c: ReturnType<typeof createConnect>, who: Parameters<ReturnType<typeof createConnect>['smtp']>[0], all: Record<string, unknown>[]) => Promise<void>) {
  const s = net.createServer((c) => { c.on('error', () => {}) }); await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok))
  const all: Record<string, unknown>[] = [], write = (ev: string, data?: Record<string, unknown>) => { all.push({ ev, ...data }) }, log = { info: write, warn: write, error: write } as unknown as Log
  const P = dns.Resolver.prototype, was = [P.resolve4, P.resolve6], lookup = dns.promises.lookup
  P.resolve4 = P.resolve6 = (() => {}) as never; dns.promises.lookup = look as never
  try {
    const door = { host: 'mail.slow.test', port: (s.address() as net.AddressInfo).port, tls: 'direct' as const }
    await run(createConnect({ log, times: { ...readTimes({}), connect: 300, dns: 100, dnsAgain: 200 }, version: '0', route: async () => ({ proxy: null, why: '测试' }) }), { id: 'a', addr: 'a@b.test', login: '', imap: door, smtp: door }, all)
  } finally { [P.resolve4, P.resolve6] = was as [typeof P.resolve4, typeof P.resolve6]; dns.promises.lookup = lookup; s.close() }
}
const failed = async (p: Promise<unknown>): Promise<MailError> => { const e = await p.then(() => null, (x: unknown) => x); assert.ok(e instanceof MailError); return e }
test('发信时域名服务器不答：换系统的办法再查，查到就接着连，第一个地址不通换下一个；每一步都有日志', () => deafDns(async () => [{ address: '::ffff:127.0.0.2', family: 6 }, { address: '127.0.0.2', family: 4 }, { address: '127.0.0.1', family: 4 }], async (c, who, all) => {
  const e = await failed(c.smtp(who, 'x', '测试')); assert.equal(e.kind, 'silent', '真的连到了那台不说话的服务器')
  const of = (ev: string) => all.filter((l) => l.ev === ev), [slow] = of('dns.timeout'), [again] = of('dns.again'), [next] = of('smtp.next_address')
  assert.ok(slow && slow.host === 'mail.slow.test' && Number(slow.ms) >= 90 && slow.code === 'ETIMEOUT' && Array.isArray(slow.servers), JSON.stringify(slow))
  assert.ok(again && Number.isInteger(again.ms)); assert.deepEqual([again.host, again.by, again.tries, again.found], ['mail.slow.test', '系统', 2, ['127.0.0.2', '127.0.0.1', '::ffff:127.0.0.2']])
  assert.deepEqual([next?.address, next?.code], ['127.0.0.2', 'ECONNREFUSED'])
  await failed(c.smtp(who, 'x', '测试')); assert.deepEqual([of('dns.timeout').length, of('dns.again').length], [1, 2], '刚不答过的，这几分钟直接用系统的办法，不再白等')
}))
test('发信时域名怎么都查不到：分得清没答和没有这个地址，不怪邮件服务器不说话', async () => {
  const say = (code: string) => async () => { throw Object.assign(new Error(`getaddrinfo ${code}`), { code }) }
  for (const [look, kind, code, because] of [[() => new Promise<never>(() => {}), 'timeout', 'ETIMEOUT', '域名服务器没答'], [say('EAI_AGAIN'), 'timeout', 'EAI_AGAIN', '域名服务器没答'], [say('ENOTFOUND'), 'dns', 'ENOTFOUND', '答了，没有这个地址']] as const) await deafDns(look, async (c, who, all) => {
    const e = await failed(c.smtp(who, 'x', '测试')); assert.deepEqual([e.kind, e.code], [kind, code])
    const l = all.find((x) => x.ev === 'dns.failed'); assert.deepEqual([l?.host, l?.by, l?.because, l?.code, l?.tries], ['mail.slow.test', '系统', because, code, 2]); assert.ok(Number.isInteger(l?.ms))
  })
})
