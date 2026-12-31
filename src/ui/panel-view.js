// 面板长什么样：只管把情况拼成网页，不碰页面、不发请求，自动测试直接用。
import { ago, boxName, clock, dayText, html, ICONS, nameOf, plainly, shortTime, sizeText } from './common.js'
import { joined, t as say } from './lang.js'
import { mismatch, ver } from './version.js'
import { botTrouble, brokenText, buttonsOf, EVERY, everyName, everyText, failShort, failText, onlyNew, phaseOf, providerName, swapsBot } from './words.js'
/** @import { Conversation, Door, Draft, Fail, Mail, Person, Sent, State, Transfer, Trashed } from '../protocol.ts' */
/** @typedef {{ unread: boolean; hasFile: boolean; aiDraft: boolean; days: number; from: string }} Filters */
/** 人看过以后内容又变了：old 是看过的那一版，next 是现在的。blocked 是点了发送被拦下的；held 是人自己也改了、还没换成新的。
 * @typedef {{ old: Draft; next: Draft; blocked: boolean; held: boolean; ok: boolean; before: boolean }} Gate */
/** 正在写的那一份。draft 是人看到的那一版（发送时带它的 rev），base 是打开那一刻填进框里的，gen 变了就整个重填。
 * @typedef {{ draft: Draft; base: Draft; gen: number; typed: { account: string; to: string; cc: string; bcc: string; subject: string; text: string }; dirty: boolean; touched: boolean; fresh: boolean; saved: number; saving: Promise<boolean> | null; leaving: boolean; from: 'list' | 'talk'; sending: boolean; gate: Gate | null; gone: boolean; cc: boolean; ask: boolean; error: string | (() => string); up: { name: string; got: number; size: number } | null }} Compose */
/** @typedef {{ id: string; who: Person; account: string; kind: string; count: number; items: Mail[]; next: string | null; loading: boolean; earlier: boolean; fail: Fail | null }} Talk */
/** @typedef {{ state: State | null; dead: string; view: 'list' | 'talk' | 'write' | 'trash'; box: 'inbox' | 'drafts' | 'sent'; account: string; q: string; f: Filters
 *   list: { items: Conversation[]; next: string | null; loading: boolean; more: boolean; fail: Fail | null; far: '' | 'busy' | 'done'; farFail: string | (() => string) }; win: [number, number]
 *   drafts: Draft[]; left: number; picking: string | null; seen: Record<string, Draft>; sent: Sent[]; trash: { items: Trashed[]; next: string | null; loading: boolean; fail: Fail | null }; talk: Talk | null; c: Compose | null; open: Record<string, boolean>; quotes: Record<string, boolean>; busy: Record<string, string>; transfers: Transfer[]
 *   menu: string; of: string; at: string; modes: boolean; guide: boolean; hush: Record<string, boolean>; asking: string }} Ui */

/** 列表每行多高，和 panel.css 里 .mail-row 的高度一致。 */
export const ROW = 80
/** @returns {Ui} */
export const blank = () => ({
  state: null, dead: '', view: 'list', box: 'inbox', account: '', q: '', f: { unread: false, hasFile: false, aiDraft: false, days: 0, from: '' },
  list: { items: [], next: null, loading: true, more: false, fail: null, far: '', farFail: '' }, win: [0, 20], drafts: [], left: 0, picking: null, seen: {}, sent: [], trash: { items: [], next: null, loading: true, fail: null }, talk: null, c: null, open: {}, quotes: {}, busy: {}, transfers: [],
  menu: '', of: '', at: '', modes: false, guide: false, hush: {}, asking: ''
})
/** @typedef {'to' | 'cc' | 'bcc' | 'from' | 'subject' | 'text' | 'files'} Field */
const list1 = (/** @type {string[]} */ a) => a.map((x) => x.trim().toLowerCase()).sort().join('\n')
/** 草稿和看过的那一版比，哪几样变了。附件和发件邮箱只在变了时才写。key 是哪一样，less 是少了东西。 @param {Draft} old @param {Draft} next @returns {{ key: Field; text: string; less?: boolean }[]} */
export function changes(old, next) {
  const people = (/** @type {string[]} */ a, /** @type {string[]} */ b) => {
    if (list1(a) === list1(b)) return ''
    const low = (/** @type {string[]} */ x) => x.map((y) => y.toLowerCase()), add = b.filter((x) => !low(a).includes(x.toLowerCase())), del = a.filter((x) => !low(b).includes(x.toLowerCase()))
    return [add.length > 0 ? say('diff.add', { s: joined(add) }) : '', del.length > 0 ? say('diff.del', { s: joined(del) }) : ''].filter(Boolean).join(say('semi'))
  }
  const names = (/** @type {Draft} */ d) => d.files.map((f) => f.name)
  const out = /** @type {ReturnType<typeof changes>} */ ([{ key: 'to', text: people(old.to, next.to) }, { key: 'cc', text: people(old.cc, next.cc) }])
  if (old.bcc.length + next.bcc.length > 0) out.push({ key: 'bcc', text: people(old.bcc, next.bcc) })
  if (old.account !== next.account) out.push({ key: 'from', text: say('diff.fromNew') })
  if (old.subject !== next.subject) out.push({ key: 'subject', text: next.subject.trim() ? say('diff.subjectNew', { s: next.subject }) : say('diff.subjectGone') })
  out.push({ key: 'text', text: old.text === next.text ? '' : textChange(old.text, next.text) })
  if (old.files.map((f) => f.id).join() !== next.files.map((f) => f.id).join()) out.push({ key: 'files', text: people(names(old), names(next)) || say('diff.filesNew'), less: names(old).some((x) => !names(next).includes(x)) })
  return out
}
/** @param {string} a @param {string} b */
function textChange(a, b) {
  const cut = (/** @type {string} */ t) => t.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean), x = cut(a), y = cut(b), at = y.findIndex((t, i) => t !== x[i])
  if (at < 0) return y.length < x.length ? say('diff.cut', { n: x.length - y.length }) : say('diff.blank')
  return y.filter((t, i) => t !== x[i]).length > 1 ? say('diff.many') : say('diff.one', { n: at + 1, s: `${(y[at] ?? '').slice(0, 60)}${(y[at] ?? '').length > 60 ? '…' : ''}` })
}
/** AI 在你看过之后又改过。 @param {Ui} u @param {Draft} d */
export const altered = (u, d) => { const old = u.seen[d.id]; return byAi(d) && old && old.rev !== d.rev && changes(old, d).some((x) => x.text && (x.key !== 'files' || x.less)) ? old : null }
/** @param {ReturnType<typeof changes>} all @param {unknown} [more] */
const diff = (all, more) => html`<div class="ai-diff-strip">${all.map((c) => html`<div class="ai-diff-item"><span class="ai-diff-key">${say(`diff.${c.key}`)}</span><span class="${c.text ? 'ai-diff-val-warn' : 'ai-diff-val-ok'}">${c.text || say('diff.none')}</span>${c.key === 'text' && c.text ? more : ''}</div>`)}</div>`
/** 没主题、没收件人时写灰字。 @param {string} s @param {string} none */
const or = (s, none) => (s.trim() ? s : html`<span class="ghost">${none}</span>`)
const spin = html`<span class="spinner"></span>`
/** @param {Draft} d */
export const byAi = (d) => d.by !== 'me'
/** @param {Draft} d */
const botOf = (d) => (d.by === 'me' ? '' : d.by.bot)
/** 还没发、也不在发的草稿。 @param {Ui} u */
export const plain = (u) => u.drafts.filter((d) => !d.send && (!u.account || d.account === u.account))
/** 发件箱里的：发送中、没发出、不确定、有人没收下。 @param {Ui} u */
export const outbox = (u) => u.drafts.filter((d) => d.send && (!u.account || d.account === u.account))
/** @param {Ui} u */
export const filtering = (u) => u.f.unread || u.f.hasFile || u.f.aiDraft || u.f.days > 0 || u.f.from !== '' || u.q.trim() !== ''
/** 草稿就这么多，在面板里直接筛。 @param {Ui} u */
export const shownDrafts = (u) => plain(u).filter((d) => (!u.f.aiDraft || byAi(d)) && u.q.trim().toLowerCase().split(/\s+/).every((w) => [d.subject, d.text, ...d.to, ...d.cc].join('\n').toLowerCase().includes(w)))
/** 这个对话里等着发的草稿：AI 备好的，和自己没写完的回信。 @param {Ui} u */
export const waiting = (u) => { const t = u.talk; return t ? u.drafts.filter((d) => !d.send && d.replyTo && t.items.some((m) => m.id === d.replyTo)) : [] }
/** 回信默认回哪一封：对方最近来的，没有就是最近的一封。 @param {Talk | null} t */
export const lastMail = (t) => t?.items.findLast((m) => !m.out) ?? t?.items.at(-1) ?? null

