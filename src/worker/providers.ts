// 常见邮箱的服务器和「密码填什么」。来源见方案第 7 节。
import dns from 'node:dns'
import type { Door, Guess, Provider } from '../protocol.ts'
import type { Key } from '../ui/lang.js'
import { describeError, type Log } from './log.ts'

type Preset = { label: Key; imap: Door; smtp: Door; help: Key; note: Key | null }
const direct = (host: string, port: number): Door => ({ host, port, tls: 'direct' })

export const PRESETS: Record<Exclude<Provider, 'other'>, Preset> = {
  aliyun: { label: 'prov.aliyun', imap: direct('imap.qiye.aliyun.com', 993), smtp: direct('smtp.qiye.aliyun.com', 465), help: 'help.ali', note: null },
  dingtalk: { label: 'prov.dingtalk', imap: direct('imap.em.dingtalk.com', 993), smtp: direct('smtp.em.dingtalk.com', 465), help: 'help.ali', note: 'note.dingtalk' },
  exmail: { label: 'prov.exmail', imap: direct('imap.exmail.qq.com', 993), smtp: direct('smtp.exmail.qq.com', 465), help: 'help.exmail', note: null },
  qq: { label: 'prov.qq', imap: direct('imap.qq.com', 993), smtp: direct('smtp.qq.com', 465), help: 'help.qq', note: null },
  netease: { label: 'prov.netease', imap: direct('imap.163.com', 993), smtp: direct('smtp.163.com', 465), help: 'help.netease', note: 'note.slow' },
  'netease-qiye': { label: 'prov.netease-qiye', imap: direct('imap.qiye.163.com', 993), smtp: direct('smtp.qiye.163.com', 465), help: 'help.neteaseQiye', note: 'note.slow' },
  icloud: { label: 'prov.icloud', imap: direct('imap.mail.me.com', 993), smtp: { host: 'smtp.mail.me.com', port: 587, tls: 'starttls' }, help: 'help.icloud', note: 'note.slow' },
  gmail: { label: 'prov.gmail', imap: direct('imap.gmail.com', 993), smtp: direct('smtp.gmail.com', 465), help: 'help.gmail', note: 'note.gmail' }
}
/** 这几家在国内，不走代理。 */
export const DOMESTIC = /(^|\.)(aliyun\.com|dingtalk\.com|qq\.com|163\.com|126\.com|yeah\.net)$/

const BY_DOMAIN: Record<string, Exclude<Provider, 'other'>> = {
  'qq.com': 'qq', 'vip.qq.com': 'qq', 'foxmail.com': 'qq', '163.com': 'netease', '126.com': 'netease', 'yeah.net': 'netease',
  'icloud.com': 'icloud', 'me.com': 'icloud', 'mac.com': 'icloud', 'gmail.com': 'gmail', 'googlemail.com': 'gmail', 'dingtalk.com': 'dingtalk'
}
const BY_MX: [RegExp, Exclude<Provider, 'other'>][] = [
  [/(^|\.)(em\.dingtalk\.com|dingtalk\.com)$/, 'dingtalk'], [/(^|\.)(qiye\.aliyun\.com|mxhichina\.com|aliyun\.com)$/, 'aliyun'],
  [/(^|\.)(exmail\.qq\.com|mxbiz[12]\.qq\.com|biz\.mail\.qq\.com)$/, 'exmail'], [/(^|\.)(qiye\.163\.com|ym\.163\.com|qiye163mx\d*\.mxmail\.netease\.com|mxmail\.netease\.com)$/, 'netease-qiye'],
  [/(^|\.)(google\.com|googlemail\.com)$/, 'gmail'], [/(^|\.)icloud\.com$/, 'icloud']
]
const MICROSOFT = /^(outlook|hotmail|live|msn)\.[a-z.]+$/
const NO_MICROSOFT: Guess = { ok: false, label: 'prov.microsoft', why: 'help.microsoft' }

/** 网易几个域名的服务器名字跟着域名走。 */
function preset(provider: Exclude<Provider, 'other'>, domain: string): Guess {
  const p = PRESETS[provider]
  const own = provider === 'netease' && domain !== '163.com'
  return { ok: true, provider, ...p, ...(own ? { imap: direct(`imap.${domain}`, 993), smtp: direct(`smtp.${domain}`, 465) } : {}) }
}

export async function guess(addr: string, d: { log: Log; mx?: (domain: string) => Promise<string[]> }): Promise<Guess> {
  const domain = addr.trim().toLowerCase().split('@')[1] ?? ''
  const other: Guess = { ok: true, provider: 'other', label: 'prov.other', imap: direct(domain && `imap.${domain}`, 993), smtp: direct(domain && `smtp.${domain}`, 465), help: 'help.other', note: 'note.other' }
  if (MICROSOFT.test(domain)) return NO_MICROSOFT
  if (BY_DOMAIN[domain]) return preset(BY_DOMAIN[domain], domain)
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) return other
  // 公司自己的域名：看它的信是谁在收
  const mx = d.mx ?? (async (name) => (await dns.promises.resolveMx(name)).sort((a, b) => a.priority - b.priority).map((r) => r.exchange))
  const started = Date.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const hosts = (await Promise.race([mx(domain), new Promise<never>((_ok, no) => { timer = setTimeout(() => no(Object.assign(new Error('查收信记录太久'), { code: 'MX_TIMEOUT' })), 5_000) })])).map((h) => h.toLowerCase().replace(/\.$/, ''))
    const hit = hosts.flatMap((h) => BY_MX.filter(([re]) => re.test(h)).map(([, p]) => p))[0]
    d.log.info('guess.mx', { domain, hosts: hosts.slice(0, 3), provider: hit ?? null, ms: Date.now() - started })
    if (hosts.some((h) => /(^|\.)(outlook\.com|partner\.outlook\.cn)$/.test(h))) return NO_MICROSOFT
    return hit ? preset(hit, domain) : other
  } catch (e) {
    d.log.warn('guess.mx_failed', { domain, ms: Date.now() - started, then: '当成其他邮箱', error: describeError(e) })
    return other
  } finally {
    clearTimeout(timer)
  }
}
