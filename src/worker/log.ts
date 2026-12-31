// 日志：一行一条 JSON，同时写进 ~/.mail-orca/logs 和 Orca 自己的插件日志。
import fs from 'node:fs'
import path from 'node:path'

const KEEP_DAYS = 14

export type ErrorInfo = {
  name: string
  message: string
  code?: string
  address?: string
  cause?: ErrorInfo
  errors?: ErrorInfo[]
  /** 邮件服务器和邮件库给的线索。 */
  said?: Record<string, string>
}

type Loose = { name?: unknown; message?: unknown; code?: unknown; address?: unknown; port?: unknown; cause?: unknown; errors?: unknown } & Record<string, unknown>
/** 发信库把底层的码统一改成 ESOCKET，真正的在 originalCode 里；服务器的原话在 response 里。 */
const CLUES = ['originalCode', 'syscall', 'command', 'responseCode', 'response', 'responseStatus', 'responseText', 'serverResponseCode', 'timeoutType', 'authenticationFailed', 'tlsFailed', 'reason'] as const

/** 登记过的机密，和它们登录时编码成的样子。整个进程共用：描述错误时要先抹再截短，不然截一半就认不出了。 */
const hidden = new Set<string>()
/** 登录时编码成的样子。服务器有时只说回来一截，所以是其中一截的也抹掉。 */
const codes = new Set<string>()
const conceal = (s: string): string => {
  let out = s
  for (const v of hidden) for (const form of new Set([JSON.stringify(v).slice(1, -1), encodeURIComponent(v), v])) out = out.replaceAll(form, '[已隐藏]')
  return codes.size === 0 ? out : out.replace(/[A-Za-z0-9+/]{8,}/g, (s) => { for (const c of codes) if (c.includes(s) || s.includes(c)) return '[已隐藏]'; return s })
}
/** 有的服务器会把登录命令原样说回来，命令后面就是编码过的密码。后面的全部不要。 */
const noLogin = (s: string) => s.replace(/\b(AUTH(?:ENTICATE)?|LOGIN)\s[\s\S]*/, '$1 [已隐藏]').replace(/\b((?:auth(?:enticate)?)\s+(?:plain|login|cram-md5|xoauth2|oauthbearer|scram-\S+)|login\s+\S+@)[\s\S]*/i, (all, a: string) => (all.includes('[已隐藏]') ? all : `${a.split(/\s/)[0]} [已隐藏]`))
const say = (x: unknown, max: number) => noLogin(conceal(String(x))).slice(0, max)

/** 把错误连同它的 cause 一起摊开。只看 message 会丢掉真正的原因。 */
export function describeError(e: unknown, depth = 0): ErrorInfo {
  if (typeof e !== 'object' || e === null) return { name: typeof e, message: say(e, 500) }
  const x = e as Loose
  const info: ErrorInfo = { name: String(x.name ?? 'Error'), message: say(x.message ?? '', 500) }
  if (x.code !== undefined) info.code = String(x.code)
  if (x.address !== undefined) info.address = x.port === undefined ? String(x.address) : `${x.address}:${x.port}`
  const said = Object.fromEntries(CLUES.filter((k) => ['string', 'number', 'boolean'].includes(typeof x[k])).map((k) => [k, say(x[k], 200)]))
  if (Object.keys(said).length > 0) info.said = said
  if (depth < 4) {
    if (x.cause !== undefined && x.cause !== null) info.cause = describeError(x.cause, depth + 1)
    if (Array.isArray(x.errors)) info.errors = x.errors.slice(0, 5).map((i) => describeError(i, depth + 1))
  }
  return info
}

/** 方括号里的状态码也是服务器写的，写什么都行，所以只留标准里有的；别的看 said 里抹过的那一份。 */
const RESPONSE_CODE = /^(ALERT|AUTHENTICATIONFAILED|AUTHORIZATIONFAILED|EXPIRED|PRIVACYREQUIRED|CONTACTADMIN|NOPERM|INUSE|CORRUPTION|SERVERBUG|CLIENTBUG|CANNOT|LIMIT|OVERQUOTA|NONEXISTENT|UNAVAILABLE|PARSE|CAPABILITY|REFERRAL|WEBALERT|THROTTLED)$/i
/**
 * 登录那一步出的错：里面的原话一个字都不留，只留状态码和原因码。它可能把登录内容说回来，整个、半截、换个写法都有。
 * 抹干净的那一份另外由 said.ts 取，记在 said 里。
 * 返回一个新的错误，记日志和往外抛都用它，原来那个丢掉。
 */
