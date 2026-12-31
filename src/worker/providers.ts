// 常见邮箱的服务器和「密码填什么」。来源见方案第 7 节。
import dns from 'node:dns'
import type { Door, Guess, Provider } from '../protocol.ts'
import { describeError, type Log } from './log.ts'

type Preset = { label: string; imap: Door; smtp: Door; help: string; note: string | null }
const direct = (host: string, port: number): Door => ({ host, port, tls: 'direct' })
const SLOW = '这家登录前没有说支持即时通知，可能只能隔一会儿看一次'
const ALI = '在邮箱网页版的安全设置里开了「三方客户端安全密码」就填它，没开填登录密码。默认不许别的软件登录，要先请公司的邮箱管理员放行'

export const PRESETS: Record<Exclude<Provider, 'other'>, Preset> = {
  aliyun: { label: '阿里企业邮箱', imap: direct('imap.qiye.aliyun.com', 993), smtp: direct('smtp.qiye.aliyun.com', 465), help: ALI, note: null },
  dingtalk: { label: '钉钉企业邮箱', imap: direct('imap.em.dingtalk.com', 993), smtp: direct('smtp.em.dingtalk.com', 465), help: ALI, note: '装了「钉钉」插件的话，两边都开会对同一封信提醒两次，关掉一边' },
  exmail: { label: '腾讯企业邮箱', imap: direct('imap.exmail.qq.com', 993), smtp: direct('smtp.exmail.qq.com', 465), help: '填「客户端专用密码」：在邮箱网页版的「设置 → 微信绑定」里生成。没开安全登录的填登录密码', note: null },
  qq: { label: 'QQ 邮箱', imap: direct('imap.qq.com', 993), smtp: direct('smtp.qq.com', 465), help: '不是 QQ 密码。在 QQ 邮箱网页版「设置 → 账号」里打开 IMAP/SMTP，生成 16 位授权码', note: null },
  netease: { label: '网易邮箱', imap: direct('imap.163.com', 993), smtp: direct('smtp.163.com', 465), help: '不是登录密码。在邮箱网页版「设置 → POP3/SMTP/IMAP」里打开 IMAP/SMTP，新增一个授权码', note: SLOW },
  'netease-qiye': { label: '网易企业邮箱', imap: direct('imap.qiye.163.com', 993), smtp: direct('smtp.qiye.163.com', 465), help: '在邮箱网页版的「设置 → 客户端授权密码」里生成；没有这一项的填登录密码', note: SLOW },
  icloud: { label: 'iCloud 邮箱', imap: direct('imap.mail.me.com', 993), smtp: { host: 'smtp.mail.me.com', port: 587, tls: 'starttls' }, help: '在 account.apple.com 的「登录与安全 → App 专用密码」里生成一个', note: SLOW },
  gmail: { label: 'Gmail', imap: direct('imap.gmail.com', 993), smtp: direct('smtp.gmail.com', 465), help: '先在 Google 账号里开两步验证，再生成 16 位「应用专用密码」填在这里', note: '在国内要开代理才连得上' }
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
const NO_MICROSOFT: Guess = { ok: false, label: '微软邮箱', why: '微软邮箱只允许用微软账号授权登录，这个版本还不支持' }

/** 网易几个域名的服务器名字跟着域名走。 */
function preset(provider: Exclude<Provider, 'other'>, domain: string): Guess {
  const p = PRESETS[provider]
  const own = provider === 'netease' && domain !== '163.com'
  return { ok: true, provider, ...p, ...(own ? { imap: direct(`imap.${domain}`, 993), smtp: direct(`smtp.${domain}`, 465) } : {}) }
}

export async function guess(addr: string, d: { log: Log; mx?: (domain: string) => Promise<string[]> }): Promise<Guess> {
  const domain = addr.trim().toLowerCase().split('@')[1] ?? ''
  const other: Guess = { ok: true, provider: 'other', label: '其他邮箱', imap: direct(domain && `imap.${domain}`, 993), smtp: direct(domain && `smtp.${domain}`, 465), help: '填邮箱的密码。有的邮箱要用单独的授权码，看邮箱网页版的设置', note: '没认出是哪家，服务器地址是猜的，请核对' }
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
