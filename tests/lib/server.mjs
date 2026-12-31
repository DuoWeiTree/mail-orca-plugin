// 本地测试邮件服务器：收信是容器里的 Dovecot（真实服务器常用的那一种），发信是 smtp-server，投进 Dovecot。
// 只听 127.0.0.1，端口随机，假账号假密码，stop() 时全部收掉。
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import tls from 'node:tls'
import { ImapFlow } from 'imapflow'
import { createTransport } from 'nodemailer'
import { SMTPServer } from 'smtp-server'

export const USER = 'xiaoming@example.test'
export const PASS = 'fake-password-only-for-test'
const NAME = `mail-orca-test-${process.pid}`
const sh = (c, a) => execFileSync(c, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
// 客户端和代理的连接会被故意掐断，这时往里写的那一下没人接，不算测试出错
process.on('uncaughtException', (e) => { if (!['EPIPE', 'ECONNRESET'].includes(e.code)) throw e })
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms))
const listen = (s) => new Promise((ok, no) => { s.once('error', no); s.listen(0, '127.0.0.1', () => ok(s.address().port)) })

/** 好的、过期的、名字不对的（都由测试用的根证书签），一张自签的，一张由不认识的根证书签的。 */
function certs(dir) {
  mkdirSync(dir, { recursive: true })
  const f = (n) => path.join(dir, n)
  const o = (...a) => sh('openssl', a)
  const root = (n) => {
    o('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', f(`${n}.key`), '-out', f(`${n}.crt`), '-days', '30', '-subj', `/CN=mail-orca test ${n}`)
    writeFileSync(f(`${n}.txt`), '')
    writeFileSync(f(`${n}.txt.attr`), 'unique_subject = no\n')
    writeFileSync(f(`${n}.serial`), '1000\n')
    mkdirSync(f(`${n}.d`))
    // 用 openssl ca 签：旧版 openssl 的 x509 不能指定起止日期，做不出过期证书
    writeFileSync(f(`${n}.cnf`), `[ca]\ndefault_ca=d\n[d]\ndatabase=${f(`${n}.txt`)}\nserial=${f(`${n}.serial`)}\nnew_certs_dir=${f(`${n}.d`)}\ndefault_md=sha256\npolicy=p\n[p]\ncommonName=supplied\n`)
  }
  const leaf = (ca, n, san, dates) => {
    o('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', f(`${n}.key`), '-out', f(`${n}.csr`), '-subj', `/CN=${san}`)
    writeFileSync(f(`${n}.ext`), `subjectAltName=DNS:${san}\n`)
    o('ca', '-batch', '-notext', '-config', f(`${ca}.cnf`), '-in', f(`${n}.csr`), '-cert', f(`${ca}.crt`), '-keyfile', f(`${ca}.key`), '-out', f(`${n}.crt`), '-extfile', f(`${n}.ext`), ...dates)
  }
  root('ca')
  root('stranger')
  leaf('ca', 'good', 'localhost', ['-days', '30'])
  leaf('ca', 'wrong', 'mail.other.test', ['-days', '30'])
  leaf('ca', 'expired', 'localhost', ['-startdate', '20250101000000Z', '-enddate', '20250201000000Z'])
  leaf('stranger', 'unknown', 'localhost', ['-days', '30'])
  o('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', f('self.key'), '-out', f('self.crt'), '-days', '30', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost')
  return { ...Object.fromEntries(['good', 'wrong', 'expired', 'self', 'unknown'].map((n) => [n, { cert: readFileSync(f(`${n}.crt`)), key: readFileSync(f(`${n}.key`)) }])), ca: readFileSync(f('ca.crt'), 'utf8'), caFile: f('ca.crt') }
}

export async function startServer(work) {
  const c = certs(path.join(work, 'certs'))
  const d = path.join(work, 'dovecot')
  mkdirSync(d, { recursive: true })
  writeFileSync(path.join(d, 'tls.crt'), c.good.cert)
  writeFileSync(path.join(d, 'tls.key'), c.good.key)
  // 输错密码后 Dovecot 会让同一台电脑越等越久；测试里故意输错很多次，所以关掉
  // 本机的 inotify 名额用光时 Dovecot 退回定时查看，默认的间隔会让「来信马上通知」晚几秒
  writeFileSync(path.join(d, 'z.conf'), 'auth_allow_cleartext = yes\nmail_max_userip_connections = 50\nimap_hibernate_timeout = 0\nauth_failure_delay = 0\nmailbox_idle_check_interval = 1 s\nservice anvil {\n  unix_listener anvil-auth-penalty {\n    mode = 0\n  }\n}\n')
  for (const x of ['tls.crt', 'tls.key', 'z.conf']) chmodSync(path.join(d, x), 0o644)
  sh('docker', ['run', '-d', '--rm', '--name', NAME, '--memory', '512m', '-e', `USER_PASSWORD={PLAIN}${PASS}`, '-v', `${d}/tls.crt:/etc/dovecot/ssl/tls.crt:ro`, '-v', `${d}/tls.key:/etc/dovecot/ssl/tls.key:ro`, '-v', `${d}/z.conf:/etc/dovecot/conf.d/z.conf:ro`, ...['31143', '31993', '31024'].flatMap((p) => ['-p', `127.0.0.1::${p}`]), 'dovecot/dovecot:latest'])
  const drop = () => { try { sh('docker', ['rm', '-f', NAME]) } catch (e) { console.error('容器没删掉', e.message) } }
  let gone = false
  process.once('exit', () => { if (!gone) drop() }) // 测试中途出错也不留容器
  const port = (p) => Number(sh('docker', ['port', NAME, `${p}/tcp`]).split('\n')[0].split(':').pop())
  const imap = port(31143), imaps = port(31993), lmtp = port(31024)
  for (let i = 0; ; i++) {
    const ok = await new Promise((r) => { const s = net.connect(imap, '127.0.0.1'); s.once('data', () => { s.destroy(); r(true) }); s.once('error', () => r(false)); s.once('close', () => r(false)) })
    if (ok) break
    if (i > 80) throw new Error('Dovecot 没起来：' + sh('docker', ['logs', NAME]))
    await pause(250)
  }
  const local = createTransport({ lmtp: true, host: '127.0.0.1', port: lmtp, secure: true, tls: { rejectUnauthorized: false }, pool: true, maxConnections: 4, maxMessages: Infinity })
  /** 像外面来的信一样投进收件箱。 */
  const deliver = (raw, to = USER) => local.sendMail({ envelope: { from: 'outside@example.test', to }, raw })
  /** 用另一个客户端直接操作邮箱：标已读、删信、建文件夹、看已发送。 */
  const admin = async (job, user = USER) => {
    const x = new ImapFlow({ host: '127.0.0.1', port: imap, secure: false, doSTARTTLS: false, auth: { user, pass: PASS }, logger: false })
    x.on('error', () => {})
    await x.connect()
    try { return await job(x) } finally { await x.logout().catch(() => {}) }
  }

  // ---------- 发信 ----------
  // 收件人的名字决定服务器怎么捣乱：reject 不收这个人；full 说信太大；hang 收完不回答；drop 收完就断；cut 收一半就断；slow 慢慢收；keep 收下并自己存一份「已发送」
  const accepted = []
  const extra = []
  const conns = new Set()
  const tricks = (s) => new Set(s.envelope.rcptTo.map((x) => x.address.split('@')[0]))
  /** 不管密码对不对都不让登录，回这一句。 @type {((a: { username: string; password: string }) => string) | null} */
  let refusal = null
  const smtp = (options) => {
    const s = new SMTPServer({
      authOptional: false, allowInsecureAuth: false, size: 30 * 1024 * 1024, logger: false, disableReverseLookup: true, closeTimeout: 100, ...options,
      onAuth: (a, _s, cb) => (refusal ? cb(Object.assign(new Error(refusal(a)), { responseCode: 535 })) : a.username.endsWith('@example.test') && a.password === PASS ? cb(null, { user: a.username }) : cb(Object.assign(new Error('5.7.8 Error: authentication failed'), { responseCode: 535 }))),
      onRcptTo: (a, _s, cb) => (a.address.startsWith('reject') ? cb(Object.assign(new Error('5.1.1 no such user'), { responseCode: 550 })) : cb()),
      onData: (stream, session, cb) => {
        const how = tricks(session)
        const got = []
        let bytes = 0
        const cut = () => { for (const x of s.connections) if (x.session?.id === session.id || x.id === session.id) x._socket.destroy() }
        stream.on('data', (x) => { got.push(x); bytes += x.length; if (how.has('cut') && bytes > 200_000) cut() })
        if (how.has('slow')) { const step = () => { stream.pause(); setTimeout(() => { stream.resume(); setTimeout(step, 20) }, 80) }; step() }
        stream.on('end', () => {
          const raw = Buffer.concat(got)
          const it = { at: Date.now(), user: session.user, secure: session.secure, bytes: raw.length, from: session.envelope.mailFrom.address, to: session.envelope.rcptTo.map((x) => x.address), raw: raw.toString('latin1'), hello: session.hostNameAppearsAs }
          accepted.push(it)
          if (how.has('hang')) return
          if (how.has('drop')) return cut()
          if (how.has('full')) { accepted.pop(); return cb(Object.assign(new Error('5.3.4 message too big'), { responseCode: 552 })) }
          const store = how.has('keep') ? admin((x) => x.append('Sent', raw, ['\\Seen']), it.from) : Promise.resolve()
          store.then(() => (it.to.includes(USER) ? deliver(raw) : undefined)).then(() => cb(null, 'queued'), cb)
        })
      }
    })
    s.on('error', () => {}) // 证书测试里客户端会主动断开
    extra.push({ close: () => s.close() })
    return new Promise((ok) => { const l = s.listen(0, '127.0.0.1', () => ok(l.address().port)) })
  }

  // ---------- 会捣乱的收信入口 ----------
  let stuck = false
  /** 换一张证书的 IMAPS，或者改掉服务器说的话。dropAll() 用来模拟断网。 */
  const front = async (cert, edit = (s) => s) => {
    const s = tls.createServer({ ...cert }, (a) => {
      const b = net.connect(imap, '127.0.0.1')
      conns.add(a)
      a.on('close', () => { conns.delete(a); b.destroy() })
      b.on('close', () => a.destroy())
      a.on('error', () => {})
      b.on('error', () => {})
      a.on('data', (x) => { if (!stuck) b.write(x) })
      b.on('data', (x) => { if (!stuck) a.write(edit(x.toString('latin1')), 'latin1') })
    })
    s.on('tlsClientError', () => {})
    extra.push(s)
    return listen(s)
  }
  /** 开关能关掉的入口：关掉时直接断，像断网。 */
  let down = false
  let halfway = 0 // 大于 0 时，服务器再说这么多字节就断
  const flaky = await (async () => {
    const s = tls.createServer({ ...c.good }, (a) => {
      if (down) return a.destroy()
      const b = net.connect(imap, '127.0.0.1')
      conns.add(a)
      a.on('close', () => { conns.delete(a); b.destroy() })
      b.on('close', () => a.destroy())
      a.on('error', () => {})
      b.on('error', () => {})
      a.on('data', (x) => { if (!stuck) b.write(x) })
      b.on('data', (x) => { if (stuck) return; if (halfway > 0) { halfway -= x.length; if (halfway <= 0) { halfway = 0; down = true; return a.destroy() } } if (!a.write(x)) { b.pause(); a.once('drain', () => b.resume()) } })
    })
    s.on('tlsClientError', () => {})
    extra.push(s)
    return listen(s)
  })()
  /**
   * 不守规矩的入口：客户端说的每一句先问 meanRule。返回 { reply } 就直接替服务器回答，返回 { send } 就换成这一句再转过去。
   * 用来模拟：拒绝某个命令、少给几封、把登录命令原样说回来。
   */
  let meanRule = () => undefined
  const mean = await (async () => {
    const s = tls.createServer({ ...c.good }, (a) => {
      const b = net.connect(imap, '127.0.0.1')
      conns.add(a)
      a.on('close', () => { conns.delete(a); b.destroy() })
      b.on('close', () => a.destroy())
      a.on('error', () => {})
      b.on('error', () => {})
      a.on('data', (x) => {
        const line = x.toString('latin1')
        const [tag, ...rest] = line.trimEnd().split(' ')
        const r = meanRule(rest.join(' '), tag)
        if (r?.reply !== undefined) a.write(`${r.reply.replaceAll('TAG', tag)}\r\n`, 'latin1')
        else b.write(r?.send !== undefined ? `${tag} ${r.send}\r\n` : line, 'latin1')
      })
      b.on('data', (x) => a.write(x))
    })
    s.on('tlsClientError', () => {})
    extra.push(s)
    return listen(s)
  })()
  /** 嘴上说会通知（能力里有 IDLE），其实从来不说来了新信；重新打开收件箱才看得到。 */
  const deaf = await (async () => {
    const s = tls.createServer({ ...c.good }, (a) => {
      const b = net.connect(imap, '127.0.0.1')
      let last = ''
      conns.add(a)
      a.on('close', () => { conns.delete(a); b.destroy() })
      b.on('close', () => a.destroy())
      a.on('error', () => {})
      b.on('error', () => {})
      a.on('data', (x) => { last = x.toString('latin1'); b.write(x) })
      b.on('data', (x) => { const s = x.toString('latin1'), t = /^(\S+ (IDLE|NOOP)|DONE)/.test(last) ? s.replace(/^\* \d+ (EXISTS|RECENT)\r\n/gm, '') : s; if (t) a.write(t, 'latin1') })
    })
    s.on('tlsClientError', () => {})
    extra.push(s)
    return listen(s)
  })()
  const noTls = net.createServer((a) => {
    const b = net.connect(imap, '127.0.0.1')
    a.on('error', () => {})
    b.on('error', () => {})
    a.pipe(b)
    b.on('data', (x) => a.write(x.toString('latin1').replaceAll(' STARTTLS', ''), 'latin1'))
    b.on('close', () => a.destroy())
    a.on('close', () => b.destroy())
  })
  const silentConns = new Set()
  const silent = net.createServer((s) => { silentConns.add(s); s.on('error', () => {}); s.on('close', () => silentConns.delete(s)) })
  extra.push(noTls, silent)

  const ports = {
    imap, imaps, flaky, mean, deaf, silent: await listen(silent), noTls: await listen(noTls),
    wrong: await front(c.wrong), expired: await front(c.expired), self: await front(c.self), unknown: await front(c.unknown),
    noIdle: await front(c.good, (s) => s.replaceAll(' IDLE', '').replaceAll(' IMAP4rev2', '')),
    noMove: await front(c.good, (s) => s.replaceAll(' MOVE', '').replaceAll(' IMAP4rev2', '')), // 只能复制再清除
    plain: await front(c.good, (s) => s.replaceAll(' MOVE', '').replaceAll(' IMAP4rev2', '').replaceAll(' UIDPLUS', '')), // 连单独清除几封都不会
    noMap: await front(c.good, (s) => s.replace(/\[COPYUID [^\]]*\] ?/g, '')), // 移完不说新编号
    smtps: await smtp({ secure: true, ...c.good }), submission: await smtp({ secure: false, ...c.good }),
    smtpExpired: await smtp({ secure: true, ...c.expired }), smtpWrong: await smtp({ secure: true, ...c.wrong }), smtpSelf: await smtp({ secure: true, ...c.self }),
    smtpNoTls: await smtp({ secure: false, ...c.good, hideSTARTTLS: true, disabledCommands: ['STARTTLS'] })
  }
  return {
    certs: c, deliver, admin, accepted, ports,
    /** 假死：没断开，但两边都收不到东西（电脑休眠、换网络以后常见）。 */
    freeze: (x) => { stuck = x },
    /** 见 meanRule。不传就恢复正常。 */
    mean: (rule = () => undefined) => { meanRule = rule },
    /** 发信登录一律拒绝，回 say 给的话。不传就恢复正常。 */
    refuse: (say = null) => { refusal = say },
    /** 断网和恢复。 */
    offline: (x) => { down = x; if (x) for (const s of conns) s.destroy() },
    /** 再收这么多字节就断网。 */
    cutAfter: (bytes) => { halfway = bytes },
    dropAll: () => { const n = conns.size; for (const x of conns) x.destroy(); return n },
    stop: async () => {
      local.close()
      for (const s of extra) s.close()
      for (const x of [...conns, ...silentConns]) x.destroy()
      drop()
      gone = true
    }
  }
}
