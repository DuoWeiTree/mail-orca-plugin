// 连收信和发信的服务器。每次都记：连的谁、做什么、多久、怎么失败的。必须加密，证书不对就不连。
import dns from 'node:dns/promises'
import net from 'node:net'
import tls from 'node:tls'
import type { SavedAccount } from '../../protocol.ts'
import { MailError, toFail } from '../fail.ts'
import { describeError, errorCode, withoutWords, type Log } from '../log.ts'
import { certHint, serverSaid } from '../said.ts'
import type { Route } from '../system/proxy.ts'
import type { Times } from '../times.ts'
import { mailLib, type Imap, type Smtp } from './lib.ts'

export type Who = Pick<SavedAccount, 'id' | 'addr' | 'login' | 'imap' | 'smtp'>
export type Connect = {
  imap(who: Who, password: string, what: string): Promise<Imap>
  smtp(who: Who, password: string, what: string): Promise<Smtp>
}
export const canPush = (x: Imap) => x.capabilities.has('IDLE') || x.capabilities.has('IMAP4rev2')

/**
 * 公司自建邮箱的证书常常只装在系统里，而 Bun 和 Electron 都只认自带的那一份，所以要自己加进去。只影响这个后台进程。
 * 要多占约 2 MB，大多数邮箱用不上，所以等到有证书不被认可时才加，加完再连一次。
 * （Bun 只在设了环境变量 SSL_CERT_FILE 时才读那个文件，平时没人设；在隔离的 Orca 里实测连不上过。）
 */
let trusted = false
function trustSystem(log: Log): void {
  trusted = true
  try {
    const all = (['bundled', 'system', 'extra'] as const).map((k) => tls.getCACertificates(k))
    tls.setDefaultCACertificates([...new Set(all.flat())])
    log.info('tls.trust', { bundled: all[0]!.length, system: all[1]!.length, extra: all[2]!.length })
  } catch (e) {
    log.warn('tls.system_failed', { error: describeError(e), then: '只认自带的证书；公司自建的邮箱可能连不上' })
  }
}

/** 发信库问域名服务器等到超时以后，这么久里直接用系统的办法查。 */
const DEAF = 300_000
/** 端口开没开，只敲门，不说话。 */
const answers = (host: string, port: number, ms: number) => new Promise<boolean>((ok) => {
  const s = net.connect({ host, port, timeout: ms })
  const end = (is: boolean) => { s.destroy(); ok(is) }
  s.once('connect', () => end(true)).once('timeout', () => end(false)).once('error', () => end(false)) // 敲不开的原因就是刚才那个错，已经要记了
})

/** 证书不被认可，是在握手时查出来的，这时密码还没发出去，加上系统证书再连一次没有风险。 */
const orWithSystem = async <T>(log: Log, connect: () => Promise<T>): Promise<T> => {
  const had = trusted
  try {
    return await connect()
  } catch (e) {
    if (had || !(e instanceof MailError) || e.kind !== 'cert-untrusted') throw e
    if (!trusted) trustSystem(log)
    return connect()
  }
}

