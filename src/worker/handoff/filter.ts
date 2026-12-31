// 一封新信要不要交给 bot。从上往下，先中先定。只看信头，不猜话术，不问 AI。只决定交不交，信永远在收件箱里。
import type { BlockedWhy, Settings } from '../../protocol.ts'
import type { MailRow } from '../store.ts'
import { people } from '../store.ts'
import { reason, reasonOf } from '../../ui/lang.js'

/** 收信时从信头里认出来的记号，存在库里，过滤时不用再去服务器取。 */
type Sign = 'report' | 'bounce' | 'replied' | 'auto' | 'list' | 'unsub' | 'bulk' | 'spam'
export function signsOf(head: (name: string) => string, type: string): string {
  const auto = head('auto-submitted').trim().toLowerCase()
  const precedence = head('precedence').trim().toLowerCase()
  const has: Record<Sign, boolean> = {
    report: /^multipart\/report/i.test(type),
    bounce: head('return-path').trim() === '<>',
    replied: auto.startsWith('auto-replied'),
    auto: auto !== '' && !/^no\b/.test(auto),
    list: head('list-id') !== '' || precedence === 'list',
    unsub: head('list-unsubscribe') !== '',
    bulk: precedence === 'bulk' || precedence === 'junk',
    spam: /^yes/i.test(head('x-spam-flag').trim())
  }
  return Object.entries(has).filter(([, on]) => on).map(([k]) => k).join(' ')
}

/** detail 是哪一句的名字，见 lang.js 的 reason。 */
export type Verdict = { why: BlockedWhy; detail: string }
export type Facts = {
  /** 我在这个插件里的所有地址。 */
  me: string[]
  /** 收到这封信的邮箱的地址。 */
  mine: string[]
  /** 往来过：我给 TA 发过信。 */
  known: boolean
  filter: Settings['filter']
}
const lower = (s: string) => s.trim().toLowerCase()
/** 「xiaoming+shop@…」也是 xiaoming 的地址。 */
export const plain = (addr: string) => lower(addr).replace(/\+[^@]*@/, '@')

/** 人写的规则：完整地址；@域名 或 域名（连同下级域名）；别的都当主题里的词。返回命中的那一条。 */
export function matching(rules: string[], m: { fromAddr: string; subject: string }): string | null {
  const from = lower(m.fromAddr)
  const domain = from.split('@')[1] ?? ''
  const subject = lower(m.subject)
  return rules.find((rule) => {
    const r = lower(rule)
    if (!r) return false
    if (/^[^@\s]+@[^@\s]+$/.test(r)) return from === r
    const d = /^@?((?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]+)$/u.exec(r)?.[1]
    if (d) return domain === d || domain.endsWith(`.${d}`)
    return subject.includes(r)
  }) ?? null
}