export function withoutWords(e: unknown): unknown {
  if (typeof e !== 'object' || e === null) return e
  const x = e as Loose
  const spoke = ['response', 'responseText', 'responseCode', 'responseStatus', 'serverResponseCode', 'authenticationFailed'].some((k) => x[k] !== undefined)
  const kept = Object.fromEntries(['code', 'originalCode', 'syscall', 'address', 'port', 'responseCode', 'responseStatus', 'serverResponseCode', 'timeoutType', 'authenticationFailed', 'tlsFailed'].filter((k) => x[k] !== undefined && (k !== 'serverResponseCode' || RESPONSE_CODE.test(String(x[k])))).map((k) => [k, x[k]]))
  // SMTP 的步骤名（AUTH PLAIN、STARTTLS）是库自己的，只留认得的
  if (/^(CONN|EHLO|HELO|STARTTLS|AUTH(?: [A-Z0-9-]{1,16})?|API)$/.test(String(x.command))) kept.command = x.command
  const out = Object.assign(new Error(spoke ? '登录时服务器没有答应' : String(x.message ?? '')), kept, x.cause === undefined || x.cause === null ? {} : { cause: withoutWords(x.cause) }, Array.isArray(x.errors) ? { errors: x.errors.slice(0, 5).map(withoutWords) } : {})
  out.name = String(x.name ?? 'Error')
  return out
}

/** 最靠外的一个错误码；外层没有就往 cause 和 errors 里找。 */
export function errorCode(e: unknown): string | undefined {
  const find = (i: ErrorInfo): string | undefined =>
    i.said?.originalCode ?? i.code ?? (i.cause && find(i.cause)) ?? i.errors?.map(find).find((c) => c !== undefined)
  return find(describeError(e))
}

export type Log = {
  info(ev: string, data?: Record<string, unknown>): void
  warn(ev: string, data?: Record<string, unknown>): void
  error(ev: string, data?: Record<string, unknown>): void
  /** 登记一个机密；之后任何一条日志里出现它都会被抹掉。users 是和它一起登录的用户名：登录时两个会编码在一起。 */
  hide(value: string, users?: string[]): void
}

/** 地址只留首字母和域名。 */
export const maskAddresses = (s: string) => s.replace(/([\p{L}\p{N}])[\p{L}\p{N}._%+=-]*@([\p{L}\p{N}][\p{L}\p{N}.-]*)/gu, '$1***@$2')

const two = (n: number) => String(n).padStart(2, '0')
const dayName = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`

export function createLog(options: { dir: string; echo: (line: string) => void; now?: () => Date }): Log {
  const { dir, echo } = options
  const now = options.now ?? (() => new Date())
  let day = ''
  let broken = false

  const dropOld = (today: Date) => {
    const limit = dayName(new Date(today.getFullYear(), today.getMonth(), today.getDate() - KEEP_DAYS))
    for (const f of fs.readdirSync(dir)) {
      if (/^\d{4}-\d\d-\d\d\.log$/.test(f) && f.slice(0, 10) < limit) fs.rmSync(path.join(dir, f), { force: true })
    }
  }
  const clean = (line: string) => {
    return maskAddresses(conceal(line))
  }
  const write = (level: string, ev: string, data: Record<string, unknown> = {}) => {
    const at = now()
    const line = clean(JSON.stringify({ t: at.toISOString(), level, ev, ...data }))
    echo(line)
    try {
      const today = dayName(at)
      if (today !== day) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        dropOld(at)
        day = today
      }
      fs.appendFileSync(path.join(dir, `${today}.log`), line + '\n', { mode: 0o600 })
      broken = false
    } catch (e) {
      day = ''
      if (!broken) echo(JSON.stringify({ t: at.toISOString(), level: 'warn', ev: 'log.file_unwritable', dir, error: describeError(e) }))
      broken = true
    }
  }
  return {
    info: (ev, data) => write('info', ev, data),
    warn: (ev, data) => write('warn', ev, data),
    error: (ev, data) => write('error', ev, data),
    hide: (value, users = []) => {
      if (value.length < 4) return
      hidden.add(value)
      const coded = (s: string) => codes.add(Buffer.from(s).toString('base64').replace(/=+$/, ''))
      coded(value) // 登录时会编码成这样，或者和用户名编在一起
      for (const u of users) if (u) { coded(`\0${u}\0${value}`); coded(`${u}\0${u}\0${value}`) }
    }
  }
}