export function createConnect(d: { log: Log; times: Times; version: string; route: (host: string) => Promise<Route> }): Connect {
  const { log, times } = d
  /** 填的地址在域名系统里指向谁。只为了把提示说准，查不到就算了。 */
  const realName = async (host: string): Promise<string> => {
    if (net.isIP(host) || !host.includes('.')) return ''
    const at = Date.now()
    try {
      const [name = ''] = await new dns.Resolver({ timeout: 1_500, tries: 1 }).resolveCname(host)
      log.info('dns.cname', { host, name, ms: Date.now() - at })
      return name
    } catch (e) { log.info('dns.cname_none', { host, ms: Date.now() - at, code: errorCode(e), then: '照证书上的名字猜' }); return '' }
  }
  /** 发信库问不到域名服务器的那些地址，和到什么时候为止直接用系统的办法查，免得每次发信都白等一遍。 */
  const deaf = new Map<string, number>()
  /**
   * 换系统的办法查域名，和收信、浏览器走同一条路：会看本机的对照表，一台域名服务器不答会问下一台。IPv4 在前。
   * 发信库自己查的时候 IPv4、IPv6 两样都要等到，有一样不答就整个算失败，所以会偶尔失败。
   */
  const systemLookup = async (host: string, tries: number): Promise<string[]> => {
    const at = Date.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const all = await Promise.race([dns.lookup(host, { all: true }), new Promise<never>((_, no) => { timer = setTimeout(() => no(Object.assign(new Error('系统查域名一直没有回话'), { code: 'ETIMEOUT' })), times.dnsAgain) })])
      const found = all.sort((a, b) => a.family - b.family).map((a) => a.address)
      log.info('dns.again', { host, by: '系统', found: found.slice(0, 5), ms: Date.now() - at, tries })
      return found.slice(0, 3)
    } catch (e) {
      const code = errorCode(e)
      log.error('dns.failed', { host, by: '系统', ms: Date.now() - at, tries, because: code === 'ENOTFOUND' ? '答了，没有这个地址' : code === 'ETIMEOUT' || code === 'EAI_AGAIN' ? '域名服务器没答' : '查的时候出错', code, error: describeError(e) })
      throw e
    } finally { clearTimeout(timer) }
  }
  const begin = async (side: 'imap' | 'smtp', who: Who, password: string, what: string) => {
    const door = who[side]
    const route = await d.route(door.host)
    const started = Date.now()
    const about = () => ({ account: who.id, host: door.host, port: door.port, tls: door.tls, what, via: route.proxy ? `代理 ${route.proxy.host}` : '直连', ms: Date.now() - started })
    const wrong = async (raw: unknown, address = door.host): Promise<never> => {
      const e = raw instanceof MailError ? raw : withoutWords(raw)
      let fail = toFail(e, side)
      const said = raw instanceof MailError ? '' : serverSaid(raw, side, password, [who.login, who.addr], (how) => log.warn(`${side}.said_withheld`, { ...about(), form: how, why: '服务器的原话因为疑似带密码没记，只留状态码' }))
      const cert = fail.kind === 'cert-name' ? certHint(raw, side, door.host, route.proxy ? '' : await realName(door.host)) : null
      // 直接加密的端口上，「连不上」和「连上了不说话」库报的是同一个错，自己再敲一次门分清楚
      // ETIMEOUT 是发信库在问域名服务器时等到超时，还没轮到邮件服务器，不能怪它不说话
      if (fail.kind === 'timeout' && fail.code !== 'ETIMEOUT' && door.tls === 'direct' && !route.proxy && await answers(address, door.port, Math.min(5_000, times.connect))) fail = { ...fail, kind: 'silent' }
      // 走代理时，连不上的是代理，不是邮件服务器
      if (route.proxy && ['dns', 'refused', 'timeout'].includes(fail.kind)) fail = { ...fail, kind: 'proxy' }
      log.error(`${side}.connect_failed`, { ...about(), why: route.why, kind: fail.kind, code: fail.code, ...(said && { said }), ...(cert && { cert }), error: describeError(e) })
      throw Object.assign(new MailError(fail.kind, fail.code ?? 'UNKNOWN', `连不上 ${door.host}:${door.port}`, e), { ...(said && { said }), ...(cert && { cert }) })
    }
    return { door, route, about, wrong }
  }

  const abilities = new Map<string, string>()
  const self: Connect = {
    async imap(who, password, what) {
      const { ImapFlow } = await mailLib()
      const { door, route, about, wrong } = await begin('imap', who, password, what)
      const x = new ImapFlow({
        host: door.host, port: door.port, secure: door.tls === 'direct',
        ...(door.tls === 'starttls' ? { doSTARTTLS: true } : {}), // 不写明的话，服务器不支持时库会悄悄用明文登录
        ...(route.proxy ? { proxy: route.proxy.href } : {}),
        auth: { user: who.login || who.addr, pass: password },
        clientInfo: { name: 'orca-mail', version: d.version }, // 163 要求登录后报身份
        tls: { rejectUnauthorized: true }, // 本来就是这样，写明免得以后被改掉
        logger: false, // 库自带的通信记录里有信的内容
        connectionTimeout: times.connect, greetingTimeout: times.connect, socketTimeout: times.silence,
        disableAutoIdle: true, disableCompression: true, disableBinary: true // 后两个：存信时要自己往连接里写（append.ts）
      })
      let last: unknown
      let spoke = Date.now()
      let inside = false
      x.on('error', (raw) => { const e = inside ? raw : withoutWords(raw); last = e; log.warn('imap.trouble', { ...about(), error: describeError(e) }) })
      x.on('response', () => { spoke = Date.now() })
      try {
        await x.connect()
      } catch (e) {
        x.close()
        return wrong(e)
      }
      inside = true
      log.info('imap.connected', { ...about(), push: canPush(x) })
      // 服务器说自己会什么：只记能力的名字，和上次说的一样就不重复记
      const can = [...x.capabilities.keys()].filter((k) => /^[\w=+.:/-]{1,40}$/.test(k)).slice(0, 80).join(' ')
      if (abilities.get(door.host) !== can) { abilities.set(door.host, can); log.info('imap.can', { host: door.host, port: door.port, can }) }
      const leave = x.logout.bind(x)
      x.logout = async () => { x.leaving = true; await leave() }
      // 库在断开时只说「已关闭」，不给原因，所以把最后一个错误和最后一次说话的时间一起记下来
      x.on('close', () => { if (!x.leaving) log.warn('imap.dropped', { ...about(), quietMs: Date.now() - spoke, last: last === undefined ? null : describeError(last) }) })
      return x
    },

    async smtp(who, password, what) {
      const { SMTPConnection, httpProxyClient } = await mailLib()
      const { door, route, about, wrong } = await begin('smtp', who, password, what)
      /** host 是真去连的地方：平时就是域名，由发信库自己查；查不到时是我们查来的 IP。 */
      const open = async (host: string, socket?: unknown): Promise<Smtp> => {
        const x = new SMTPConnection({
          host, port: door.port, secure: door.tls === 'direct', requireTLS: door.tls === 'starttls',
          ...(socket ? { connection: socket } : {}),
          tls: { rejectUnauthorized: true, ...(net.isIP(door.host) ? {} : { servername: door.host }) }, name: '[127.0.0.1]', // 证书一直按填的域名核对。不把这台电脑的名字告诉服务器。填的是 IP 时不能带 servername，Bun 会直接报错
          dnsTimeout: times.dns, connectionTimeout: times.connect, greetingTimeout: times.connect, socketTimeout: times.sendAnswer, logger: false
        })
        try {
          await new Promise<void>((ok, no) => {
            x.on('error', no) // 连上以后的错误由正在做的那一步拿到；这里留着监听，免得没人接就退出
            x.once('end', () => no(new MailError('network', 'ECONNECTION', '服务器断开了连接')))
            x.connect((e) => {
              if (e) return no(e)
              spoke = true
              x.login({ user: who.login || who.addr, pass: password }, (bad) => (bad ? no(bad) : ok()))
            })
          })
          return x
        } catch (e) { x.close(); throw e }
      }
      /** 已经和服务器说上话了：这以后再出错就不换地址重来，免得多登录一次。 */
      let spoke = false
      let address = door.host
      const bySystem = async (tries: number): Promise<Smtp> => {
        const all = await systemLookup(door.host, tries), began = Date.now()
        for (const [i, one] of all.entries()) {
          address = one
          try { return await open(address) } catch (e) {
            if (spoke || i === all.length - 1 || Date.now() - began >= times.connect) throw e // 等满一次的就不再换了，免得人等几倍的时间
            log.warn('smtp.next_address', { ...about(), address, code: errorCode(e), error: describeError(withoutWords(e)), then: `换下一个地址，还有 ${all.length - 1 - i} 个` })
          }
        }
        throw Object.assign(new Error('系统没有给出地址'), { code: 'ENOTFOUND' })
      }
      try {
        const socket = route.proxy && await new Promise((ok, no) => httpProxyClient(route.proxy!.href, door.port, door.host, { timeout: times.connect }, (e, s) => (e ? no(e) : ok(s))))
        let x: Smtp
        if (!socket && (deaf.get(door.host) ?? 0) > Date.now()) x = await bySystem(1)
        else try { x = await open(door.host, socket) } catch (e) {
          if (errorCode(e) !== 'ETIMEOUT' || spoke || socket) throw e
          deaf.set(door.host, Date.now() + DEAF)
          log.warn('dns.timeout', { host: door.host, by: '发信库', servers: dns.getServers(), ms: about().ms, code: 'ETIMEOUT', because: '域名服务器没答，还没轮到邮件服务器', then: '改用系统的办法再查一次', error: describeError(withoutWords(e)) })
          x = await bySystem(2)
        }
        log.info('smtp.connected', about())
        return x
      } catch (e) {
        return wrong(e, address)
      }
    }
  }
  return {
    imap: (...a) => orWithSystem(log, () => self.imap(...a)),
    smtp: (...a) => orWithSystem(log, () => self.smtp(...a))
  }
}