/** @param {Ui} u @param {number} now */
export function panel(u, now = Date.now()) {
  const s = u.state
  if (!s) return html`${top('')}${u.dead ? html`<main class="panel-body" data-key="dead"><div class="empty-view"><div class="empty-badge warn">${ICONS.mailLg}</div><h1 class="empty-title">${say('dead')}</h1><p class="empty-desc">${say('dead.sub')}</p></div></main>` : html`<main class="panel-body" data-key="wait"><div class="empty-view">${spin}</div></main>`}`
  const none = s.accounts.length === 0
  const old = mismatch(s.version, 'ver.panel')
  return html`${header(u, s)}${old ? html`<div class="ver-off" role="status" data-key="ver"><span>${old.text}</span>${old.stale ? html`<button class="btn btn-xs btn-secondary" type="button" data-act="renew">${say('ver.reload')}</button>` : ''}</div>` : ''}${pending(u, s)}${none || u.view === 'list' || u.view === 'talk' ? strip(u, s) : ''}${none ? empty(s) : u.view === 'talk' ? talk(u, s, now) : u.view === 'write' ? write(u, s) : u.view === 'trash' ? trash(u, s, now) : list(u, s, now)}${none || u.view === 'trash' ? '' : footer(u, s)}${u.modes && !none && u.view === 'list' ? modes(u, s) : ''}${menu(u, s)}`
}

