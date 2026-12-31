// 本地测试邮件服务器：收信是容器里的 Dovecot（真实服务器常用的那一种），发信是 smtp-server，投进 Dovecot。
// 只听 127.0.0.1，端口随机，假账号假密码，stop() 时全部收掉。
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import tls from 'node:tls'
import { createTransport } from 'nodemailer'
import { SMTPServer } from 'smtp-server'
export const USER = 'xiaoming@example.test', PASS = 'fake-password-only-for-test', NAME = `mail-orca-spike-${process.pid}`
const sh = (c, a) => execFileSync(c, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(), pause = (ms) => new Promise((r) => setTimeout(r, ms))
const listen = (s) => new Promise((ok, no) => { s.once('error', no); s.listen(0, '127.0.0.1', () => ok(s.address().port)) })
/** 四张证书：好的、过期的、名字不对的（都由测试用的根证书签），和一张自签的。 */
export function certs(dir) {
  mkdirSync(dir, { recursive: true }); const f = (n) => path.join(dir, n), o = (...a) => sh('openssl', a)
  o('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', f('ca.key'), '-out', f('ca.crt'), '-days', '30', '-subj', '/CN=mail-orca test CA')
  writeFileSync(f('index.txt'), ''); writeFileSync(f('index.txt.attr'), 'unique_subject = no\n'); writeFileSync(f('serial'), '1000\n')
  // 用 openssl ca 签：旧版 openssl 的 x509 不能指定起止日期，做不出过期证书
  writeFileSync(f('ca.cnf'), `[ca]\ndefault_ca=d\n[d]\ndatabase=${f('index.txt')}\nserial=${f('serial')}\nnew_certs_dir=${dir}\ndefault_md=sha256\npolicy=p\n[p]\ncommonName=supplied\n`)
  const leaf = (n, san, dates) => { o('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', f(`${n}.key`), '-out', f(`${n}.csr`), '-subj', `/CN=${san}`); writeFileSync(f(`${n}.ext`), `subjectAltName=DNS:${san}\n`); o('ca', '-batch', '-notext', '-config', f('ca.cnf'), '-in', f(`${n}.csr`), '-cert', f('ca.crt'), '-keyfile', f('ca.key'), '-out', f(`${n}.crt`), '-extfile', f(`${n}.ext`), ...dates) }
  leaf('good', 'localhost', ['-days', '30']); leaf('wrong', 'mail.other.test', ['-days', '30']); leaf('expired', 'localhost', ['-startdate', '20250101000000Z', '-enddate', '20250201000000Z'])
  o('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', f('self.key'), '-out', f('self.crt'), '-days', '30', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost')
  return Object.fromEntries(['good', 'wrong', 'expired', 'self'].map((n) => [n, { cert: readFileSync(f(`${n}.crt`)), key: readFileSync(f(`${n}.key`)) }]).concat([['ca', readFileSync(f('ca.crt'), 'utf8')], ['caFile', f('ca.crt')]]))
}
export async function startServer(work) {
  rmSync(work, { recursive: true, force: true }); const c = certs(path.join(work, 'certs')), d = path.join(work, 'dovecot')
  mkdirSync(d, { recursive: true }); writeFileSync(path.join(d, 'tls.crt'), c.good.cert); writeFileSync(path.join(d, 'tls.key'), c.good.key); writeFileSync(path.join(d, 'z.conf'), 'auth_allow_cleartext = yes\nmail_max_userip_connections = 50\nimap_hibernate_timeout = 0\n')
  for (const x of ['tls.crt', 'tls.key', 'z.conf']) chmodSync(path.join(d, x), 0o644)
  sh('docker', ['run', '-d', '--rm', '--name', NAME, '--memory', '512m', '-e', `USER_PASSWORD={PLAIN}${PASS}`, '-v', `${d}/tls.crt:/etc/dovecot/ssl/tls.crt:ro`, '-v', `${d}/tls.key:/etc/dovecot/ssl/tls.key:ro`, '-v', `${d}/z.conf:/etc/dovecot/conf.d/z.conf:ro`, ...['31143', '31993', '31024'].flatMap((p) => ['-p', `127.0.0.1::${p}`]), 'dovecot/dovecot:latest'])
  const port = (p) => Number(sh('docker', ['port', NAME, `${p}/tcp`]).split('\n')[0].split(':').pop()), imap = port(31143), imaps = port(31993), lmtp = port(31024)
  for (let i = 0; ; i++) { const ok = await new Promise((r) => { const s = net.connect(imap, '127.0.0.1'); s.once('data', () => { s.destroy(); r(true) }); s.once('error', () => r(false)); s.once('close', () => r(false)) }); if (ok) break; if (i > 60) throw new Error('Dovecot 没起来：' + sh('docker', ['logs', NAME])); await pause(250) }
  const local = createTransport({ lmtp: true, host: '127.0.0.1', port: lmtp, secure: true, tls: { rejectUnauthorized: false }, pool: true, maxConnections: 4, maxMessages: Infinity })
  /** 像外面来的信一样投进收件箱。 */
  const deliver = (raw, to = USER) => local.sendMail({ envelope: { from: 'outside@example.test', to }, raw })
  const accepted = [], smtp = (secure) => new SMTPServer({ secure, ...c.good, authOptional: false, allowInsecureAuth: false, size: 30 * 1024 * 1024, logger: false, onAuth: (a, _s, cb) => (a.username === USER && a.password === PASS ? cb(null, { user: USER }) : cb(Object.assign(new Error('535 5.7.8 Error: authentication failed'), { responseCode: 535 }))), onData: (stream, s, cb) => { const got = []; stream.on('data', (x) => got.push(x)).on('end', () => { const raw = Buffer.concat(got); accepted.push({ secure: s.secure, bytes: raw.length, to: s.envelope.rcptTo.map((x) => x.address) }); deliver(raw).then(() => cb(null, 'queued'), cb) }) } })
  const s465 = smtp(true), s587 = smtp(false), s587bad = new SMTPServer({ secure: false, ...c.expired }); for (const s of [s465, s587, s587bad]) s.on('error', () => {}) // 证书测试里客户端会主动断开
  const smtps = await new Promise((r) => { const l = s465.listen(0, '127.0.0.1', () => r(l.address().port)) }), submission = await new Promise((r) => { const l = s587.listen(0, '127.0.0.1', () => r(l.address().port)) })
  const submissionExpired = await new Promise((r) => { const l = s587bad.listen(0, '127.0.0.1', () => r(l.address().port)) })
  const extra = [], conns = new Set(); let stuck = false
  /** 换一张证书的 IMAPS，或者改掉服务器说的话（例如不支持 IDLE）。dropAll() 用来模拟断网。 */
  const front = async (cert, edit = (s) => s) => { const s = tls.createServer({ ...cert }, (a) => { const b = net.connect(imap, '127.0.0.1'); conns.add(a); a.on('close', () => { conns.delete(a); b.destroy() }); b.on('close', () => a.destroy()); a.on('error', () => {}); b.on('error', () => {}); a.on('data', (x) => { if (!stuck) b.write(x) }); b.on('data', (x) => { if (!stuck) a.write(edit(x.toString('latin1')), 'latin1') }) }); s.on('tlsClientError', () => {}); extra.push(s); return listen(s) }
  const silent = net.createServer(() => {}); extra.push(silent)
  return { certs: c, deliver, accepted, ports: { imap, imaps, smtps, submission, submissionExpired, wrong: await front(c.wrong), expired: await front(c.expired), self: await front(c.self), noIdle: await front(c.good, (s) => s.replaceAll(' IDLE', '').replaceAll(' IMAP4rev2', '')), noTls: await (async () => { const s = net.createServer((a) => { const b = net.connect(imap, '127.0.0.1'); a.on('error', () => {}); b.on('error', () => {}); a.pipe(b); b.on('data', (x) => a.write(x.toString('latin1').replaceAll(' STARTTLS', ''), 'latin1')); b.on('close', () => a.destroy()); a.on('close', () => b.destroy()) }); extra.push(s); return listen(s) })(), flaky: await front(c.good), silent: await listen(silent) },
    /** 模拟电脑休眠、换网络以后的假死连接：没断开，但两边都收不到东西。 */
    freeze: (x) => { stuck = x },
    dropAll: () => { const n = conns.size; for (const x of conns) x.destroy(); return n },
    stop: async () => { local.close(); for (const s of extra) s.close(); for (const x of conns) x.destroy(); s465.close(); s587.close(); s587bad.close(); try { sh('docker', ['rm', '-f', NAME]) } catch (e) { console.error('容器没删掉', e.message) } } }
}