// ---------- 验证码 ----------
// 分两级。明确的（sure）：除了登录验证，平常没人这么写，加进「绝不拦」也照拦。
// 两可的（maybe）：发票有校验码，酒店有确认码，会议有入会密码。要么同一封里有登录、有效期、「请勿告诉他人」这类话，要么整封信就只有这一句，才算；
// 出现发票、订单、预订这类字样就不算，除非还写着「请勿告诉他人」「5 分钟内有效」这种只有登录码才写的话（STRONG）：两头冲突时宁可多拦，人能放行，漏给 bot 的码收不回来；人把对方加进「绝不拦」的，也不算。
const SURE = '(?<!发票|取件|收货|提货)验证码|驗證碼|动态码|动态密码|动态口令|一次性密码|一次性口令|(?:登[录陆]|身份|安全)验证(?=[\\s:：是为]*\\d)|登[录陆]码|登入碼|短信口令|verification code|is your (?:[\\w-]+ ){0,3}verification\\b|one[- ]?time (?:pass)?code|one[- ]?time (?:password|pin)|\\botp\\b|(?:log[- ]?in|sign[- ]?in|2fa) code|認証コード|인증번호|인증 ?코드'
const MAYBE = '校验码|校驗碼|认证码|確認碼|确认码|登[录陆]口令|安全码|安全碼|安全代码|授权代码|授权码|激活码|临时密码|[您你]的代[码碼]|登[录陆]代码|(?:apple (?:id|account)|steam guard) code|security code|passcode|\\bpin\\b(?: code)?|(?:confirmation|authentication|auth|access|your) code|(?<![a-z] )\\bcode(?=\\s*[:：])|c[óo]digo(?: es)?|ihr code(?: lautet)?|確認コード|보안 ?코드'
/** 「Your Uber code is 7392」「WhatsApp code: 739-204」：中间那个词是牌子。牌子列不完，所以反过来列做生意时常见的那些「什么 code」，它们不算。 */
const TRADE = '(?<!\\b(?:orders?|items?|samples?|products?|projects?|parts?|models?|styles?|batch|lot|tracking|pick-?up|collection|badge|invoice|booking|reservation|flight|hotel|supplier|vendor|customer|client|buyer|company|branch|bank|swift|tax|cost|budget|po|sku|hs|zip|postal|post|area|country|region|city|colou?r|size|material|fabric|design|factory|warehouse|container|shipment|shipping|delivery|courier|door|gate|building|entry|visitor|room|locker|wi-?fi|dress|qr|bar|source|error|status|exit|promo(?:tion(?:al)?)?|discount|coupon|voucher|gift|referral|offer|class|course|team|group|event|ticket|warranty|serial|registration|reference|ref|test|sort|department|dept|staff|employee|member(?:ship)?)[ -])'
/** 有 your 的，和别的两可的一样看；没有 your 的（下面 WORD 的第二组），还要有强证据才算。 */
const YOURS = `(?<=\\byour (?:[\\w.&'-]+ ){1,3})${TRADE}code(?=\\s*(?:is\\b|:))`
const BRAND = `(?<=[a-z0-9] )${TRADE}code(?=\\s*(?:is\\b|:))`
const LOGIN = /登[录陆入]|注册|绑定|找回|重置|身份|有效期|内有效|后失效|过期|(?:请勿|不要|切勿|勿)[^。\n]{0,8}(?:告诉|告知|泄露|透露|转发|提供)|log(?:ging)? ?in|sign(?:ing)?[- ]?in|expires?\b|valid for|(?:do not|don't|never) share|two[- ]factor|\b2fa\b|verify your/i
const BUSINESS = /发票|订单|订购|订房|预订|预定|预约|行程|航班|机票|车票|酒店|入住|快递|取件|物流|运单|提货|发货|收货|货单|合同|报价|采购|对账|付款|保修|序列号|展会|凭此|会议|门禁|前台|开户|税|经办|代码证|invoice|\borders?\b(?! to\b)|\bbook(?:ed|ing)\b|reservation|itinerary|flight|hotel|check[- ]?in\b|shipment|shipping|tracking|parcel|meeting|zoom|warranty|receipt|purchase|contract|quotation|conduct|\b(?:hs|zip|postal|area|promo|swift|sku|discount|coupon) code/i
/** 强证据：叫人别告诉别人、几分钟就失效、说清了是登录哪里、「某某账号的 security code」。只有登录码才这么写，所以压过上面那些谈生意的词。 */
const STRONG = new RegExp([
  '(?:请勿|不要|切勿|勿|别)(?:将|把)?[^。，,\\n]{0,8}(?:告诉|告知|泄露|透露|提供给|转发给?)(?:他人|别人|任何人|其他人|第三方)?(?=[。.!！,，;；\\s]|$)',
  "(?:do not|don't|never) (?:share|give|forward|disclose)(?: (?:it|this|that|your|the)(?: \\w+)?)?(?: (?:with|to) (?:anyone|anybody|others))?(?=[.!,;]|\\s*$)",
  "(?:do not|don't|never) share (?:this|your|the) (?:[\\w-]+ )?code",
  '\\d+ ?(?:分钟|分鐘|秒)(?:钟)?(?:之?内|以内|后)?(?:有效|失效|过期|過期)', '(?:valid for|expires? (?:in|after)|within) (?:the next )?\\d+ ?(?:min|sec)',
  '(?:sign(?:ing)?|log(?:ging)?)[- ]?in to (?!manage|view|see|check|confirm|download|track|the (?:delivery|visitor))', '正在登[录陆]', '用于登[录陆]',
  'security code for (?:the|your) [^.]{0,40}\\baccount\\b', "is your (?!(?:booking|order|reservation|hotel|flight|delivery|pickup|appointment)\\b)(?:[\\w'-]+ ){1,3}(?:confirmation|security|access) code"
].join('|'), 'i')
/** 主题里写着明确的词就算，不用有数字：数字多半在正文里。后面接着「功能、页面」这类的，是在谈这件事，不是发码。 */
const SUBJECT = new RegExp(`(?:${SURE})(?![\\s的]*(?:功能|页面|需求|服务|短信|接口|模块|方案|报价|组件|插件|改|优化|测试|登录|逻辑|流程|问题|bug|page|api|module|feature|flow|service|screen|template|policy|review|issue|sms|support))`, 'i')
const WORD = new RegExp(`(${SURE})|${MAYBE}|${YOURS}|(${BRAND})`, 'gi')
/** 数字后面跟着这些，是钱、数量、日期，不是码。 */
const UNIT = '(?!\\s*(?:元|块|万|条|名|年|月|日|号|台|件|个|封|人|次|行|页|种|份|端口|%|％|usd|rmb|pcs|users?|lines?)(?![a-z]))'
/** 4 到 8 位数字，中间可以有空格或短横（482 913、482-913、4 8 2 9 1 3），前面可以有字母（G-482913）。小数和更长的号码不算。 */
const DIGITS = new RegExp(`(?<![\\d.])\\d{4,8}(?!\\d|\\.\\d|-\\d)${UNIT}|(?<![\\d.]|\\d[ -])\\d{2,4}(?:[ -]\\d{2,4}){1,2}(?![ -]?\\d|\\.\\d)${UNIT}|(?<!\\d ?)\\d(?: \\d){3,7}(?! ?\\d)${UNIT}`, 'i')
/** 字母数字混着的，只在紧跟着「验证码：」「code is」时才算。 */
const MIXED = /^[\s"'“」】)]*(?:是|为|為|is)?[\s:=]*["'“「【]?(?=[A-Z0-9-]*\d)(?=[A-Z0-9-]*[A-Z])[A-Z0-9]{2,8}(?:-[A-Z0-9]{2,8})?(?![A-Za-z0-9])/
/** 用汉字写的数字，紧跟着才算。 */
const SPELLED = /^[\s:是为]*[零〇一二三四五六七八九]{4,8}(?![零〇一二三四五六七八九十百千万])/
/** 没有「码」字、但整句就是在给码的。 */
const WHOLE = /输入 ?\d{4,8} ?(?:来|以|即可|就能)?(?:完成|进行|继续)?(?:登[录陆]|验证|注册)|\benter \d{4,8} to (?:log|sign|verify|continue|reset)|(?:reset your password|to (?:log|sign)[- ]?in|verify your [a-z]+),? (?:please )?enter \d{4,8}(?!\d)|\buse \d{4,8} to (?:(?:log|sign)[- ]?in|verify your (?:e-?mail|identity|phone|account|number))|enter (?:the |this )?(?:following |below )?(?:code|number) [^.\d]{0,20}(?:sign|log)[- ]?in[^\d]{0,20}\d{4,8}(?!\d)|输入(?:以下|下面的?|这个|下列)?(?:数字|代码)[^。\d]{0,15}登[录陆入][^\d]{0,6}\d{4,8}(?!\d)/i
/** 整封信就这么长，说明除了码没有别的话。 */
const BARE = 40
export type Code = 'sure' | 'maybe' | null
/** 验证码常常单独占一行，所以换行也并起来看；全角的数字先换成半角。subject 只用来看是不是在谈生意。 */
export function codeIn(text: string, subject = ''): Code {
  const s = text.normalize('NFKC').replaceAll('’', "'").replace(/\s*\n\s*/g, ' ').trim()
  if (WHOLE.test(s)) return 'sure'
  let maybe = false
  let brand = false
  for (const m of s.matchAll(WORD)) {
    const sure = m[1] !== undefined
    if (!sure && maybe) continue
    const end = m.index + m[0].length
    const rest = s.slice(end, end + 60)
    const after = DIGITS.exec(rest)
    const next = MIXED.exec(rest)
    const from = Math.max(0, m.index - 30)
    const hit = (after && after.index <= 40) || DIGITS.test(s.slice(from, m.index)) || // 切在数字中间时，前面那半截认不出，不要紧
      (next && next[0].replace(/^.*?(?=[A-Z0-9-]*$)/, '').replace('-', '').length >= 4) || (sure && SPELLED.test(rest))
    if (!hit) continue
    if (sure) return 'sure'
    if (m[2] !== undefined) brand = true
    else maybe = true
  }
  if ((maybe || brand) && STRONG.test(s)) return 'maybe'
  if (!maybe || BUSINESS.test(s) || BUSINESS.test(subject)) return null
  return LOGIN.test(s) || s.length <= BARE ? 'maybe' : null
}
export const hasCode = (text: string) => codeIn(text) !== null
/** 要不要因为验证码拦下。texts 里有一段是就算。 */
export function codeVerdict(texts: string[], where: 'Subject' | 'Body', m: { fromAddr: string; subject: string }, allow: string[]): Verdict | null {
  const found = texts.map((t) => codeIn(t, m.subject))
  if (found.includes('sure') || (where === 'Subject' && SUBJECT.test(m.subject))) return { why: 'code', detail: reason(`why.code${where}`) }
  return found.includes('maybe') && matching(allow, m) === null ? { why: 'code', detail: reason(`why.code${where}Maybe`) } : null
}
/** 放行时能不能选「以后不拦」：前两种和明确的验证码，加进「绝不拦」也还是拦。 */
export const canAllow = (r: { why: string; detail: string }) => r.why !== 'self' && r.why !== 'auto-reply' && (r.why !== 'code' || reasonOf(r.detail).key?.endsWith('Maybe') === true)

/** 返回 null 就是交。 */
export function judge(m: Pick<MailRow, 'fromAddr' | 'subject' | 'signs' | 'use' | 'tos' | 'ccs'>, f: Facts): Verdict | null {
  const from = lower(m.fromAddr)
  const signs = new Set(m.signs.split(' ') as Sign[])
  const on = f.filter
  // 前三样不能关，人加的「绝不拦」也放不过：第一样会让 bot 对着自己的信循环，第二样会让两边自动应答来回循环，第三样不该进聊天（两可的验证码除外，见 codeIn）
  if (f.me.map(plain).includes(plain(from))) return { why: 'self', detail: reason('why.self') }
  if (signs.has('replied') || /^(自动回复|自动答复|自動回覆|automatic reply|auto(matic)?[- ]?(reply|response)|out of office)/i.test(m.subject.trim())) return { why: 'auto-reply', detail: signs.has('replied') ? reason('why.replied') : reason('why.replySubject') }
  const code = codeVerdict([m.subject], 'Subject', m, on.allow)
  if (code) return code
  if (matching(on.allow, m) !== null) return null
  const rule = matching(on.block, m)
  if (rule !== null) return { why: 'rule', detail: reason('why.rule', rule) }
  if (on.junk && (m.use === 'junk' || signs.has('spam'))) return { why: 'junk', detail: m.use === 'junk' ? reason('why.junkFolder') : reason('why.junkMark') }
  if (on.bounce && (/^(mailer-daemon|postmaster)@/.test(from) || signs.has('report') || (signs.has('bounce') && /undeliver|returned|delivery|failure|退信|退回|无法投递/i.test(m.subject)))) return { why: 'bounce', detail: reason('why.bounce') }
  if (on.list && signs.has('list')) return { why: 'list', detail: reason('why.list') }
  if (on.ads && !f.known && (signs.has('unsub') || signs.has('bulk'))) return { why: 'ads', detail: signs.has('unsub') ? reason('why.unsub') : reason('why.bulk') }
  if (on.system && signs.has('auto')) return { why: 'system', detail: reason('why.system') }
  if (on.notToMe && ![...people(m.tos), ...people(m.ccs)].some((p) => f.mine.map(plain).includes(plain(p.addr)))) return { why: 'not-to-me', detail: reason('why.notToMe') }
  if (on.stranger && !f.known) return { why: 'stranger', detail: reason('why.stranger') }
  return null
}