// ---------- 顶栏和提示条 ----------
/** 还没有邮箱、后台没回应时：只有插件名和版本号。 @param {string | undefined} v */
const top = (v) => html`<header class="panel-header" data-key="h-none"><div class="header-left"><span class="ai-draft-title">${ICONS.mail}</span><span class="mailbox-name">${say('name')}</span>${ver(v)}</div></header>`
/** 名字那一格放的是邮箱、人名或「写信」，版本号就放在下面一行，前面带上插件名。 @param {Ui} u @param {State} s */
function header(u, s) {
  const mark = ver(s.version, say('name'))
  if (s.accounts.length === 0) return top(s.version)
  if (u.view === 'talk' && u.talk) return html`<header class="panel-header" data-key="h-talk">
    <div class="header-left"><button class="icon-btn" type="button" data-act="back" aria-label="${say('back.list')}" data-tip="${say('back.list')}">${ICONS.back}</button>
      <div class="thread-head-meta"><span class="thread-head-name">${nameOf(u.talk.who)}</span><span class="sub-row"><span class="thread-head-addr">${u.talk.who.addr}</span>${mark}</span></div></div>
    <div class="header-right"><button class="icon-btn" type="button" data-act="reply" aria-label="${say('reply')}" data-tip="${say('reply')}" ${lastMail(u.talk) ? '' : 'disabled'}>${ICONS.reply}</button><button class="icon-btn" type="button" data-act="menu" data-v="talk" aria-haspopup="menu" aria-label="${say('more')}" data-tip="${say('more')}">${ICONS.more}</button></div></header>`
  if (u.view === 'trash') return html`<header class="panel-header" data-key="h-trash"><div class="header-left"><button class="icon-btn" type="button" data-act="back" aria-label="${say('back.list')}" data-tip="${say('back.list')}">${ICONS.back}</button><div class="thread-head-meta"><span class="mailbox-name">${say('trash.name')}</span>${mark}</div></div></header>`
  if (u.view === 'write' && u.c) {
    const d = u.c.draft, ai = byAi(d)
    return html`<header class="panel-header" data-key="h-write">
      <div class="header-left"><button class="icon-btn" type="button" data-act="back" aria-label="${say('back')}" data-tip="${say('back.tip')}">${ICONS.back}</button><div class="thread-head-meta"><span class="mailbox-name">${ai ? say('head.review') : d.replyTo ? say('head.reply') : say('head.write')}</span>${mark}</div></div>
      <div class="header-right">${ai ? html`<span class="status-chip accent">${say('draft.ai')}</span>` : ''}</div></header>`
  }
  const one = s.accounts.find((a) => a.id === u.account), some = one ? [one] : s.accounts, bad = some.filter((a) => a.phase === 'failed'), busy = some.some((a) => a.phase === 'checking'), again = some.filter((a) => a.phase === 'reconnecting')
  const [dot, sub, cls] = bad.length > 0 ? ['dot-danger', one ? failShort(one.fail) : say('head.bad', { n: bad.length }), 'is-danger'] : busy ? ['dot-accent dot-pulse', say('checking'), 'is-accent'] : again.length > 0 ? ['dot-warn dot-pulse', say('head.again'), ''] : ['dot-ok', one ? plainly(one.addr) : say('boxes', { n: s.accounts.length }), '']
  return html`<header class="panel-header" data-key="h-list">
    <div class="header-left"><button class="mailbox-trigger" type="button" data-act="menu" data-v="box" aria-haspopup="menu"><span class="dot ${dot}"></span><span class="mailbox-meta"><span class="mailbox-name-row"><span class="mailbox-name">${one ? boxName(s, one.id) : s.accounts.length === 1 ? s.accounts[0]?.name : say('allBoxes')}</span><span class="mail-meta-icons">${ICONS.chevronDown}</span></span><span class="sub-row"><span class="mailbox-sub ${cls}">${sub}</span>${mark}</span></span></button></div>
    <div class="header-right"><button class="icon-btn ${busy ? 'spinning' : ''}" type="button" data-act="check" aria-label="${say('check')}" data-tip="${say('check.tip')}">${ICONS.refresh}</button>
      <button class="btn btn-sm btn-primary" type="button" data-act="new" aria-label="${say('compose')}">${ICONS.edit}<span class="btn-compose-text">${say('compose')}</span></button>
      <button class="icon-btn" type="button" data-act="menu" data-v="more" aria-haspopup="menu" aria-label="${say('more')}" data-tip="${say('more')}">${ICONS.more}</button></div></header>`
}
const doorText = (/** @type {Door | undefined} */ d) => (d ? plainly(`${d.host}:${d.port}`) : '')
/** @type {Record<string, import('./lang.js').Key>} */
const WHAT = { addr: 'what.addr', login: 'what.login', imap: 'what.imap', smtp: 'what.smtp', sender: 'what.sender', sentFolder: 'what.sentFolder', provider: 'what.provider', name: 'what.name' }
/** @param {string} what @param {string} v */
const said = (what, v) => (['addr', 'login', 'imap', 'smtp'].includes(what) ? plainly(v) : what === 'provider' ? providerName(v) : v || say(what === 'sentFolder' ? 'what.auto' : 'what.empty'))
/** 等人点一次才做的事，写信、看信时也挂着。一次一张，先提的在前。字再多也只在中间滚，两个按钮总看得见。 @param {Ui} u @param {State} s */
function pending(u, s) {
  const p = s.pending[0]; if (!p) return ''
  const { no, yes } = buttonsOf(p), off = u.busy.pending ? 'disabled' : '', rest = s.pending.length > 1 ? html`<div class="pop-line pop-line-sub">${say('ask.rest', { n: s.pending.length - 1 })}</div>` : ''
  const b = (/** @type {'yes' | 'no'} */ v, /** @type {string} */ label, /** @type {string} */ look) => html`<button class="btn btn-xs ${look}" type="button" data-act="pending" data-id="${p.id}" data-v="${v}" ${off}>${label}</button>`
  const row = (/** @type {string} */ k, /** @type {string} */ v, cls = '') => html`<div class="ai-diff-item"><span class="ai-diff-key">${k}</span><span class="${cls}">${v}</span></div>`
  const card = (/** @type {string} */ title, /** @type {unknown} */ body) => html`<div class="compose-changed-card pending-box" role="alert" data-key="ask-${p.id}"><div class="pending-body"><div class="compose-changed-title">${title}</div>${body}</div>${rest}<div class="pop-line-actions">${b('no', no, 'btn-secondary')}${b('yes', yes, 'btn-primary')}</div></div>`
  const addr = plainly(p.addr)
  if (p.kind === 'remove' || p.kind === 'wipe') return html`<div class="inline-confirm pending-card pending-box" role="alert" data-key="ask-${p.id}"><div class="pending-body"><div class="pop-line"><b>${say(p.kind === 'wipe' ? 'ask.wipe' : 'ask.remove', { addr })}</b></div><div class="pop-line pop-line-sub">${say(p.kind === 'wipe' ? 'ask.wipe.sub' : 'ask.remove.sub')}</div></div>${rest}<div class="pop-line-actions">${b('no', no, 'btn-secondary')}${b('yes', yes, 'btn-danger')}</div></div>`
  if (p.kind === 'event') {
    const all = p.accounts ?? [], was = p.was ?? null, more = all.filter((a) => !was?.accounts.includes(a.id)), bot = say(was && was.bot.id !== p.bot?.id && was.bot.name === p.bot?.name ? 'ask.botTwin' : 'ask.bot', { name: p.bot?.name ?? '' }), names = (/** @type {typeof all} */ some) => joined(some.map((a) => plainly(a.addr)))
    if (!was) return card(say('ask.on'), html`<div class="pop-line">${say('ask.on.text', { addrs: names(all), bot })}</div><div class="pop-line pop-line-sub">${onlyNew(s)}</div>`)
    if (swapsBot(p)) return card(say('ask.swap'), html`<div class="pop-line">${say('ask.swap.text', { addrs: names(all), bot, old: was.bot.name })}</div>`)
    return card(say('ask.more'), html`<div class="pop-line">${say('ask.more.text', { addrs: names(more), bot })}</div>`)
  }
  if (p.kind === 'add') return card(say('ask.add'), html`<div class="ai-diff-strip">${row(say('what.addr'), addr, 'ai-diff-val-warn')}${p.login ? row(say('what.login'), plainly(p.login), 'ai-diff-val-warn') : ''}${row(say('what.imap'), doorText(p.imap))}${row(say('what.smtp'), doorText(p.smtp))}</div><div class="pop-line pop-line-sub">${say('ask.add.sub')}</div>`)
  const all = p.changes ?? [], servers = all.every((c) => c.what === 'imap' || c.what === 'smtp')
  return card(say(servers ? 'ask.servers' : 'ask.change', { addr }), html`<div class="ai-diff-strip">${all.map((c) => html`${row(WHAT[c.what] ? say(WHAT[c.what]) : c.what, say('ask.now', { s: said(c.what, c.from) }))}${row(say('ask.to'), said(c.what, c.to), 'ai-diff-val-warn')}`)}</div><div class="pop-line pop-line-sub">${say('ask.change.sub')}</div>`)
}
/** 一次只挂一条，要人处理的排前面。 @param {Ui} u @param {State} s */
function strip(u, s) {
  /** @param {boolean} bad @param {string} key @param {unknown} title @param {string} sub @param {unknown} buttons @param {string} tip */
  const bar = (bad, key, title, sub, buttons, tip = '') => html`<div class="alert-strip ${bad ? '' : 'is-warn'}" role="status" data-key="strip-${key}"><div class="alert-strip-left"><span class="dot ${bad ? 'dot-danger' : 'dot-warn'}"></span><span class="alert-strip-text" ${tip ? html`tabindex="0" data-tip="${tip}"` : ''}>${title}${sub ? html` <span class="alert-strip-sub">· ${sub}</span>` : ''}</span></div><div class="alert-strip-actions">${buttons}</div></div>`
  const btn = (/** @type {boolean} */ bad, /** @type {string} */ act, /** @type {string} */ label, id = '') => html`<button class="btn btn-xs ${bad ? 'btn-danger-strip' : 'btn-warn-strip'}" type="button" data-act="${act}" data-id="${id}">${label}</button>`
  const hush = (/** @type {string} */ key) => html`<button class="btn btn-xs btn-ghost" type="button" data-act="hush" data-id="${key}">${say('gotIt')}</button>`
  const broken = brokenText(s), failedOne = s.accounts.find((a) => a.phase === 'failed'), bot = botTrouble(s)
  if (broken && !u.hush.broken) return bar(true, 'broken', broken.title, broken.sub, hush('broken'), broken.tip)
  if (failedOne) return bar(true, 'failed', say('strip.failed', { name: boxName(s, failedOne.id) }), failShort(failedOne.fail), html`${btn(true, 'web-accounts', say('strip.fix'))}<button class="btn btn-xs btn-ghost" type="button" data-act="check" data-id="${failedOne.id}">${say('strip.retry')}</button>`, failedOne.fail ? failText(failedOne.fail) : '')
  if (bot && !u.hush[`bot-${s.eventCheck ?? s.handoff.problem}`]) return bar(bot.bad, 'bot', bot.title, bot.sub, html`${bot.act ? btn(bot.bad, bot.act, bot.label) : ''}${bot.bad ? '' : hush(`bot-${s.eventCheck ?? s.handoff.problem}`)}`)
  const noSent = s.accounts.find((a) => a.sentMissing)
  if (noSent && !u.hush.sent) return bar(false, 'sent', say('strip.sent', { name: boxName(s, noSent.id) }), say('strip.sent.sub'), html`${btn(false, 'web-accounts', say('strip.sent.do'))}${hush('sent')}`)
  const lacks = s.accounts.find((a) => a.missing > 0), key = lacks ? `missing-${lacks.id}-${lacks.missing}` : ''
  if (lacks && !u.hush[key]) return bar(false, 'missing', say('strip.missing', { name: boxName(s, lacks.id), n: lacks.missing }), say('strip.missing.sub'), html`${btn(false, 'check', say('strip.again'), lacks.id)}${hush(key)}`, say('strip.missing.tip'))
  if (s.accounts.some((a) => a.passwordInMemoryOnly) && !u.hush.memory) return bar(false, 'memory', say('strip.vault'), say('strip.vault.sub'), hush('memory'), say('strip.vault.tip'))
  if (s.skill.hint && s.accounts.length > 0 && u.view === 'list') return html`<div class="alert-strip is-info" role="status" data-key="strip-skill"><div class="alert-strip-left"><span class="alert-strip-text">${say('skill.lack')}<span class="alert-strip-sub">${say('skill.lack.sub')}</span></span></div><div class="alert-strip-actions"><button class="btn btn-xs btn-secondary" type="button" data-act="skill-on" data-tip="${say('skill.where', { at: joined(s.skill.places.map((p) => p.at)) })}" ${u.busy.skill ? 'disabled' : ''}>${say('skill.install')}</button><button class="icon-btn icon-btn-sm" type="button" data-act="skill-hint-off" aria-label="${say('skill.off')}" data-tip="${say('skill.off.tip')}">${ICONS.x}</button></div></div>`
  return ''
}
/** 新邮箱已经填好、在等人点的时候，不再说「还没有邮箱」，也不叫人再去填一遍。 @param {State} s */
const empty = (s) => s.pending.some((p) => p.kind === 'add') ? html`<main class="panel-body" data-key="almost"><div class="empty-view"><div class="empty-badge">${ICONS.mailLg}</div><h1 class="empty-title">${say('almost')}</h1><p class="empty-desc">${say('almost.sub')}</p></div></main>` : html`<main class="panel-body" data-key="empty"><div class="empty-view"><div class="empty-badge">${ICONS.mailLg}</div><h1 class="empty-title">${say('none')}</h1><p class="empty-desc">${say('none.sub')}</p>
  <button class="btn btn-primary" type="button" data-act="web-accounts">${say('none.do')} ${ICONS.external}</button><div class="empty-providers">${say('none.list')}</div></div></main>`

