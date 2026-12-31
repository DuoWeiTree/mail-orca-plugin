// 用信头判断群发、自动回复、退信：把常见的几种信跑一遍，看规则判得对不对。纯逻辑，不联网。用法：node headers-check.mjs
import { judge } from './filter-draft.mjs'
const me = ['xiaoming@example.test'], known = new Set(['li@partner.test'])
const T = [
  ['客户第一次来信', { from: 'wang@customer.test', to: me, subject: '询价：A100 要 500 个', h: {} }, '交'],
  ['同事回信', { from: 'li@partner.test', to: me, subject: 'Re: 交期', h: { references: '<1@x>' } }, '交'],
  ['电商促销，带退订', { from: 'news@shop.test', to: me, subject: '年终大促', h: { 'list-unsubscribe': '<https://shop.test/u>', precedence: 'bulk' } }, '群发广告'],
  ['邮件列表', { from: 'a@dev.test', to: ['list@dev.test'], subject: '[dev] patch', h: { 'list-id': '<dev.dev.test>', 'list-unsubscribe': '<mailto:u@dev.test>' } }, '订阅列表'],
  ['休假自动回复', { from: 'li@partner.test', to: me, subject: '自动回复: 交期', h: { 'auto-submitted': 'auto-replied' } }, '自动回复'],
  ['Outlook 自动回复，只有 X- 头', { from: 'li@partner.test', to: me, subject: 'Automatic reply: 交期', h: { 'x-auto-response-suppress': 'All' } }, '自动回复'],
  ['系统通知也带 X-Auto-Response-Suppress', { from: 'erp@corp.test', to: me, subject: '采购单 PO123 待审批', h: { 'x-auto-response-suppress': 'All', 'auto-submitted': 'auto-generated' } }, '系统通知'],
  ['退信', { from: 'MAILER-DAEMON@mx.test', to: me, subject: 'Undelivered Mail Returned to Sender', h: { 'return-path': '<>', 'content-type': 'multipart/report; report-type=delivery-status' } }, '退信'],
  ['自己发给自己', { from: me[0], to: me, subject: '备忘', h: {} }, '自己发的'],
  ['自己抄送自己', { from: me[0], to: ['li@partner.test'], subject: '报价', h: {} }, '自己发的'],
  ['往来过的人用群发工具写的信', { from: 'li@partner.test', to: me, subject: '涨价通知', h: { 'list-unsubscribe': '<https://x/u>' } }, '交'],
  ['验证码', { from: 'no-reply@bank.test', to: me, subject: '您的验证码是 123456', h: {} }, '验证码'],
  ['垃圾箱里的', { from: 'x@spam.test', to: me, subject: '发票', folder: 'junk', h: {} }, '垃圾邮件'],
  ['只抄送我', { from: 'li@partner.test', to: ['zhao@partner.test'], cc: me, subject: '会议纪要', h: {} }, '交'],
  ['没写我的地址（密送群发）', { from: 'boss@unknown.test', to: ['undisclosed@x'], subject: '商机', h: {} }, '没写收件人是我'],
  ['人工放行优先', { from: 'news@shop.test', to: me, subject: '对账单', h: { 'list-unsubscribe': 'x' } }, '交', [{ field: 'from', is: 'news@shop.test', then: 'pass' }]],
  ['人工拦截优先', { from: 'li@partner.test', to: me, subject: '日报', h: {} }, '自定义规则', [{ field: 'subject', has: '日报', then: 'block' }]]
]
let bad = 0; for (const [name, m, want, rules] of T) { const r = judge(m, { me, known, rules: rules ?? [] }), got = r.pass ? '交' : r.why; if (got !== want) bad++; console.log(got === want ? '过  ' : '没过', name, '→', got, got === want ? '' : `（应当是 ${want}）`) }
console.log(`${T.length - bad}/${T.length} 过`); process.exit(bad ? 1 : 0)
