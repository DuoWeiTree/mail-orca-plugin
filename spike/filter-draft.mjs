// 过滤规则草稿：一封新信要不要交给 bot。只看信头，不看正文，不问 AI。从上往下，先中先定。
const lower = (s) => String(s ?? '').toLowerCase()
/** m：from、to、cc、subject、folder、h（小写的信头）。o：me 自己的地址，known 往来过的人，rules 使用者自己加的。 */
export function judge(m, o) {
  const h = m.h, from = lower(m.from), subject = String(m.subject ?? ''), me = o.me.map(lower), no = (why) => ({ pass: false, why }), yes = { pass: true, why: '' }
  if (me.includes(from)) return no('自己发的') // 放在人工规则前面：不然 bot 会对着自己的信说起来
  for (const r of o.rules) { const v = lower(m[r.field]); if (r.is ? v === lower(r.is) : v.includes(lower(r.has))) return r.then === 'pass' ? yes : no('自定义规则') }
  if (m.folder === 'junk') return no('垃圾邮件')
  if (/^mailer-daemon@|^postmaster@/.test(from) || /multipart\/report/i.test(h['content-type'] ?? '') || h['return-path']?.trim() === '<>' && /undeliver|returned|退信|delivery/i.test(subject)) return no('退信')
  const auto = lower(h['auto-submitted'])
  if (auto.startsWith('auto-replied') || /^(自动回复|automatic reply|out of office|auto:|自动答复)/i.test(subject.trim())) return no('自动回复')
  if (/验证码|动态密码|verification code|\botp\b/i.test(subject)) return no('验证码') // 不让验证码进 bot 的聊天
  if (h['list-id'] || lower(h.precedence) === 'list') return no('订阅列表')
  if (!o.known.has(from) && (h['list-unsubscribe'] || /^(bulk|junk)$/.test(lower(h.precedence)))) return no('群发广告') // 往来过的人用群发工具写的，照交
  if (auto && auto !== 'no') return no('系统通知')
  if (![...(m.to ?? []), ...(m.cc ?? [])].some((a) => me.includes(lower(a)))) return no('没写收件人是我')
  return yes
}