// ---------- 列表 ----------
/** @param {Ui} u @param {State} s @param {number} now */
function list(u, s, now) {
  const unread = s.accounts.reduce((n, a) => n + (!u.account || a.id === u.account ? a.unread : 0), 0), drafts = plain(u), out = outbox(u), ai = drafts.filter(byAi).length
  const tab = (/** @type {string} */ id, /** @type {string} */ name, /** @type {number} */ n, warn = false, tip = '') => html`<button class="folder-tab ${u.box === id ? 'active' : ''}" type="button" role="tab" aria-selected="${u.box === id}" data-act="box" data-v="${id}">${name}${n > 0 ? html`<span class="folder-badge ${warn ? 'warn' : ''}" ${tip ? html`data-tip="${tip}"` : ''}>${n > 999 ? '999+' : n}</span>` : ''}</button>`
  const pill = (/** @type {string} */ id, /** @type {string} */ name, /** @type {boolean} */ on) => html`<button class="filter-pill ${on ? 'active' : ''}" type="button" aria-pressed="${on}" data-act="filter" data-v="${id}">${name}</button>`
  const drop = (/** @type {string} */ id, /** @type {string} */ name, /** @type {boolean} */ on) => html`<button class="filter-pill ${on ? 'active' : ''}" type="button" aria-haspopup="menu" data-act="menu" data-v="${id}">${name} ${ICONS.chevronDown}</button>`
  const time = drop('time', say(u.f.days === 1 ? 'f.today' : u.f.days === 7 ? 'f.week' : u.f.days === 30 ? 'f.month' : 'f.time'), u.f.days > 0), inbox = u.box === 'inbox'
  return html`<main class="panel-body" id="body" data-key="list">
    <div class="list-toolbar">
      <div class="folder-tabs" role="tablist">${tab('inbox', say('tab.inbox'), unread)}${tab('drafts', say('tab.drafts'), drafts.length, false, ai > 0 ? say('tab.drafts.tip', { n: ai }) : '')}${tab('sent', say('tab.sent'), out.length, true, say('tab.sent.tip'))}</div>
      <div class="search-box"><span class="search-icon">${ICONS.search}</span><input class="search-input" id="search" type="search" placeholder="${say('search')}" aria-label="${say('search.label')}" autocomplete="off" spellcheck="false">${u.q ? html`<button class="search-clear" type="button" data-act="clear-q" aria-label="${say('search.clear')}">${ICONS.x}</button>` : ''}</div>
      <div class="filter-row">${u.box === 'drafts' ? pill('aiDraft', say('draft.aiPill'), u.f.aiDraft) : html`${inbox ? pill('unread', say('f.unread'), u.f.unread) : ''}${pill('hasFile', say('f.file'), u.f.hasFile)}${inbox ? pill('aiDraft', say('draft.aiPill'), u.f.aiDraft) : ''}${time}${inbox ? drop('from', u.f.from || say('f.from'), u.f.from !== '') : ''}`}</div>
    </div>
    ${syncBar(u, s, now)}
    ${u.box === 'sent' ? outboxView(u, out, now) : ''}
    ${u.box === 'drafts' ? draftRows(u, s, now) : rows(u, s, now)}
  </main>`
}
/** @param {Ui} u @param {State} s @param {number} now */
function syncBar(u, s, now) {
  const some = s.accounts.filter((a) => !u.account || a.id === u.account), last = Math.max(0, ...some.map((a) => a.lastAt ?? 0)), busy = some.some((a) => a.phase === 'checking')
  const n = u.box === 'drafts' ? shownDrafts(u).length : u.list.items.length, more = u.box !== 'drafts' && u.list.next !== null
  return html`<div class="sync-bar"><span class="sync-bar-left">${busy ? spin : ''}<span class="tabular">${busy ? say('checking') : last ? say('sync.last', { ago: ago(last, now) }) : say('sync.never')}</span></span>${filtering(u) ? html`<button class="btn btn-xs btn-ghost" type="button" data-act="reset">${say('f.reset')}</button>` : html`<span class="tabular">${n > 0 ? say(u.box === 'drafts' ? 'sync.drafts' : more ? 'sync.some' : 'sync.all', { n }) : ''}</span>`}</div>`
}
/** 长列表只画看得见的那几行，上下用空白撑着。 @param {Ui} u @param {State} s @param {number} now */
function rows(u, s, now) {
  const { items, next, loading, more, fail, far, farFail } = u.list, [from, to] = [Math.max(0, Math.min(u.win[0], items.length)), Math.min(u.win[1], items.length)], tag = !u.account && s.accounts.length > 1
  const foot = more ? html`${spin}` : fail && items.length > 0 ? html`<span>${failText(fail)}</span><button class="btn btn-sm btn-secondary" type="button" data-act="more">${say('retry')}</button>` : next ? html`<button class="btn btn-sm btn-ghost" type="button" data-act="more">${say('older')}</button>` : u.q.trim() ? (far === 'busy' ? html`${spin}<span>${say('far.busy')}</span>` : far === 'done' ? html`<span>${farFail || (items.length > 0 ? say('far.more') : say('far.none'))}</span>` : html`<button class="btn btn-sm btn-secondary" type="button" data-act="far">${say('far.do')}</button>`) : ''
  if (items.length === 0) return html`<div class="list-empty-filter" data-key="none">${loading ? spin : fail ? html`<div>${failText(fail)}</div><button class="btn btn-sm btn-secondary" type="button" data-act="reload">${say('retry')}</button>` : html`<div>${filtering(u) ? say('list.none') : u.box === 'sent' ? say('list.noSent') : say('list.noInbox')}</div>${u.q.trim() ? foot : ''}${filtering(u) ? html`<button class="btn btn-sm btn-ghost" type="button" data-act="reset">${say('f.reset')}</button>` : ''}`}</div>`
  return html`<div class="mail-list" id="rows" role="list" data-key="rows">
    <div class="row-space" data-key="top" data-css="height:${from * ROW}px"></div>
    ${items.slice(from, to).map((c, i) => row(c, tag ? boxName(s, c.account) : '', u.box === 'sent', now, from + i, next ? -1 : items.length, u.drafts.some((d) => d.id === c.aiDraft && altered(u, d)), u.menu === 'row' && u.of === c.id))}
    <div class="row-space" data-key="bottom" data-css="height:${(items.length - to) * ROW}px"></div></div>${foot ? html`<div class="list-end" data-key="end">${foot}</div>` : ''}`
}
/** @param {Conversation} c @param {string} tag @param {boolean} sent @param {number} now @param {number} n @param {number} all @param {boolean} ai @param {boolean} open */
const row = (c, tag, sent, now, n, all, ai, open) => html`<div class="mail-row-wrap ${c.unread > 0 ? 'is-unread' : ''}" role="listitem" aria-setsize="${all}" aria-posinset="${n + 1}" data-key="r-${c.id}"><button class="mail-row ${c.unread > 0 ? 'is-unread' : ''}" type="button" data-act="talk" data-id="${c.id}">
  <span class="unread-slot">${c.unread > 0 ? html`<span class="unread-dot" aria-label="${say('f.unread')}"></span>` : ''}</span>
  <span class="mail-row-main"><span class="mail-row-top"><span class="mail-sender-wrap"><span class="mail-sender">${sent ? say('row.to', { s: nameOf(c.who) }) : nameOf(c.who)}</span>${c.count > 1 ? html`<span class="thread-count tabular">${c.count}</span>` : ''}${tag ? html`<span class="acct-tag">${tag}</span>` : ''}</span><span class="mail-time">${shortTime(c.at, now)}</span></span>
    <span class="mail-subj-row"><span class="mail-subject">${or(c.subject, say('noSubject'))}</span><span class="mail-meta-icons">${c.aiDraft ? html`<span class="ai-chip">${ICONS.sparkle} ${ai ? say('row.aiChanged') : say('draft.ai')}</span>` : ''}${c.hasFile ? html`<span role="img" aria-label="${say('f.fileLabel')}">${ICONS.paperclip}</span>` : ''}</span></span>
    <span class="mail-snippet">${c.snippet}</span></span></button><button class="icon-btn icon-btn-sm row-more-btn ${open ? 'keep-visible' : ''}" type="button" data-act="menu" data-v="row" data-id="${c.id}" aria-haspopup="menu" aria-label="${say('more.rowOf', { name: nameOf(c.who) })}" data-tip="${say('more.row')}">${ICONS.more}</button></div>`
/** @param {Ui} u @param {State} s @param {number} now */
function draftRows(u, s, now) {
  const all = shownDrafts(u), tag = !u.account && s.accounts.length > 1
  if (all.length === 0) return html`<div class="list-empty-filter" data-key="none"><div>${filtering(u) ? say('list.none') : say('list.noDrafts')}</div></div>`
  return html`<div class="mail-list" role="list" data-key="drafts">${all.map((d) => html`<button class="mail-row" type="button" role="listitem" data-act="draft" data-id="${d.id}" data-key="r-${d.id}"><span class="unread-slot"></span>
    <span class="mail-row-main"><span class="mail-row-top"><span class="mail-sender-wrap"><span class="mail-sender">${or(joined(d.to), say('draft.noTo'))}</span>${tag ? html`<span class="acct-tag">${boxName(s, d.account)}</span>` : ''}</span><span class="mail-time">${shortTime(d.at, now)}</span></span>
      <span class="mail-subj-row"><span class="mail-subject">${or(d.subject, say('noSubject'))}</span><span class="mail-meta-icons">${byAi(d) ? html`<span class="ai-chip">${ICONS.sparkle} ${botOf(d)}</span>` : ''}${d.files.length > 0 ? ICONS.paperclip : ''}</span></span>
      <span class="mail-snippet">${d.text.slice(0, 120)}</span></span></button>`)}</div>${u.left > 0 ? html`<div class="list-end" data-key="left"><span>${say('draft.left', { n: u.left })}</span></div>` : ''}`
}
/** @param {Ui} u @param {Draft[]} out @param {number} now */
function outboxView(u, out, now) {
  const lost = u.sent.filter((x) => (x.copy === 'no-folder' || x.copy === 'failed') && now - x.at < 86400000 && !u.hush[x.draft] && (!u.account || x.account === u.account))
  if (out.length === 0 && lost.length === 0) return ''
  return html`<section class="outbox-section" aria-label="${say('out')}" data-key="outbox">
    ${out.length > 0 ? html`<div class="outbox-head"><span>${say('out')}</span><span class="tabular">${say('out.n', { n: out.length })}</span></div>` : ''}
    ${out.map((d) => {
      const { phase, fail, rejected } = /** @type {NonNullable<Draft['send']>} */ (d.send), ask = u.asking === d.id, busy = u.busy[d.id]
      const [chip, cls, note] = phase === 'sending' ? [html`<span class="status-chip accent">${spin}${say('out.sending')}</span>`, 'is-sending', ''] : phase === 'failed' ? [html`<span class="status-chip danger">${say('out.failed')}</span>`, 'is-failed', fail ? failText(fail) : say('why.unknown')] : phase === 'partly' ? [html`<span class="status-chip warn">${say('out.partly')}</span>`, 'is-unsure', say('out.partly.note', { s: joined(rejected) })] : [html`<span class="status-chip warn">${say('out.unsure')}</span>`, 'is-unsure', say('out.unsure.note')]
      const b = (/** @type {string} */ act, /** @type {string} */ label, /** @type {string} */ look) => html`<button class="btn btn-xs ${look}" type="button" data-act="${act}" data-id="${d.id}" data-v="${act === 'resend' ? d.rev : ''}" ${busy ? 'disabled' : ''}>${label}</button>`
      const acts = phase === 'failed' ? html`${b('draft', say('out.edit'), 'btn-secondary')}${b('resend', say('out.again'), 'btn-primary')}` : phase === 'partly' ? html`${b('drop', say('out.leave'), 'btn-ghost')}${b('resend', say('out.rest'), 'btn-primary')}` : phase === 'unsure' ? (ask ? html`${b('ask', say('cancel'), 'btn-secondary')}${b('resend', say('out.force'), 'btn-danger')}` : html`${b('drop', say('out.was'), 'btn-secondary')}${b('ask', say('out.not'), 'btn-ghost')}`) : ''
      return html`<div class="outbox-card ${cls}" data-key="o-${d.id}"><div class="outbox-top"><span class="outbox-to">${say('row.to', { s: joined(d.to.concat(d.cc, d.bcc)) })}</span>${chip}</div><div class="outbox-subj">${or(d.subject, say('noSubject'))} · ${shortTime(d.at, now)}</div>
        ${note ? html`<div class="outbox-note">${ask ? say('out.twice') : note}</div>` : ''}${acts ? html`<div class="outbox-actions">${acts}</div>` : ''}</div>`
    })}
    ${lost.map((x) => html`<div class="outbox-card" data-key="l-${x.draft}"><div class="outbox-top"><span class="outbox-to">${say('row.to', { s: joined(x.to) })}</span><span class="status-chip ok">${say('out.sent')}</span></div><div class="outbox-note">${x.copy === 'no-folder' ? say('out.noFolder') : say('out.noCopy')}</div><div class="outbox-actions"><button class="btn btn-xs btn-ghost" type="button" data-act="hush" data-id="${x.draft}">${say('gotIt')}</button></div></div>`)}
  </section>${u.list.items.length > 0 ? html`<div class="sent-divider" data-key="divider">${say('tab.sent')}</div>` : ''}`
}

// ---------- 对话 ----------
const bare = (/** @type {string} */ s) => s.replace(/^(\s*(re|fwd?|回复|答复|转发)\s*[:：]\s*)+/i, '').trim()
/** @param {Ui} u @param {State} s @param {number} now */
function talk(u, s, now) {
  const t = u.talk; if (!t) return ''
  let day = '', subject = '\0'
  const last = t.items.at(-1)
  return html`${s.accounts.length > 1 ? html`<div class="thread-box" data-key="box">${say('talk.box')} <b>${plainly(s.accounts.find((a) => a.id === t.account)?.addr ?? '')}</b></div>` : ''}<main class="panel-body" id="body" data-key="talk-${t.id}"><div class="thread-stream">
    ${t.earlier ? html`<span class="earlier">${spin}</span>` : t.next ? html`<button class="btn btn-xs btn-ghost earlier" type="button" data-act="earlier">${say('talk.earlier')}</button>` : ''}
    ${t.items.length === 0 ? html`<div class="list-empty-filter">${t.fail ? html`<div>${failText(t.fail)}</div><button class="btn btn-sm btn-secondary" type="button" data-act="talk" data-id="${t.id}">${say('retry')}</button>` : spin}</div>` : ''}
    ${t.items.map((m) => {
      const d = dayText(m.at, now), b = bare(m.subject), newDay = d !== day, newSubject = b !== subject; day = d; subject = b
      return html`${newDay ? html`<div class="day-divider" data-key="day-${m.id}"><span class="day-pill">${d}</span></div>` : ''}${bubble(u, m, newSubject && b !== '', m === last)}`
    })}
    ${waiting(u).map((d) => {
      const ai = byAi(d), old = altered(u, d)
      return html`<div class="ai-draft-card ${ai ? '' : 'is-mine'} ${old ? 'is-changed' : ''}" data-key="w-${d.id}"><div class="ai-draft-head"><span class="ai-draft-title">${ai ? ICONS.sparkle : ICONS.edit} ${ai ? say('talk.ai', { bot: botOf(d) }) : say('talk.mine')}</span>${old ? html`<span class="status-chip warn">${say('talk.changed')}</span>` : html`<span class="ai-draft-tag">${say('talk.unsent')}</span>`}</div>
      ${old ? diff(changes(old, d)) : ''}<div class="ai-draft-preview">${or(d.text, say('talk.blank'))}</div>${ai ? strangers(d) : ''}
      <div class="ai-draft-foot">${ai ? html`<span class="ai-draft-hint">${old ? say('talk.again') : say('talk.check')}</span>` : ''}<div class="ai-draft-actions"><button class="btn btn-xs btn-ghost" type="button" data-act="drop" data-id="${d.id}">${u.asking === d.id ? say('talk.sure') : say('talk.drop')}</button><button class="btn btn-xs btn-primary" type="button" data-act="draft" data-id="${d.id}">${old ? say('talk.see') : ai ? say('talk.edit') : say('talk.go')}</button></div></div></div>`
    })}
  </div></main>`
}
/** @param {Draft} d */
const strangers = (d) => ((d.strangers ?? []).length > 0 ? html`<div class="msg-warn">${say('talk.strangers', { s: joined(d.strangers) })}</div>` : '')
/** 长信先折起来：以前的 4 行，最近的一封 14 行。 @param {string} text @param {boolean} last */
export const isLong = (text, last) => text.length > (last ? 700 : 220) || text.split('\n').length > (last ? 18 : 7)
/** @param {Ui} u @param {Mail} m @param {boolean} subject @param {boolean} last */
function bubble(u, m, subject, last) {
  const long = isLong(m.text, last) || m.more, open = u.open[m.id], all = [...m.to, ...m.cc], busy = u.busy[m.id]
  return html`<article class="msg-row ${m.out ? 'from-me' : 'from-them'}" data-key="m-${m.id}">
    <div class="msg-meta tabular"><span>${m.out ? say('msg.me') : nameOf(m.from)}</span><span>${clock(m.at)}</span>${all.length > 1 ? html`<span class="msg-people" tabindex="0" data-tip="${say(m.cc.length > 0 ? 'msg.peopleCc' : 'msg.people', { s: joined(m.to.map(nameOf)), cc: joined(m.cc.map(nameOf)) })}">${say('msg.more', { n: all.length - 1 })}</span>` : ''}
      <button class="icon-btn icon-btn-sm" type="button" data-act="menu" data-v="mail" data-id="${m.id}" aria-haspopup="menu" aria-label="${say('msg.menu')}">${ICONS.more}</button></div>
    <div class="msg-bubble">
      ${subject ? html`<div class="msg-subj">${m.subject}</div>` : ''}
      ${m.verified === 'no' && !m.out ? html`<div class="msg-warn">${say('msg.unverified')}</div>` : ''}
      ${m.replyTo ? html`<div class="msg-warn">${say('msg.replyTo', { addr: m.replyTo.addr })}</div>` : ''}
      ${m.fail ? html`<div class="msg-warn">${say('msg.fail', { why: failShort(m.fail) })}</div>` : ''}
      <div class="msg-body ${long && !open ? `is-clamped ${last ? 'is-tall' : ''}` : ''}">${or(m.text, m.fail ? '' : m.files.length > 0 ? say('msg.onlyFiles') : say('noText'))}</div>
      ${m.fail ? html`<button class="fold-btn" type="button" data-act="full" data-id="${m.id}">${busy ? spin : ''}${say('msg.refetch')}</button>` : long ? html`<button class="fold-btn" type="button" data-act="unfold" data-id="${m.id}">${busy ? html`${spin}${say('msg.fetching')}` : open ? say('msg.fold') : say('msg.unfold')}</button>` : ''}
      ${m.hidden ? html`<div class="msg-note">${say('msg.hidden')}</div>` : ''}
      ${m.quoted || m.hasHtml ? html`<div class="msg-util-row">${m.quoted ? html`<button class="quote-toggle" type="button" data-act="quote" data-id="${m.id}">${u.quotes[m.id] ? say('msg.unquote') : say('msg.quote')}</button>` : ''}${m.hasHtml ? html`<button class="html-link-btn" type="button" data-act="original" data-id="${m.id}">${say('msg.html')} ${ICONS.external}</button>` : ''}</div>` : ''}
      ${m.quoted && u.quotes[m.id] ? html`<div class="quote-box">${m.quoted}</div>` : ''}
      ${m.files.length > 0 ? html`<div class="att-list">${m.files.map((f) => attachment(u, m, f))}</div>` : ''}
    </div></article>`
}
/** 附件对应的下载：这次点的按编号找；面板重新加载过，就按信、名字和大小找。 @param {Ui} u @param {Mail} m @param {{ part: string; name: string; size: number }} f @returns {Transfer | undefined} */
export const transferOf = (u, m, f) => u.transfers.findLast((t) => t.mail === m.id && t.part === f.part)
/** @param {Ui} u @param {Mail} m @param {{ part: string; name: string; size: number }} f */
function attachment(u, m, f) {
  const t = transferOf(u, m, f), run = t?.status === 'running', done = t?.status === 'done', bad = t?.status === 'failed'
  const pct = run && t.size > 0 ? Math.min(99, Math.floor((t.got / t.size) * 100)) : 0
  const b = (/** @type {string} */ act, /** @type {string} */ label, /** @type {unknown} */ icon) => html`<button class="icon-btn icon-btn-sm" type="button" data-act="${act}" data-id="${act === 'save' ? m.id : t?.id}" data-part="${f.part}" aria-label="${say('att.label', { label, name: f.name })}" data-tip="${label}">${icon}</button>`
  return html`<div class="att-card" data-key="f-${m.id}-${f.part}"><div class="att-left"><span class="att-icon">${done ? ICONS.check : ICONS.file}</span><div class="att-info"><div class="att-name" data-tip="${f.name}">${f.name}</div><div class="att-size ${bad || (t?.short ?? 0) > 0 ? 'bad' : done ? 'ok' : ''}">${run ? `${pct}% · ${sizeText(f.size)}` : done ? (t.short > 0 ? say('att.short', { size: sizeText(t.short) }) : say('att.done')) : bad ? say('att.fail', { why: failShort(t.fail) }) : sizeText(f.size)}</div></div></div>
    ${run ? b('cancel', say('att.cancel'), ICONS.x) : done ? b('folder', say('att.folder'), ICONS.external) : b('save', bad ? say('att.again') : say('att.save'), ICONS.download)}${run ? html`<span class="att-bar" data-css="width:${pct}%"></span>` : ''}</div>`
}

// ---------- 写信 ----------
/** @param {Ui} u @param {State} s */
function write(u, s) {
  const c = u.c; if (!c) return ''
  const d = c.draft, b = c.base, ai = byAi(d), k = `${b.id}-${c.gen}`, g = c.gate, what = g ? changes(g.old, g.next) : [], mark = (/** @type {Field} */ name) => (g && !g.held && what.some((x) => x.key === name && x.text) ? 'is-changed-field' : '')
  const field = (/** @type {'to' | 'cc' | 'bcc'} */ id, /** @type {string} */ label, /** @type {string[]} */ value, /** @type {string} */ hint, /** @type {unknown} */ extra) => html`<div class="compose-row ${mark(id)}" data-key="${id}-${k}"><label class="compose-label" for="${id}">${label}</label><textarea class="compose-input" id="${id}" rows="1" placeholder="${hint}" autocomplete="off" spellcheck="false">${value.join(say('w.joinTo'))}</textarea>${extra}</div>`
  const gate = g ? html`<div class="compose-changed-card" role="alert" data-key="gate"><div class="compose-changed-title">${say(ai ? (g.blocked ? 'w.changedNot' : 'w.changed') : g.blocked ? 'w.changedMeNot' : 'w.changedMe')}</div>
      ${diff(what, html`<button class="btn btn-xs btn-ghost" type="button" data-act="before">${g.before ? say('w.after') : say('w.before')}</button>`)}
      ${g.before ? html`<div class="prev-body-box">${g.old.text}</div>` : ''}
      ${g.held ? html`<div class="compose-line-actions"><button class="btn btn-xs btn-primary" type="button" data-act="review">${say('w.new')}</button><button class="btn btn-xs btn-secondary" type="button" data-act="mine">${say('w.mine')}</button></div>` : html`<label class="pop-confirm-check"><input type="checkbox" data-in="reviewed" ${g.ok ? 'checked' : ''}><span>${say('w.checked')}</span></label>`}</div>` : ''
  const mine = s.accounts.find((a) => a.id === c.typed.account), from = plainly(mine?.addr ?? '')
  const lost = c.gone ? html`<div class="compose-line warn" role="alert" data-key="gone"><b>${say('w.gone')}</b>${say('w.gone.sub')}<div class="compose-line-actions"><button class="btn btn-xs btn-primary" type="button" data-act="mine">${say('w.saveAs')}</button></div></div>` : ''
  return html`<main class="panel-body" id="body" data-key="write-${b.id}">
    ${gate || (ai ? html`<div class="ai-banner" data-key="banner"><div class="ai-banner-text">${ICONS.sparkle}<span>${say('w.by', { bot: botOf(d) })} <span class="ai-banner-sub">${say('w.by.sub')}</span></span></div></div>` : '')}
    ${lost}
    ${c.error ? html`<div class="compose-line danger" role="alert" data-key="error">${c.error}</div>` : ''}
    ${u.picking === d.id ? html`<div class="compose-line" role="status" data-key="picking">${say('w.picking')}<div class="compose-line-actions"><button class="btn btn-xs btn-secondary" type="button" data-act="unpick">${say('w.unpick')}</button></div></div>` : ''}
    <div class="compose-form" id="form" data-key="form" ${c.sending ? 'inert' : ''}>
      ${s.accounts.length > 1 ? html`<div class="compose-row ${mark('from')}" data-key="from-${k}"><label class="compose-label" for="from">${say('diff.from')}</label><select class="compose-select" id="from">${s.accounts.map((a) => html`<option value="${a.id}" ${a.id === b.account ? 'selected' : ''}>${plainly(a.addr)} · ${a.name}</option>`)}</select></div>${from && (from !== mine?.addr.toLowerCase() || from.length > 28) ? html`<div class="compose-line" data-key="from-full">${say('w.fromFull', { addr: from })}</div>` : ''}` : ''}
      ${field('to', say('diff.to'), b.to, say('w.toHint'), c.cc ? '' : html`<button class="btn btn-xs btn-ghost" type="button" data-act="cc">${say('diff.cc')}</button>`)}
      ${ai && (d.strangers ?? []).length > 0 ? html`<div class="compose-line warn"><b>${say('w.first')}</b> ${say('w.first.sub', { s: joined(d.strangers) })}</div>` : ''}
      ${c.cc ? html`${field('cc', say('diff.cc'), b.cc, say('w.ccHint'), '')}${field('bcc', say('diff.bcc'), b.bcc, say('w.bccHint'), '')}` : ''}
      <div class="compose-row ${mark('subject')}" data-key="subject-${k}"><label class="compose-label" for="subject">${say('diff.subject')}</label><input class="compose-input" id="subject" type="text" value="${b.subject}" autocomplete="off"></div>
      <div class="compose-body-wrap ${mark('text')}" data-key="text-${k}"><textarea class="compose-textarea" id="text" aria-label="${say('diff.text')}" placeholder="${say('w.textHint')}">
${b.text}</textarea></div>
      ${d.files.length > 0 || c.up ? html`<div class="compose-body-wrap" data-css="flex:none;min-height:0"><div class="compose-atts">${d.files.map((f) => html`<span class="compose-att-pill" data-key="${f.id}">${ICONS.paperclip}<span class="compose-att-name" data-tip="${f.name}">${f.name}</span><span class="compose-att-size">${sizeText(f.size)}</span><button class="icon-btn" type="button" data-act="unfile" data-id="${f.id}" aria-label="${say('w.unfile', { name: f.name })}">${ICONS.x}</button></span>`)}${c.up ? html`<span class="compose-att-pill">${spin}<span class="compose-att-name">${c.up.name}</span><span class="compose-att-size">${Math.floor((c.up.got / Math.max(1, c.up.size)) * 100)}%</span></span>` : ''}</div></div>` : ''}
      ${c.ask ? html`<div class="inline-confirm" role="alert"><span class="inline-confirm-text">${say('w.drop')}</span><div class="compose-line-actions"><button class="btn btn-xs btn-secondary" type="button" data-act="trash">${say('cancel')}</button><button class="btn btn-xs btn-danger" type="button" data-act="trash-yes">${say('w.drop.yes')}</button></div></div>` : ''}
    </div></main>`
}

// ---------- 底栏和收信方式 ----------
/** @param {Ui} u @param {State} s */
function footer(u, s) {
  if (u.view === 'talk') {
    const ready = !!lastMail(u.talk), off = ready ? '' : 'disabled'
    return html`<div class="reply-dock" data-key="dock"><button class="reply-trigger" type="button" data-act="reply" ${off}>${say('dock.reply', { name: u.talk ? nameOf(u.talk.who) : '' })}</button><button class="icon-btn" type="button" data-act="reply-all" aria-label="${say('replyAll')}" data-tip="${say('replyAll')}" ${off}>${ICONS.replyAll}</button><button class="icon-btn" type="button" data-act="forward" aria-label="${say('forward')}" data-tip="${say('forward')}" ${off}>${ICONS.forward}</button></div>`
  }
  if (u.view === 'write' && u.c) {
    const c = u.c, n = c.draft.to.length + c.draft.cc.length + c.draft.bcc.length, off = c.sending || (c.gate && !c.gate.ok) || c.gone || c.up || u.picking === c.draft.id
    return html`<div class="compose-footer" data-key="send"><div class="compose-footer-left"><button class="icon-btn" type="button" data-act="pick" aria-label="${say('w.attach')}" data-tip="${say('w.attach.tip')}" ${c.sending ? 'disabled' : ''}>${ICONS.paperclip}</button><button class="btn btn-xs btn-ghost" type="button" data-act="keep" ${c.sending ? 'disabled' : ''}>${ICONS.save} ${say('w.keep')}</button><button class="icon-btn btn-trash" type="button" data-act="trash" aria-label="${say('w.discard')}" data-tip="${say('w.discard')}" ${c.sending ? 'disabled' : ''}>${ICONS.trash}</button></div>
      <div class="compose-footer-right"><span class="save-state">${c.gate && !c.gate.ok && !c.gate.held ? say('w.tick') : c.dirty ? '' : c.saved ? say('w.saved') : ''}</span><button class="btn btn-sm btn-primary" type="button" data-act="send" ${off ? 'disabled' : ''}>${c.sending ? html`${spin} ${say('w.sending')}` : html`${ICONS.send} ${n > 10 ? say('w.sendTo', { n }) : say('w.send')}`}</button></div></div>`
  }
  const event = s.settings.mode === 'event', held = s.eventCheck !== null, bad = event && botTrouble(s) !== null, bot = s.settings.bot?.name ?? ''
  return html`<footer class="panel-footer" data-key="foot"><button class="mode-trigger ${bad ? 'is-danger' : held ? 'is-held' : event ? 'is-event' : ''} ${u.modes ? 'open' : ''}" id="modes" type="button" data-act="modes" aria-expanded="${u.modes}" aria-haspopup="dialog"><span class="dot ${bad ? 'dot-danger' : held || s.hushing ? 'dot-warn' : event ? 'dot-accent' : 'dot-ok'}"></span><span class="mode-trigger-label mode-label-full">${s.hushing ? say('mode.hushing') : held ? (s.eventCheck === 'checking' ? say('mode.checking') : say('mode.unchecked')) : event ? say('mode.eventOf', { bot }) : say('mode.silentOf', { every: everyText(s.settings.every) })}</span><span class="mode-trigger-label mode-label-short">${s.hushing ? say('mode.hushing') : held ? say('mode.held') : event ? say('mode.event') : say('mode.silent')}</span>${u.modes ? ICONS.chevronUp : ICONS.chevronDown}</button>
    <button class="footer-link" type="button" data-act="web-accounts" aria-label="${say('settings')}" data-tip="${say('settings.tip')}"><span class="footer-link-text">${say('settings')}</span> ${ICONS.external}</button></footer>`
}
/** @param {Ui} u @param {State} s */
function modes(u, s) {
  const event = s.settings.mode === 'event', held = s.eventCheck, busy = u.busy.mode ? 'disabled' : '', guide = u.guide && !event && !held
  const opt = (/** @type {string} */ id, /** @type {string} */ name, /** @type {string} */ tag, /** @type {string} */ desc, /** @type {boolean} */ cur, /** @type {boolean} */ tick) => html`<button class="mode-opt ${cur ? 'active' : ''}" type="button" role="radio" aria-checked="${tick}" data-act="mode" data-v="${id}" ${busy}><span class="mode-opt-main"><span class="mode-opt-name">${name} <span class="mode-opt-scene">${tag}</span></span><span class="mode-opt-desc">${desc}</span></span><span class="mode-opt-tick">${tick ? ICONS.check : ''}</span></button>`
  const names = s.accounts.filter((a) => s.settings.eventAccounts.includes(a.id)).map((a) => boxName(s, a.id))
  return html`<div class="mode-popover open" role="dialog" aria-label="${say('mode.title')}" data-key="modes"><div class="mode-pop-head"><span class="mode-pop-title">${say('mode.title')}</span><button class="icon-btn icon-btn-sm" type="button" data-act="modes" aria-label="${say('close')}">${ICONS.x}</button></div>
    <div class="mode-pop-scroll"><div class="mode-opt-list" role="radiogroup" aria-label="${say('mode.title')}">${opt('silent', say('mode.silent'), say('mode.default'), say('mode.silent.sub'), !event && !guide && !held, !event && !held)}${opt('event', say('mode.event'), say('mode.toBot'), say('mode.event.sub'), event || guide || held !== null, event)}</div>
    ${s.hushing ? html`<div class="pop-sub-box" role="status"><div class="pop-line"><b>${say('mode.hushing')}</b></div><div class="pop-line pop-line-sub">${say('mode.hushing.sub')}</div></div>`
      : held ? html`<div class="pop-sub-box"><div class="pop-line"><b>${say('mode.held.title')}</b></div><div class="pop-line pop-line-sub">${say(held === 'checking' ? 'mode.checking.sub' : 'mode.unchecked.sub')}</div></div>`
      : guide ? html`<div class="pop-sub-box"><div class="pop-line">${say('mode.guide')}</div><div class="pop-line-actions"><button class="btn btn-xs btn-secondary" type="button" data-act="guide-off">${say('mode.guide.no')}</button><button class="btn btn-xs btn-primary" type="button" data-act="web-filter">${say('mode.go')} ${ICONS.external}</button></div></div>`
      : event ? html`<div class="pop-sub-box"><div class="pop-line"><b>${say('mode.given', { name: s.settings.bot?.name ?? '' })}</b></div><div class="pop-line pop-line-sub">${say(names.length < s.accounts.length ? 'mode.joinedSome' : 'mode.joined', { names: joined(names) })}</div>${s.handoff.waiting > 0 ? html`<div class="pop-line pop-line-sub">${say('mode.waiting', { n: s.handoff.waiting })}</div>` : ''}${s.blockedCodes > 0 ? html`<div class="pop-line pop-line-sub">${say('mode.codes', { n: s.blockedCodes })} <button class="btn btn-xs btn-ghost mode-pop-link" type="button" data-act="web-codes">${say('mode.codes.do')} ${ICONS.external}</button></div>` : ''}</div>`
      : html`<div class="pop-sub-box"><div class="pop-sub-label">${say('mode.every')}</div><div class="interval-chips" role="radiogroup" aria-label="${say('mode.every')}">${EVERY.map((n) => html`<button class="interval-chip ${s.settings.every === n ? 'active' : ''}" type="button" role="radio" aria-checked="${s.settings.every === n}" data-act="every" data-v="${n}" ${busy}>${everyName(n)}</button>`)}</div></div>`}</div>
    ${guide ? '' : html`<div class="mode-pop-foot"><span class="mode-pop-foot-hint">${say('mode.foot')}</span><button class="btn btn-xs btn-ghost mode-pop-link" type="button" data-act="web-filter">${say('mode.go')} ${ICONS.external}</button></div>`}</div>`
}

// ---------- 已删除 ----------
/** @param {Ui} u @param {State} s @param {number} now */
function trash(u, s, now) {
  const { items, next, loading, fail } = u.trash, tag = s.accounts.length > 1
  return html`<main class="panel-body" id="body" data-key="trash"><div class="trash-notice">${say('trash.note')}</div>
    ${items.length === 0 ? html`<div class="list-empty-filter">${loading ? spin : fail ? html`<div>${failText(fail)}</div><button class="btn btn-sm btn-secondary" type="button" data-act="open-trash">${say('retry')}</button>` : html`<div>${say('trash.empty')}</div><div class="ghost">${say('trash.empty.sub')}</div>`}</div>`
      : html`<div role="list">${items.map((t) => html`<div class="trash-row" role="listitem" data-key="t-${t.id}"><div class="trash-row-main"><div class="mail-row-top"><span class="mail-sender-wrap"><span class="mail-sender">${t.box === 'sent' ? say('row.to', { s: joined(t.to.map(nameOf)) }) : nameOf(t.from)}</span>${tag ? html`<span class="acct-tag">${boxName(s, t.account)}</span>` : ''}</span><span class="mail-time">${shortTime(t.trashedAt, now)}</span></div><div class="mail-subject">${or(t.subject, say('noSubject'))}</div><div class="mail-snippet">${t.snippet}</div></div>
        <button class="btn btn-xs btn-secondary" type="button" data-act="restore" data-id="${t.id}" ${u.busy[t.id] ? 'disabled' : ''}>${u.busy[t.id] ? spin : say('trash.back')}</button></div>`)}</div>`}
    ${items.length > 0 && (next || fail) ? html`<div class="list-end">${loading ? spin : html`${fail ? html`<span>${failText(fail)}</span>` : ''}<button class="btn btn-sm btn-ghost" type="button" data-act="more-trash">${say('older')}</button>`}</div>` : ''}</main>`
}

// ---------- 小菜单 ----------
/** @param {Ui} u @param {State} s */
function menu(u, s) {
  if (!u.menu) return ''
  const item = (/** @type {string} */ act, /** @type {unknown} */ label, /** @type {Record<string, any>} */ o = {}) => html`<button class="pop-menu-item ${o.on ? 'active' : ''} ${o.cls ?? ''}" type="button" role="menuitem" data-act="${act}" data-v="${o.v ?? ''}" data-id="${o.id ?? ''}"><span class="pop-menu-item-left">${o.dot ? html`<span class="dot dot-${o.dot}"></span>` : o.icon ?? ''}<span>${label}</span></span>${o.right ? html`<span class="tabular">${o.right}</span>` : o.on ? ICONS.check : ''}</button>`
  const line = html`<div class="pop-menu-sep"></div>`
  let inside = /** @type {unknown} */ ('')
  if (u.menu === 'box') inside = html`${s.accounts.length > 1 ? item('account', say('allBoxes'), { on: !u.account, v: '' }) : ''}${s.accounts.map((a) => item('account', boxName(s, a.id), { on: u.account === a.id, v: a.id, dot: phaseOf(a).tone, right: a.unread || '' }))}${line}${item('web-accounts', say('menu.boxes'), { icon: ICONS.external })}`
  if (u.menu === 'more') inside = html`${item('open-trash', say('trash.name'), { icon: ICONS.trash, right: s.trashed || '' })}${line}${item('web-filter', say('menu.filter'), { icon: ICONS.sliders })}${item('web-blocked', say('menu.blocked'), { icon: ICONS.shield, right: s.blocked || '' })}${item('web-accounts', say('menu.accounts'), { icon: ICONS.mail })}`
  if (u.menu === 'time') inside = [[0, say('f.any')], [1, say('f.today')], [7, say('f.week')], [30, say('f.month')]].map(([n, name]) => item('days', name, { on: u.f.days === n, v: n }))
  if (u.menu === 'from') {
    const seen = [...new Map(u.list.items.filter((c) => c.kind === 'person').map((c) => [c.who.addr, c.who])).values()].slice(0, 6)
    inside = html`<div class="menu-input"><input type="text" id="from-text" placeholder="${say('f.from.hint')}" aria-label="${say('f.from')}" autocomplete="off"></div>${u.f.from ? item('from', say('f.from.any'), { v: '' }) : ''}${seen.map((p) => item('from', nameOf(p), { v: p.addr, on: u.f.from === p.addr }))}`
  }
  if (u.menu === 'talk') inside = html`${item('reply-all', say('replyAll'), { icon: ICONS.replyAll })}${item('forward', say('forward'), { icon: ICONS.forward })}${line}${item('unseen', say('menu.unseen'), { icon: ICONS.mail })}${item('copy-addr', say('menu.copy'), { icon: ICONS.file })}${line}${item('delete', u.talk && u.talk.count > 1 ? say('menu.delAll', { n: u.talk.count }) : say('menu.del'), { cls: 'is-danger', icon: ICONS.trash })}`
  if (u.menu === 'row') {
    const c = u.list.items.find((x) => x.id === u.of)
    inside = c ? html`${item(c.unread > 0 ? 'read' : 'unseen', c.unread > 0 ? say('menu.seen') : say('menu.unseen'), { id: c.id, icon: ICONS.mail })}${line}${item('delete', c.count > 1 ? say('menu.delAll', { n: c.count }) : say('menu.del'), { id: c.id, cls: 'is-danger', icon: ICONS.trash })}` : ''
  }
  if (u.menu === 'mail') {
    const m = u.talk?.items.find((x) => x.id === u.of)
    inside = html`${item('reply', say('menu.reply'), { id: u.of, icon: ICONS.reply })}${item('reply-all', say('replyAll'), { id: u.of, icon: ICONS.replyAll })}${item('forward', say('forward'), { id: u.of, icon: ICONS.forward })}${m?.hasHtml ? item('original', say('msg.html'), { id: u.of, icon: ICONS.external }) : ''}${line}${item('delete-one', say('menu.delOne'), { id: u.of, cls: 'is-danger', icon: ICONS.trash })}`
  }
  return html`<div class="pop-menu" id="menu" role="menu" data-css="${u.at}" data-key="menu-${u.menu}-${u.of}">${inside}</div>`
}

