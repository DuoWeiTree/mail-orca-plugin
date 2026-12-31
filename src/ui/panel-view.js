// 面板长什么样：只管把情况拼成网页，不碰页面、不发请求，自动测试直接用。
import { ago, boxName, clock, dayText, html, ICONS, nameOf, plainly, shortTime, sizeText } from './common.js'
import { mismatch, ver } from './version.js'
import { botTrouble, brokenText, buttonsOf, EVERY, everyText, failShort, failText, onlyNew, phaseOf, providerName, swapsBot } from './words.js'
/** @import { Conversation, Door, Draft, Fail, Mail, Person, Sent, State, Transfer, Trashed } from '../protocol.ts' */
/** @typedef {{ unread: boolean; hasFile: boolean; aiDraft: boolean; days: number; from: string }} Filters */
/** 人看过以后内容又变了：old 是看过的那一版，next 是现在的。blocked 是点了发送被拦下的；held 是人自己也改了、还没换成新的。
 * @typedef {{ old: Draft; next: Draft; blocked: boolean; held: boolean; ok: boolean; before: boolean }} Gate */
/** 正在写的那一份。draft 是人看到的那一版（发送时带它的 rev），base 是打开那一刻填进框里的，gen 变了就整个重填。
 * @typedef {{ draft: Draft; base: Draft; gen: number; typed: { account: string; to: string; cc: string; bcc: string; subject: string; text: string }; dirty: boolean; touched: boolean; fresh: boolean; saved: number; saving: Promise<boolean> | null; leaving: boolean; from: 'list' | 'talk'; sending: boolean; gate: Gate | null; gone: boolean; cc: boolean; ask: boolean; error: string; up: { name: string; got: number; size: number } | null }} Compose */
/** @typedef {{ id: string; who: Person; account: string; kind: string; count: number; items: Mail[]; next: string | null; loading: boolean; earlier: boolean; fail: Fail | null }} Talk */
/** @typedef {{ state: State | null; dead: string; view: 'list' | 'talk' | 'write' | 'trash'; box: 'inbox' | 'drafts' | 'sent'; account: string; q: string; f: Filters
 *   list: { items: Conversation[]; next: string | null; loading: boolean; more: boolean; fail: Fail | null; far: '' | 'busy' | 'done'; farFail: string }; win: [number, number]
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
const list1 = (/** @type {string[]} */ a) => a.map((x) => x.trim().toLowerCase()).sort().join('\n')
/** 草稿和看过的那一版比，哪几样变了。附件和发件邮箱只在变了时才写。 @param {Draft} old @param {Draft} next @returns {{ key: string; text: string }[]} */
export function changes(old, next) {
  const people = (/** @type {string[]} */ a, /** @type {string[]} */ b) => {
    if (list1(a) === list1(b)) return ''
    const low = (/** @type {string[]} */ x) => x.map((y) => y.toLowerCase()), add = b.filter((x) => !low(a).includes(x.toLowerCase())), del = a.filter((x) => !low(b).includes(x.toLowerCase()))
    return [add.length > 0 ? `新增 ${add.join('、')}` : '', del.length > 0 ? `去掉 ${del.join('、')}` : ''].filter(Boolean).join('；')
  }
  const names = (/** @type {Draft} */ d) => d.files.map((f) => f.name)
  const out = [{ key: '收件人', text: people(old.to, next.to) }, { key: '抄送', text: people(old.cc, next.cc) }]
  if (old.bcc.length + next.bcc.length > 0) out.push({ key: '密送', text: people(old.bcc, next.bcc) })
  if (old.account !== next.account) out.push({ key: '发件', text: '换了发件邮箱' })
  if (old.subject !== next.subject) out.push({ key: '主题', text: next.subject.trim() ? `改为「${next.subject}」` : '删掉了' })
  out.push({ key: '正文', text: old.text === next.text ? '' : textChange(old.text, next.text) })
  if (old.files.map((f) => f.id).join() !== next.files.map((f) => f.id).join()) out.push({ key: '附件', text: people(names(old), names(next)) || '有变动' })
  return out
}
/** @param {string} a @param {string} b */
function textChange(a, b) {
  const cut = (/** @type {string} */ t) => t.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean), x = cut(a), y = cut(b), at = y.findIndex((t, i) => t !== x[i])
  if (at < 0) return y.length < x.length ? `删掉了后面 ${x.length - y.length} 段` : '改了空行'
  return y.filter((t, i) => t !== x[i]).length > 1 ? '改了几处' : `第 ${at + 1} 段改为：${(y[at] ?? '').slice(0, 60)}${(y[at] ?? '').length > 60 ? '…' : ''}`
}
/** AI 在你看过之后又改过。 @param {Ui} u @param {Draft} d */
export const altered = (u, d) => { const old = u.seen[d.id]; return byAi(d) && old && old.rev !== d.rev && changes(old, d).some((x) => x.text && (x.key !== '附件' || x.text.includes('去掉'))) ? old : null }
/** @param {{ key: string; text: string }[]} all @param {unknown} [more] */
const diff = (all, more) => html`<div class="ai-diff-strip">${all.map((c) => html`<div class="ai-diff-item"><span class="ai-diff-key">${c.key}</span><span class="${c.text ? 'ai-diff-val-warn' : 'ai-diff-val-ok'}">${c.text || '无变化'}</span>${c.key === '正文' && c.text ? more : ''}</div>`)}</div>`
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
  if (!s) return html`${top('')}${u.dead ? html`<main class="panel-body" data-key="dead"><div class="empty-view"><div class="empty-badge warn">${ICONS.mailLg}</div><h1 class="empty-title">邮件后台没有回应</h1><p class="empty-desc">正在自动重试。一直这样的话，重开一次 Orca。</p></div></main>` : html`<main class="panel-body" data-key="wait"><div class="empty-view">${spin}</div></main>`}`
  const none = s.accounts.length === 0
  const old = mismatch(s.version, '面板')
  return html`${header(u, s)}${old ? html`<div class="ver-off" role="status" data-key="ver"><span>${old.text}</span>${old.stale ? html`<button class="btn btn-xs btn-secondary" type="button" data-act="renew">重新载入</button>` : ''}</div>` : ''}${pending(u, s)}${none || u.view === 'list' || u.view === 'talk' ? strip(u, s) : ''}${none ? empty(s) : u.view === 'talk' ? talk(u, s, now) : u.view === 'write' ? write(u, s) : u.view === 'trash' ? trash(u, s, now) : list(u, s, now)}${none || u.view === 'trash' ? '' : footer(u, s)}${u.modes && !none && u.view === 'list' ? modes(u, s) : ''}${menu(u, s)}`
}

// ---------- 顶栏和提示条 ----------
/** 还没有邮箱、后台没回应时：只有插件名和版本号。 @param {string | undefined} v */
const top = (v) => html`<header class="panel-header" data-key="h-none"><div class="header-left"><span class="ai-draft-title">${ICONS.mail}</span><span class="mailbox-name">邮件</span>${ver(v)}</div></header>`
/** 名字那一格放的是邮箱、人名或「写信」，版本号就放在下面一行，前面带上插件名。 @param {Ui} u @param {State} s */
function header(u, s) {
  const mark = ver(s.version, '邮件')
  if (s.accounts.length === 0) return top(s.version)
  if (u.view === 'talk' && u.talk) return html`<header class="panel-header" data-key="h-talk">
    <div class="header-left"><button class="icon-btn" type="button" data-act="back" aria-label="返回列表" data-tip="返回列表">${ICONS.back}</button>
      <div class="thread-head-meta"><span class="thread-head-name">${nameOf(u.talk.who)}</span><span class="sub-row"><span class="thread-head-addr">${u.talk.who.addr}</span>${mark}</span></div></div>
    <div class="header-right"><button class="icon-btn" type="button" data-act="reply" aria-label="回复" data-tip="回复" ${lastMail(u.talk) ? '' : 'disabled'}>${ICONS.reply}</button><button class="icon-btn" type="button" data-act="menu" data-v="talk" aria-haspopup="menu" aria-label="更多" data-tip="更多">${ICONS.more}</button></div></header>`
  if (u.view === 'trash') return html`<header class="panel-header" data-key="h-trash"><div class="header-left"><button class="icon-btn" type="button" data-act="back" aria-label="返回列表" data-tip="返回列表">${ICONS.back}</button><div class="thread-head-meta"><span class="mailbox-name">已删除</span>${mark}</div></div></header>`
  if (u.view === 'write' && u.c) {
    const d = u.c.draft, ai = byAi(d)
    return html`<header class="panel-header" data-key="h-write">
      <div class="header-left"><button class="icon-btn" type="button" data-act="back" aria-label="返回" data-tip="返回，草稿会留着">${ICONS.back}</button><div class="thread-head-meta"><span class="mailbox-name">${ai ? '审核 AI 草稿' : d.replyTo ? '回信' : '写信'}</span>${mark}</div></div>
      <div class="header-right">${ai ? html`<span class="status-chip accent">AI 草稿</span>` : ''}</div></header>`
  }
  const one = s.accounts.find((a) => a.id === u.account), some = one ? [one] : s.accounts, bad = some.filter((a) => a.phase === 'failed'), busy = some.some((a) => a.phase === 'checking'), again = some.filter((a) => a.phase === 'reconnecting')
  const [dot, sub, cls] = bad.length > 0 ? ['dot-danger', one ? failShort(one.fail) : `${bad.length} 个邮箱收不了信`, 'is-danger'] : busy ? ['dot-accent dot-pulse', '正在收信…', 'is-accent'] : again.length > 0 ? ['dot-warn dot-pulse', '连不上，正在重试', ''] : ['dot-ok', one ? plainly(one.addr) : `${s.accounts.length} 个邮箱`, '']
  return html`<header class="panel-header" data-key="h-list">
    <div class="header-left"><button class="mailbox-trigger" type="button" data-act="menu" data-v="box" aria-haspopup="menu"><span class="dot ${dot}"></span><span class="mailbox-meta"><span class="mailbox-name-row"><span class="mailbox-name">${one ? boxName(s, one.id) : s.accounts.length === 1 ? s.accounts[0]?.name : '全部邮箱'}</span><span class="mail-meta-icons">${ICONS.chevronDown}</span></span><span class="sub-row"><span class="mailbox-sub ${cls}">${sub}</span>${mark}</span></span></button></div>
    <div class="header-right"><button class="icon-btn ${busy ? 'spinning' : ''}" type="button" data-act="check" aria-label="收信" data-tip="现在收信">${ICONS.refresh}</button>
      <button class="btn btn-sm btn-primary" type="button" data-act="new" aria-label="写信">${ICONS.edit}<span class="btn-compose-text">写信</span></button>
      <button class="icon-btn" type="button" data-act="menu" data-v="more" aria-haspopup="menu" aria-label="更多" data-tip="更多">${ICONS.more}</button></div></header>`
}
const doorText = (/** @type {Door | undefined} */ d) => (d ? plainly(`${d.host}:${d.port}`) : '')
/** @type {Record<string, string>} */
const WHAT = { addr: '地址', login: '登录名', imap: '收信', smtp: '发信', sender: '发件人名字', sentFolder: '已发送', provider: '邮箱类型', name: '显示名' }
/** @param {string} what @param {string} v */
const said = (what, v) => (['addr', 'login', 'imap', 'smtp'].includes(what) ? plainly(v) : what === 'provider' ? providerName(v) : v || (what === 'sentFolder' ? '自动找' : '（空着）'))
/** 等人点一次才做的事，写信、看信时也挂着。一次一张，先提的在前。字再多也只在中间滚，两个按钮总看得见。 @param {Ui} u @param {State} s */
function pending(u, s) {
  const p = s.pending[0]; if (!p) return ''
  const { no, yes } = buttonsOf(p), off = u.busy.pending ? 'disabled' : '', rest = s.pending.length > 1 ? html`<div class="pop-line pop-line-sub">后面还有 ${s.pending.length - 1} 件</div>` : ''
  const b = (/** @type {'yes' | 'no'} */ v, /** @type {string} */ label, /** @type {string} */ look) => html`<button class="btn btn-xs ${look}" type="button" data-act="pending" data-id="${p.id}" data-v="${v}" ${off}>${label}</button>`
  const row = (/** @type {string} */ k, /** @type {string} */ v, cls = '') => html`<div class="ai-diff-item"><span class="ai-diff-key">${k}</span><span class="${cls}">${v}</span></div>`
  const card = (/** @type {string} */ title, /** @type {unknown} */ body) => html`<div class="compose-changed-card pending-box" role="alert" data-key="ask-${p.id}"><div class="pending-body"><div class="compose-changed-title">${title}</div>${body}</div>${rest}<div class="pop-line-actions">${b('no', no, 'btn-secondary')}${b('yes', yes, 'btn-primary')}</div></div>`
  const addr = plainly(p.addr)
  if (p.kind === 'remove' || p.kind === 'wipe') return html`<div class="inline-confirm pending-card pending-box" role="alert" data-key="ask-${p.id}"><div class="pending-body"><div class="pop-line"><b>${p.kind === 'wipe' ? '清除这台电脑上的所有邮件数据？' : `删除 ${addr}？`}</b></div><div class="pop-line pop-line-sub">${p.kind === 'wipe' ? '邮箱设置、密码、草稿和信都会清掉' : '它在这台电脑上的信和草稿一起清掉'}，找不回来。服务器上的信不受影响。</div></div>${rest}<div class="pop-line-actions">${b('no', no, 'btn-secondary')}${b('yes', yes, 'btn-danger')}</div></div>`
  if (p.kind === 'event') {
    const all = p.accounts ?? [], was = p.was ?? null, more = all.filter((a) => !was?.accounts.includes(a.id)), bot = `「${p.bot?.name ?? ''}」${was && was.bot.id !== p.bot?.id && was.bot.name === p.bot?.name ? '（另一个同名的 bot）' : ''}`, names = (/** @type {typeof all} */ some) => some.map((a) => plainly(a.addr)).join('、')
    if (!was) return card('开启副驾驶？', html`<div class="pop-line">以后 ${names(all)} 的新信会交给${bot}看，谁发来的都算。</div><div class="pop-line pop-line-sub">${onlyNew(s)}</div>`)
    if (swapsBot(p)) return card('换一个 bot 看信？', html`<div class="pop-line">以后 ${names(all)} 的新信改交给${bot}看，不再交给原来的「${was.bot.name}」。</div>`)
    return card('多交一个邮箱的信给 bot？', html`<div class="pop-line">以后 ${names(more)} 的新信也会交给${bot}看，谁发来的都算。</div>`)
  }
  if (p.kind === 'add') return card('添加这个邮箱？', html`<div class="ai-diff-strip">${row('地址', addr, 'ai-diff-val-warn')}${p.login ? row('登录名', plainly(p.login), 'ai-diff-val-warn') : ''}${row('收信', doorText(p.imap))}${row('发信', doorText(p.smtp))}</div><div class="pop-line pop-line-sub">不是你加的，就点「不加」。</div>`)
  const all = p.changes ?? [], servers = all.every((c) => c.what === 'imap' || c.what === 'smtp')
  return card(`${addr} 要${servers ? '换服务器' : '改设置'}`, html`<div class="ai-diff-strip">${all.map((c) => html`${row(WHAT[c.what] ?? c.what, `现在 ${said(c.what, c.from)}`)}${row('换成', said(c.what, c.to), 'ai-diff-val-warn')}`)}</div><div class="pop-line pop-line-sub">不是你改的，就点「不改」。</div>`)
}
/** 一次只挂一条，要人处理的排前面。 @param {Ui} u @param {State} s */
function strip(u, s) {
  /** @param {boolean} bad @param {string} key @param {unknown} title @param {string} sub @param {unknown} buttons @param {string} tip */
  const bar = (bad, key, title, sub, buttons, tip = '') => html`<div class="alert-strip ${bad ? '' : 'is-warn'}" role="status" data-key="strip-${key}"><div class="alert-strip-left"><span class="dot ${bad ? 'dot-danger' : 'dot-warn'}"></span><span class="alert-strip-text" ${tip ? html`tabindex="0" data-tip="${tip}"` : ''}>${title}${sub ? html` <span class="alert-strip-sub">· ${sub}</span>` : ''}</span></div><div class="alert-strip-actions">${buttons}</div></div>`
  const btn = (/** @type {boolean} */ bad, /** @type {string} */ act, /** @type {string} */ label, id = '') => html`<button class="btn btn-xs ${bad ? 'btn-danger-strip' : 'btn-warn-strip'}" type="button" data-act="${act}" data-id="${id}">${label}</button>`
  const hush = (/** @type {string} */ key) => html`<button class="btn btn-xs btn-ghost" type="button" data-act="hush" data-id="${key}">知道了</button>`
  const broken = brokenText(s), failedOne = s.accounts.find((a) => a.phase === 'failed'), bot = botTrouble(s)
  if (broken && !u.hush.broken) return bar(true, 'broken', broken.title, broken.sub, hush('broken'), broken.tip)
  if (failedOne) return bar(true, 'failed', `「${boxName(s, failedOne.id)}」收不了信`, failShort(failedOne.fail), html`${btn(true, 'web-accounts', '去修改')}<button class="btn btn-xs btn-ghost" type="button" data-act="check" data-id="${failedOne.id}">重试</button>`, failedOne.fail ? failText(failedOne.fail) : '')
  if (bot && !u.hush[`bot-${s.eventCheck ?? s.handoff.problem}`]) return bar(bot.bad, 'bot', bot.title, bot.sub, html`${bot.act ? btn(bot.bad, bot.act, bot.label) : ''}${bot.bad ? '' : hush(`bot-${s.eventCheck ?? s.handoff.problem}`)}`)
  const noSent = s.accounts.find((a) => a.sentMissing)
  if (noSent && !u.hush.sent) return bar(false, 'sent', `「${boxName(s, noSent.id)}」没找到「已发送」`, '发出的信不会留底', html`${btn(false, 'web-accounts', '去选一个')}${hush('sent')}`)
  const lacks = s.accounts.find((a) => a.missing > 0), key = lacks ? `missing-${lacks.id}-${lacks.missing}` : ''
  if (lacks && !u.hush[key]) return bar(false, 'missing', `「${boxName(s, lacks.id)}」有 ${lacks.missing} 封没取到`, '收信时会再试', html`${btn(false, 'check', '再试', lacks.id)}${hush(key)}`, '服务器说这几封还在，但几次都没给。以后每次收信会再试；着急的话到邮箱网页里看')
  if (s.accounts.some((a) => a.passwordInMemoryOnly) && !u.hush.memory) return bar(false, 'memory', '没有密码库', '关掉 Orca 后要重填密码', hush('memory'), '这台电脑没有系统密码库，密码只留在内存里')
  if (s.skill.hint && s.accounts.length > 0 && u.view === 'list') return html`<div class="alert-strip is-info" role="status" data-key="strip-skill"><div class="alert-strip-left"><span class="alert-strip-text">没装 AI 技能，<span class="alert-strip-sub">bot 只能看新信，不能存草稿</span></span></div><div class="alert-strip-actions"><button class="btn btn-xs btn-secondary" type="button" data-act="skill-on" data-tip="会放到 ${s.skill.places.map((p) => p.at).join('、')}" ${u.busy.skill ? 'disabled' : ''}>安装</button><button class="icon-btn icon-btn-sm" type="button" data-act="skill-hint-off" aria-label="关掉，不再提示" data-tip="不再提示">${ICONS.x}</button></div></div>`
  return ''
}
/** 新邮箱已经填好、在等人点的时候，不再说「还没有邮箱」，也不叫人再去填一遍。 @param {State} s */
const empty = (s) => s.pending.some((p) => p.kind === 'add') ? html`<main class="panel-body" data-key="almost"><div class="empty-view"><div class="empty-badge">${ICONS.mailLg}</div><h1 class="empty-title">就差一步</h1><p class="empty-desc">看清地址，点上面的「添加」，就开始收信。</p></div></main>` : html`<main class="panel-body" data-key="empty"><div class="empty-view"><div class="empty-badge">${ICONS.mailLg}</div><h1 class="empty-title">还没有邮箱</h1><p class="empty-desc">添加以后，就能在这里看信、回信。</p>
  <button class="btn btn-primary" type="button" data-act="web-accounts">去添加邮箱 ${ICONS.external}</button><div class="empty-providers">支持阿里、钉钉、腾讯、网易企业邮箱，QQ、163、iCloud、Gmail 等</div></div></main>`

// ---------- 列表 ----------
/** @param {Ui} u @param {State} s @param {number} now */
function list(u, s, now) {
  const unread = s.accounts.reduce((n, a) => n + (!u.account || a.id === u.account ? a.unread : 0), 0), drafts = plain(u), out = outbox(u), ai = drafts.filter(byAi).length
  const tab = (/** @type {string} */ id, /** @type {string} */ name, /** @type {number} */ n, warn = false, tip = '') => html`<button class="folder-tab ${u.box === id ? 'active' : ''}" type="button" role="tab" aria-selected="${u.box === id}" data-act="box" data-v="${id}">${name}${n > 0 ? html`<span class="folder-badge ${warn ? 'warn' : ''}" ${tip ? html`data-tip="${tip}"` : ''}>${n > 999 ? '999+' : n}</span>` : ''}</button>`
  const pill = (/** @type {string} */ id, /** @type {string} */ name, /** @type {boolean} */ on) => html`<button class="filter-pill ${on ? 'active' : ''}" type="button" aria-pressed="${on}" data-act="filter" data-v="${id}">${name}</button>`
  const drop = (/** @type {string} */ id, /** @type {string} */ name, /** @type {boolean} */ on) => html`<button class="filter-pill ${on ? 'active' : ''}" type="button" aria-haspopup="menu" data-act="menu" data-v="${id}">${name} ${ICONS.chevronDown}</button>`
  const time = drop('time', { 0: '时间', 1: '今天', 7: '近 7 天', 30: '近 30 天' }[u.f.days] ?? '时间', u.f.days > 0), inbox = u.box === 'inbox'
  return html`<main class="panel-body" id="body" data-key="list">
    <div class="list-toolbar">
      <div class="folder-tabs" role="tablist">${tab('inbox', '收件箱', unread)}${tab('drafts', '草稿', drafts.length, false, ai > 0 ? `AI 备好的 ${ai} 份` : '')}${tab('sent', '已发送', out.length, true, '有信要处理')}</div>
      <div class="search-box"><span class="search-icon">${ICONS.search}</span><input class="search-input" id="search" type="search" placeholder="搜发件人、主题或关键词…" aria-label="搜索邮件" autocomplete="off" spellcheck="false">${u.q ? html`<button class="search-clear" type="button" data-act="clear-q" aria-label="清空搜索">${ICONS.x}</button>` : ''}</div>
      <div class="filter-row">${u.box === 'drafts' ? pill('aiDraft', 'AI 草稿', u.f.aiDraft) : html`${inbox ? pill('unread', '未读', u.f.unread) : ''}${pill('hasFile', '有附件', u.f.hasFile)}${inbox ? pill('aiDraft', 'AI 草稿', u.f.aiDraft) : ''}${time}${inbox ? drop('from', u.f.from || '发件人', u.f.from !== '') : ''}`}</div>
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
  return html`<div class="sync-bar"><span class="sync-bar-left">${busy ? spin : ''}<span class="tabular">${busy ? '正在收信…' : last ? `上次收信 ${ago(last, now)}` : '还没收过信'}</span></span>${filtering(u) ? html`<button class="btn btn-xs btn-ghost" type="button" data-act="reset">清除筛选</button>` : html`<span class="tabular">${n > 0 ? `${more ? '已列出' : '共'} ${n} ${u.box === 'drafts' ? '份' : '组'}` : ''}</span>`}</div>`
}
/** 长列表只画看得见的那几行，上下用空白撑着。 @param {Ui} u @param {State} s @param {number} now */
function rows(u, s, now) {
  const { items, next, loading, more, fail, far, farFail } = u.list, [from, to] = [Math.max(0, Math.min(u.win[0], items.length)), Math.min(u.win[1], items.length)], tag = !u.account && s.accounts.length > 1
  const foot = more ? html`${spin}` : fail && items.length > 0 ? html`<span>${failText(fail)}</span><button class="btn btn-sm btn-secondary" type="button" data-act="more">再试一次</button>` : next ? html`<button class="btn btn-sm btn-ghost" type="button" data-act="more">更早的</button>` : u.q.trim() ? (far === 'busy' ? html`${spin}<span>正在服务器上找…</span>` : far === 'done' ? html`<span>${farFail || (items.length > 0 ? '服务器上也找过了' : '服务器上也没有')}</span>` : html`<button class="btn btn-sm btn-secondary" type="button" data-act="far">在服务器上找更早的</button>`) : ''
  if (items.length === 0) return html`<div class="list-empty-filter" data-key="none">${loading ? spin : fail ? html`<div>${failText(fail)}</div><button class="btn btn-sm btn-secondary" type="button" data-act="reload">再试一次</button>` : html`<div>${filtering(u) ? '没有找到' : u.box === 'sent' ? '还没有发出的信' : '收件箱是空的'}</div>${u.q.trim() ? foot : ''}${filtering(u) ? html`<button class="btn btn-sm btn-ghost" type="button" data-act="reset">清除筛选</button>` : ''}`}</div>`
  return html`<div class="mail-list" id="rows" role="list" data-key="rows">
    <div class="row-space" data-key="top" data-css="height:${from * ROW}px"></div>
    ${items.slice(from, to).map((c, i) => row(c, tag ? boxName(s, c.account) : '', u.box === 'sent', now, from + i, next ? -1 : items.length, u.drafts.some((d) => d.id === c.aiDraft && altered(u, d)), u.menu === 'row' && u.of === c.id))}
    <div class="row-space" data-key="bottom" data-css="height:${(items.length - to) * ROW}px"></div></div>${foot ? html`<div class="list-end" data-key="end">${foot}</div>` : ''}`
}
/** @param {Conversation} c @param {string} tag @param {boolean} sent @param {number} now @param {number} n @param {number} all @param {boolean} ai @param {boolean} open */
const row = (c, tag, sent, now, n, all, ai, open) => html`<div class="mail-row-wrap ${c.unread > 0 ? 'is-unread' : ''}" role="listitem" aria-setsize="${all}" aria-posinset="${n + 1}" data-key="r-${c.id}"><button class="mail-row ${c.unread > 0 ? 'is-unread' : ''}" type="button" data-act="talk" data-id="${c.id}">
  <span class="unread-slot">${c.unread > 0 ? html`<span class="unread-dot" aria-label="未读"></span>` : ''}</span>
  <span class="mail-row-main"><span class="mail-row-top"><span class="mail-sender-wrap"><span class="mail-sender">${sent ? '发给 ' : ''}${nameOf(c.who)}</span>${c.count > 1 ? html`<span class="thread-count tabular">${c.count}</span>` : ''}${tag ? html`<span class="acct-tag">${tag}</span>` : ''}</span><span class="mail-time">${shortTime(c.at, now)}</span></span>
    <span class="mail-subj-row"><span class="mail-subject">${or(c.subject, '（没有主题）')}</span><span class="mail-meta-icons">${c.aiDraft ? html`<span class="ai-chip">${ICONS.sparkle} ${ai ? 'AI 刚改过' : 'AI 草稿'}</span>` : ''}${c.hasFile ? html`<span role="img" aria-label="有附件">${ICONS.paperclip}</span>` : ''}</span></span>
    <span class="mail-snippet">${c.snippet}</span></span></button><button class="icon-btn icon-btn-sm row-more-btn ${open ? 'keep-visible' : ''}" type="button" data-act="menu" data-v="row" data-id="${c.id}" aria-haspopup="menu" aria-label="更多操作：${nameOf(c.who)}" data-tip="更多操作">${ICONS.more}</button></div>`
/** @param {Ui} u @param {State} s @param {number} now */
function draftRows(u, s, now) {
  const all = shownDrafts(u), tag = !u.account && s.accounts.length > 1
  if (all.length === 0) return html`<div class="list-empty-filter" data-key="none"><div>${filtering(u) ? '没有找到' : '没有草稿'}</div></div>`
  return html`<div class="mail-list" role="list" data-key="drafts">${all.map((d) => html`<button class="mail-row" type="button" role="listitem" data-act="draft" data-id="${d.id}" data-key="r-${d.id}"><span class="unread-slot"></span>
    <span class="mail-row-main"><span class="mail-row-top"><span class="mail-sender-wrap"><span class="mail-sender">${or(d.to.join('、'), '还没写收件人')}</span>${tag ? html`<span class="acct-tag">${boxName(s, d.account)}</span>` : ''}</span><span class="mail-time">${shortTime(d.at, now)}</span></span>
      <span class="mail-subj-row"><span class="mail-subject">${or(d.subject, '（没有主题）')}</span><span class="mail-meta-icons">${byAi(d) ? html`<span class="ai-chip">${ICONS.sparkle} ${botOf(d)}</span>` : ''}${d.files.length > 0 ? ICONS.paperclip : ''}</span></span>
      <span class="mail-snippet">${d.text.slice(0, 120)}</span></span></button>`)}</div>${u.left > 0 ? html`<div class="list-end" data-key="left"><span>还有 ${u.left} 份没列出来：正文太长。先发掉或放弃上面的几份</span></div>` : ''}`
}
/** @param {Ui} u @param {Draft[]} out @param {number} now */
function outboxView(u, out, now) {
  const lost = u.sent.filter((x) => (x.copy === 'no-folder' || x.copy === 'failed') && now - x.at < 86400000 && !u.hush[x.draft] && (!u.account || x.account === u.account))
  if (out.length === 0 && lost.length === 0) return ''
  return html`<section class="outbox-section" aria-label="发件箱" data-key="outbox">
    ${out.length > 0 ? html`<div class="outbox-head"><span>发件箱</span><span class="tabular">${out.length} 封</span></div>` : ''}
    ${out.map((d) => {
      const { phase, fail, rejected } = /** @type {NonNullable<Draft['send']>} */ (d.send), ask = u.asking === d.id, busy = u.busy[d.id]
      const [chip, cls, note] = phase === 'sending' ? [html`<span class="status-chip accent">${spin}发送中</span>`, 'is-sending', ''] : phase === 'failed' ? [html`<span class="status-chip danger">没发出</span>`, 'is-failed', fail ? failText(fail) : '原因不明'] : phase === 'partly' ? [html`<span class="status-chip warn">有人没收到</span>`, 'is-unsure', `没收下的：${rejected.join('、')}`] : [html`<span class="status-chip warn">不确定</span>`, 'is-unsure', '交出去了，但没等到服务器确认。先看下面的已发送里有没有，没有再重发。']
      const b = (/** @type {string} */ act, /** @type {string} */ label, /** @type {string} */ look) => html`<button class="btn btn-xs ${look}" type="button" data-act="${act}" data-id="${d.id}" data-v="${act === 'resend' ? d.rev : ''}" ${busy ? 'disabled' : ''}>${label}</button>`
      const acts = phase === 'failed' ? html`${b('draft', '修改', 'btn-secondary')}${b('resend', '再发一次', 'btn-primary')}` : phase === 'partly' ? html`${b('drop', '不用管了', 'btn-ghost')}${b('resend', '只发给没收到的', 'btn-primary')}` : phase === 'unsure' ? (ask ? html`${b('ask', '取消', 'btn-secondary')}${b('resend', '仍要重发', 'btn-danger')}` : html`${b('drop', '已经发出了', 'btn-secondary')}${b('ask', '没发出，重发', 'btn-ghost')}`) : ''
      return html`<div class="outbox-card ${cls}" data-key="o-${d.id}"><div class="outbox-top"><span class="outbox-to">发给 ${d.to.concat(d.cc, d.bcc).join('、')}</span>${chip}</div><div class="outbox-subj">${or(d.subject, '（没有主题）')} · ${shortTime(d.at, now)}</div>
        ${note ? html`<div class="outbox-note">${ask ? '对方可能会收到两封，确定重发？' : note}</div>` : ''}${acts ? html`<div class="outbox-actions">${acts}</div>` : ''}</div>`
    })}
    ${lost.map((x) => html`<div class="outbox-card" data-key="l-${x.draft}"><div class="outbox-top"><span class="outbox-to">发给 ${x.to.join('、')}</span><span class="status-chip ok">已发出</span></div><div class="outbox-note">${x.copy === 'no-folder' ? '邮箱里没找到「已发送」文件夹，这封没有留底' : '没能存进「已发送」，这封没有留底'}</div><div class="outbox-actions"><button class="btn btn-xs btn-ghost" type="button" data-act="hush" data-id="${x.draft}">知道了</button></div></div>`)}
  </section>${u.list.items.length > 0 ? html`<div class="sent-divider" data-key="divider">已发送</div>` : ''}`
}

// ---------- 对话 ----------
const bare = (/** @type {string} */ s) => s.replace(/^(\s*(re|fwd?|回复|答复|转发)\s*[:：]\s*)+/i, '').trim()
/** @param {Ui} u @param {State} s @param {number} now */
function talk(u, s, now) {
  const t = u.talk; if (!t) return ''
  let day = '', subject = '\0'
  const last = t.items.at(-1)
  return html`${s.accounts.length > 1 ? html`<div class="thread-box" data-key="box">收信邮箱 <b>${plainly(s.accounts.find((a) => a.id === t.account)?.addr ?? '')}</b></div>` : ''}<main class="panel-body" id="body" data-key="talk-${t.id}"><div class="thread-stream">
    ${t.earlier ? html`<span class="earlier">${spin}</span>` : t.next ? html`<button class="btn btn-xs btn-ghost earlier" type="button" data-act="earlier">更早的往来</button>` : ''}
    ${t.items.length === 0 ? html`<div class="list-empty-filter">${t.fail ? html`<div>${failText(t.fail)}</div><button class="btn btn-sm btn-secondary" type="button" data-act="talk" data-id="${t.id}">再试一次</button>` : spin}</div>` : ''}
    ${t.items.map((m) => {
      const d = dayText(m.at, now), b = bare(m.subject), newDay = d !== day, newSubject = b !== subject; day = d; subject = b
      return html`${newDay ? html`<div class="day-divider" data-key="day-${m.id}"><span class="day-pill">${d}</span></div>` : ''}${bubble(u, m, newSubject && b !== '', m === last)}`
    })}
    ${waiting(u).map((d) => {
      const ai = byAi(d), old = altered(u, d)
      return html`<div class="ai-draft-card ${ai ? '' : 'is-mine'} ${old ? 'is-changed' : ''}" data-key="w-${d.id}"><div class="ai-draft-head"><span class="ai-draft-title">${ai ? ICONS.sparkle : ICONS.edit} ${ai ? `AI 备好的草稿 · ${botOf(d)}` : '没写完的回信'}</span>${old ? html`<span class="status-chip warn">刚被 AI 改过</span>` : html`<span class="ai-draft-tag">未发送</span>`}</div>
      ${old ? diff(changes(old, d)) : ''}<div class="ai-draft-preview">${or(d.text, '（还没写）')}</div>${ai ? strangers(d) : ''}
      <div class="ai-draft-foot">${ai ? html`<span class="ai-draft-hint">${old ? '需重看才能发' : '核对后由你发送'}</span>` : ''}<div class="ai-draft-actions"><button class="btn btn-xs btn-ghost" type="button" data-act="drop" data-id="${d.id}">${u.asking === d.id ? '确定丢弃' : '丢弃'}</button><button class="btn btn-xs btn-primary" type="button" data-act="draft" data-id="${d.id}">${old ? '重新查看' : ai ? '修改并发送' : '接着写'}</button></div></div></div>`
    })}
  </div></main>`
}
/** @param {Draft} d */
const strangers = (d) => ((d.strangers ?? []).length > 0 ? html`<div class="msg-warn">你没用这个邮箱给 ${d.strangers.join('、')} 发过信，确认一下地址</div>` : '')
/** 长信先折起来：以前的 4 行，最近的一封 14 行。 @param {string} text @param {boolean} last */
export const isLong = (text, last) => text.length > (last ? 700 : 220) || text.split('\n').length > (last ? 18 : 7)
/** @param {Ui} u @param {Mail} m @param {boolean} subject @param {boolean} last */
function bubble(u, m, subject, last) {
  const long = isLong(m.text, last) || m.more, open = u.open[m.id], all = [...m.to, ...m.cc], busy = u.busy[m.id]
  return html`<article class="msg-row ${m.out ? 'from-me' : 'from-them'}" data-key="m-${m.id}">
    <div class="msg-meta tabular"><span>${m.out ? '你' : nameOf(m.from)}</span><span>${clock(m.at)}</span>${all.length > 1 ? html`<span class="msg-people" tabindex="0" data-tip="${`收件：${m.to.map(nameOf).join('、')}${m.cc.length > 0 ? `；抄送：${m.cc.map(nameOf).join('、')}` : ''}`}">还有 ${all.length - 1} 人</span>` : ''}
      <button class="icon-btn icon-btn-sm" type="button" data-act="menu" data-v="mail" data-id="${m.id}" aria-haspopup="menu" aria-label="这封信的操作">${ICONS.more}</button></div>
    <div class="msg-bubble">
      ${subject ? html`<div class="msg-subj">${m.subject}</div>` : ''}
      ${m.verified === 'no' && !m.out ? html`<div class="msg-warn">没通过发件人核实，可能是冒充的</div>` : ''}
      ${m.replyTo ? html`<div class="msg-warn">回信会发到 ${m.replyTo.addr}，和发件人不一样</div>` : ''}
      ${m.fail ? html`<div class="msg-warn">正文没取到：${failShort(m.fail)}</div>` : ''}
      <div class="msg-body ${long && !open ? `is-clamped ${last ? 'is-tall' : ''}` : ''}">${or(m.text, m.fail ? '' : m.files.length > 0 ? '（只有附件）' : '（没有文字）')}</div>
      ${m.fail ? html`<button class="fold-btn" type="button" data-act="full" data-id="${m.id}">${busy ? spin : ''}再取一次</button>` : long ? html`<button class="fold-btn" type="button" data-act="unfold" data-id="${m.id}">${busy ? html`${spin}正在取全文` : open ? '收起' : '展开全文'}</button>` : ''}
      ${m.hidden ? html`<div class="msg-note">去掉了信里的隐藏文字</div>` : ''}
      ${m.quoted || m.hasHtml ? html`<div class="msg-util-row">${m.quoted ? html`<button class="quote-toggle" type="button" data-act="quote" data-id="${m.id}">${u.quotes[m.id] ? '收起引用' : '⋯ 引用的旧邮件'}</button>` : ''}${m.hasHtml ? html`<button class="html-link-btn" type="button" data-act="original" data-id="${m.id}">在网页里看原样 ${ICONS.external}</button>` : ''}</div>` : ''}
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
  const b = (/** @type {string} */ act, /** @type {string} */ label, /** @type {unknown} */ icon) => html`<button class="icon-btn icon-btn-sm" type="button" data-act="${act}" data-id="${act === 'save' ? m.id : t?.id}" data-part="${f.part}" aria-label="${label}：${f.name}" data-tip="${label}">${icon}</button>`
  return html`<div class="att-card" data-key="f-${m.id}-${f.part}"><div class="att-left"><span class="att-icon">${done ? ICONS.check : ICONS.file}</span><div class="att-info"><div class="att-name" data-tip="${f.name}">${f.name}</div><div class="att-size ${bad || (t?.short ?? 0) > 0 ? 'bad' : done ? 'ok' : ''}">${run ? `${pct}% · ${sizeText(f.size)}` : done ? (t.short > 0 ? `已存，但少了约 ${sizeText(t.short)}，可能打不开` : '已存到「下载」') : bad ? `没下成：${t.fail ? failShort(t.fail) : '原因不明'}` : sizeText(f.size)}</div></div></div>
    ${run ? b('cancel', '取消下载', ICONS.x) : done ? b('folder', '打开所在文件夹', ICONS.external) : b('save', bad ? '重新下载' : '下载', ICONS.download)}${run ? html`<span class="att-bar" data-css="width:${pct}%"></span>` : ''}</div>`
}

// ---------- 写信 ----------
/** @param {Ui} u @param {State} s */
function write(u, s) {
  const c = u.c; if (!c) return ''
  const d = c.draft, b = c.base, ai = byAi(d), k = `${b.id}-${c.gen}`, g = c.gate, what = g ? changes(g.old, g.next) : [], mark = (/** @type {string} */ name) => (g && !g.held && what.some((x) => x.key === name && x.text) ? 'is-changed-field' : '')
  const field = (/** @type {string} */ id, /** @type {string} */ label, /** @type {string[]} */ value, /** @type {string} */ hint, /** @type {unknown} */ extra) => html`<div class="compose-row ${mark(label)}" data-key="${id}-${k}"><label class="compose-label" for="${id}">${label}</label><textarea class="compose-input" id="${id}" rows="1" placeholder="${hint}" autocomplete="off" spellcheck="false">${value.join('，')}</textarea>${extra}</div>`
  const gate = g ? html`<div class="compose-changed-card" role="alert" data-key="gate"><div class="compose-changed-title">这份草稿在你看过之后${ai ? '被 AI 改过' : '变过'}${g.blocked ? '，本次未发出' : ''}</div>
      ${diff(what, html`<button class="btn btn-xs btn-ghost" type="button" data-act="before">${g.before ? '收起' : '看修改前'}</button>`)}
      ${g.before ? html`<div class="prev-body-box">${g.old.text}</div>` : ''}
      ${g.held ? html`<div class="compose-line-actions"><button class="btn btn-xs btn-primary" type="button" data-act="review">看新的</button><button class="btn btn-xs btn-secondary" type="button" data-act="mine">用我写的</button></div>` : html`<label class="pop-confirm-check"><input type="checkbox" data-in="reviewed" ${g.ok ? 'checked' : ''}><span>我已重新核对收件人、抄送和正文</span></label>`}</div>` : ''
  const mine = s.accounts.find((a) => a.id === c.typed.account), from = plainly(mine?.addr ?? '')
  const lost = c.gone ? html`<div class="compose-line warn" role="alert" data-key="gone"><b>这份草稿已经不在了</b>，你看到的这些还没有存。<div class="compose-line-actions"><button class="btn btn-xs btn-primary" type="button" data-act="mine">另存一份</button></div></div>` : ''
  return html`<main class="panel-body" id="body" data-key="write-${b.id}">
    ${gate || (ai ? html`<div class="ai-banner" data-key="banner"><div class="ai-banner-text">${ICONS.sparkle}<span>由「${botOf(d)}」备好 <span class="ai-banner-sub">· 附件要自己加，核对后发送</span></span></div></div>` : '')}
    ${lost}
    ${c.error ? html`<div class="compose-line danger" role="alert" data-key="error">${c.error}</div>` : ''}
    ${u.picking === d.id ? html`<div class="compose-line" role="status" data-key="picking">选文件的窗口开着，选好再发<div class="compose-line-actions"><button class="btn btn-xs btn-secondary" type="button" data-act="unpick">不选了</button></div></div>` : ''}
    <div class="compose-form" id="form" data-key="form" ${c.sending ? 'inert' : ''}>
      ${s.accounts.length > 1 ? html`<div class="compose-row ${mark('发件')}" data-key="from-${k}"><label class="compose-label" for="from">发件</label><select class="compose-select" id="from">${s.accounts.map((a) => html`<option value="${a.id}" ${a.id === b.account ? 'selected' : ''}>${plainly(a.addr)} · ${a.name}</option>`)}</select></div>${from && (from !== mine?.addr.toLowerCase() || from.length > 28) ? html`<div class="compose-line" data-key="from-full">从 ${from} 发出</div>` : ''}` : ''}
      ${field('to', '收件人', b.to, '对方的邮箱，多个用逗号隔开', c.cc ? '' : html`<button class="btn btn-xs btn-ghost" type="button" data-act="cc">抄送</button>`)}
      ${ai && (d.strangers ?? []).length > 0 ? html`<div class="compose-line warn"><b>第一次写给</b> ${d.strangers.join('、')}，确认一下地址</div>` : ''}
      ${c.cc ? html`${field('cc', '抄送', b.cc, '选填', '')}${field('bcc', '密送', b.bcc, '选填，别人看不到', '')}` : ''}
      <div class="compose-row ${mark('主题')}" data-key="subject-${k}"><label class="compose-label" for="subject">主题</label><input class="compose-input" id="subject" type="text" value="${b.subject}" autocomplete="off"></div>
      <div class="compose-body-wrap ${mark('正文')}" data-key="text-${k}"><textarea class="compose-textarea" id="text" aria-label="正文" placeholder="写下正文…">
${b.text}</textarea></div>
      ${d.files.length > 0 || c.up ? html`<div class="compose-body-wrap" data-css="flex:none;min-height:0"><div class="compose-atts">${d.files.map((f) => html`<span class="compose-att-pill" data-key="${f.id}">${ICONS.paperclip}<span class="compose-att-name" data-tip="${f.name}">${f.name}</span><span class="compose-att-size">${sizeText(f.size)}</span><button class="icon-btn" type="button" data-act="unfile" data-id="${f.id}" aria-label="去掉附件：${f.name}">${ICONS.x}</button></span>`)}${c.up ? html`<span class="compose-att-pill">${spin}<span class="compose-att-name">${c.up.name}</span><span class="compose-att-size">${Math.floor((c.up.got / Math.max(1, c.up.size)) * 100)}%</span></span>` : ''}</div></div>` : ''}
      ${c.ask ? html`<div class="inline-confirm" role="alert"><span class="inline-confirm-text">放弃这份草稿？放弃后找不回来</span><div class="compose-line-actions"><button class="btn btn-xs btn-secondary" type="button" data-act="trash">取消</button><button class="btn btn-xs btn-danger" type="button" data-act="trash-yes">放弃</button></div></div>` : ''}
    </div></main>`
}

// ---------- 底栏和收信方式 ----------
/** @param {Ui} u @param {State} s */
function footer(u, s) {
  if (u.view === 'talk') {
    const ready = !!lastMail(u.talk), off = ready ? '' : 'disabled'
    return html`<div class="reply-dock" data-key="dock"><button class="reply-trigger" type="button" data-act="reply" ${off}>回复 ${u.talk ? nameOf(u.talk.who) : ''}…</button><button class="icon-btn" type="button" data-act="reply-all" aria-label="回复全部" data-tip="回复全部" ${off}>${ICONS.replyAll}</button><button class="icon-btn" type="button" data-act="forward" aria-label="转发" data-tip="转发" ${off}>${ICONS.forward}</button></div>`
  }
  if (u.view === 'write' && u.c) {
    const c = u.c, n = c.draft.to.length + c.draft.cc.length + c.draft.bcc.length, off = c.sending || (c.gate && !c.gate.ok) || c.gone || c.up || u.picking === c.draft.id
    return html`<div class="compose-footer" data-key="send"><div class="compose-footer-left"><button class="icon-btn" type="button" data-act="pick" aria-label="加附件" data-tip="加附件，也可以拖进来" ${c.sending ? 'disabled' : ''}>${ICONS.paperclip}</button><button class="btn btn-xs btn-ghost" type="button" data-act="keep" ${c.sending ? 'disabled' : ''}>${ICONS.save} 存草稿</button><button class="icon-btn btn-trash" type="button" data-act="trash" aria-label="放弃草稿" data-tip="放弃草稿" ${c.sending ? 'disabled' : ''}>${ICONS.trash}</button></div>
      <div class="compose-footer-right"><span class="save-state">${c.gate && !c.gate.ok && !c.gate.held ? '先勾选重看' : c.dirty ? '' : c.saved ? '已存' : ''}</span><button class="btn btn-sm btn-primary" type="button" data-act="send" ${off ? 'disabled' : ''}>${c.sending ? html`${spin} 发送中` : html`${ICONS.send} 发送${n > 10 ? `给 ${n} 人` : ''}`}</button></div></div>`
  }
  const event = s.settings.mode === 'event', held = s.eventCheck !== null, bad = event && botTrouble(s) !== null, bot = s.settings.bot?.name ?? ''
  return html`<footer class="panel-footer" data-key="foot"><button class="mode-trigger ${bad ? 'is-danger' : held ? 'is-held' : event ? 'is-event' : ''} ${u.modes ? 'open' : ''}" id="modes" type="button" data-act="modes" aria-expanded="${u.modes}" aria-haspopup="dialog"><span class="dot ${bad ? 'dot-danger' : held || s.hushing ? 'dot-warn' : event ? 'dot-accent' : 'dot-ok'}"></span><span class="mode-trigger-label mode-label-full">${s.hushing ? '正在切到静默…' : held ? (s.eventCheck === 'checking' ? '副驾驶停着 · 等核对' : '副驾驶停着 · 没核对上') : event ? `副驾驶 · ${bot}` : `静默 · ${everyText(s.settings.every)}`}</span><span class="mode-trigger-label mode-label-short">${s.hushing ? '正在切到静默…' : held ? '副驾驶停着' : event ? '副驾驶' : '静默'}</span>${u.modes ? ICONS.chevronUp : ICONS.chevronDown}</button>
    <button class="footer-link" type="button" data-act="web-accounts" aria-label="设置" data-tip="在浏览器里打开设置"><span class="footer-link-text">设置</span> ${ICONS.external}</button></footer>`
}
/** @param {Ui} u @param {State} s */
function modes(u, s) {
  const event = s.settings.mode === 'event', held = s.eventCheck, busy = u.busy.mode ? 'disabled' : '', guide = u.guide && !event && !held
  const opt = (/** @type {string} */ id, /** @type {string} */ name, /** @type {string} */ tag, /** @type {string} */ desc, /** @type {boolean} */ cur, /** @type {boolean} */ tick) => html`<button class="mode-opt ${cur ? 'active' : ''}" type="button" role="radio" aria-checked="${tick}" data-act="mode" data-v="${id}" ${busy}><span class="mode-opt-main"><span class="mode-opt-name">${name} <span class="mode-opt-scene">${tag}</span></span><span class="mode-opt-desc">${desc}</span></span><span class="mode-opt-tick">${tick ? ICONS.check : ''}</span></button>`
  const joined = s.accounts.filter((a) => s.settings.eventAccounts.includes(a.id)).map((a) => boxName(s, a.id))
  return html`<div class="mode-popover open" role="dialog" aria-label="收信方式" data-key="modes"><div class="mode-pop-head"><span class="mode-pop-title">收信方式</span><button class="icon-btn icon-btn-sm" type="button" data-act="modes" aria-label="关闭">${ICONS.x}</button></div>
    <div class="mode-pop-scroll"><div class="mode-opt-list" role="radiogroup" aria-label="收信方式">${opt('silent', '静默', '默认', '不自动打扰，手动或按间隔收信', !event && !guide && !held, !event && !held)}${opt('event', '副驾驶', '交给 bot', '新信即收，滤掉群发广告，攒批交给 bot', event || guide || held !== null, event)}</div>
    ${s.hushing ? html`<div class="pop-sub-box" role="status"><div class="pop-line"><b>正在切到静默…</b></div><div class="pop-line pop-line-sub">新信已经不交给 bot 了，设置正在存，最多等十几秒。</div></div>`
      : held ? html`<div class="pop-sub-box"><div class="pop-line"><b>副驾驶停着，新信先不交给 bot</b></div><div class="pop-line pop-line-sub">${held === 'checking' ? '启动时没读到你点过「开启」的记录。隔一会儿会再核对，核对上就自己恢复。' : '试了几次，都没读到你点过「开启」的记录。重开 Orca 会再核对，也可以去设置里重新开启。'}不想等，就点上面的「静默」。</div></div>`
      : guide ? html`<div class="pop-sub-box"><div class="pop-line">第一次要在设置网页里选好 bot、勾好邮箱，再回这里确认。</div><div class="pop-line-actions"><button class="btn btn-xs btn-secondary" type="button" data-act="guide-off">先用静默</button><button class="btn btn-xs btn-primary" type="button" data-act="web-filter">去设置 ${ICONS.external}</button></div></div>`
      : event ? html`<div class="pop-sub-box"><div class="pop-line"><b>交给「${s.settings.bot?.name ?? ''}」</b></div><div class="pop-line pop-line-sub">参加的邮箱：${joined.join('、')}${joined.length < s.accounts.length ? '（其余继续静默）' : ''}</div>${s.handoff.waiting > 0 ? html`<div class="pop-line pop-line-sub">攒着 ${s.handoff.waiting} 封，稍后一起交</div>` : ''}${s.blockedCodes > 0 ? html`<div class="pop-line pop-line-sub">${s.blockedCodes} 封像验证码，没交 <button class="btn btn-xs btn-ghost mode-pop-link" type="button" data-act="web-codes">去看 ${ICONS.external}</button></div>` : ''}</div>`
      : html`<div class="pop-sub-box"><div class="pop-sub-label">自动收信间隔</div><div class="interval-chips" role="radiogroup" aria-label="自动收信间隔">${EVERY.map(([n, name]) => html`<button class="interval-chip ${s.settings.every === n ? 'active' : ''}" type="button" role="radio" aria-checked="${s.settings.every === n}" data-act="every" data-v="${n}" ${busy}>${name}</button>`)}</div></div>`}</div>
    ${guide ? '' : html`<div class="mode-pop-foot"><span class="mode-pop-foot-hint">选 bot、邮箱和过滤在网页里</span><button class="btn btn-xs btn-ghost mode-pop-link" type="button" data-act="web-filter">去设置 ${ICONS.external}</button></div>`}</div>`
}

// ---------- 已删除 ----------
/** @param {Ui} u @param {State} s @param {number} now */
function trash(u, s, now) {
  const { items, next, loading, fail } = u.trash, tag = s.accounts.length > 1
  return html`<main class="panel-body" id="body" data-key="trash"><div class="trash-notice">不会彻底删除，点「移回」就放回原来的位置。</div>
    ${items.length === 0 ? html`<div class="list-empty-filter">${loading ? spin : fail ? html`<div>${failText(fail)}</div><button class="btn btn-sm btn-secondary" type="button" data-act="open-trash">再试一次</button>` : html`<div>「已删除」是空的</div><div class="ghost">只列出在这里删掉的信</div>`}</div>`
      : html`<div role="list">${items.map((t) => html`<div class="trash-row" role="listitem" data-key="t-${t.id}"><div class="trash-row-main"><div class="mail-row-top"><span class="mail-sender-wrap"><span class="mail-sender">${t.box === 'sent' ? `发给 ${t.to.map(nameOf).join('、')}` : nameOf(t.from)}</span>${tag ? html`<span class="acct-tag">${boxName(s, t.account)}</span>` : ''}</span><span class="mail-time">${shortTime(t.trashedAt, now)}</span></div><div class="mail-subject">${or(t.subject, '（没有主题）')}</div><div class="mail-snippet">${t.snippet}</div></div>
        <button class="btn btn-xs btn-secondary" type="button" data-act="restore" data-id="${t.id}" ${u.busy[t.id] ? 'disabled' : ''}>${u.busy[t.id] ? spin : '移回'}</button></div>`)}</div>`}
    ${items.length > 0 && (next || fail) ? html`<div class="list-end">${loading ? spin : html`${fail ? html`<span>${failText(fail)}</span>` : ''}<button class="btn btn-sm btn-ghost" type="button" data-act="more-trash">更早的</button>`}</div>` : ''}</main>`
}

// ---------- 小菜单 ----------
/** @param {Ui} u @param {State} s */
function menu(u, s) {
  if (!u.menu) return ''
  const item = (/** @type {string} */ act, /** @type {unknown} */ label, /** @type {Record<string, any>} */ o = {}) => html`<button class="pop-menu-item ${o.on ? 'active' : ''} ${o.cls ?? ''}" type="button" role="menuitem" data-act="${act}" data-v="${o.v ?? ''}" data-id="${o.id ?? ''}"><span class="pop-menu-item-left">${o.dot ? html`<span class="dot dot-${o.dot}"></span>` : o.icon ?? ''}<span>${label}</span></span>${o.right ? html`<span class="tabular">${o.right}</span>` : o.on ? ICONS.check : ''}</button>`
  const line = html`<div class="pop-menu-sep"></div>`
  let inside = /** @type {unknown} */ ('')
  if (u.menu === 'box') inside = html`${s.accounts.length > 1 ? item('account', '全部邮箱', { on: !u.account, v: '' }) : ''}${s.accounts.map((a) => item('account', boxName(s, a.id), { on: u.account === a.id, v: a.id, dot: phaseOf(a).tone, right: a.unread || '' }))}${line}${item('web-accounts', '添加或管理邮箱', { icon: ICONS.external })}`
  if (u.menu === 'more') inside = html`${item('open-trash', '已删除', { icon: ICONS.trash, right: s.trashed || '' })}${line}${item('web-filter', '收信与过滤', { icon: ICONS.sliders })}${item('web-blocked', '被过滤的邮件', { icon: ICONS.shield, right: s.blocked || '' })}${item('web-accounts', '邮箱账号', { icon: ICONS.mail })}`
  if (u.menu === 'time') inside = [[0, '不限时间'], [1, '今天'], [7, '近 7 天'], [30, '近 30 天']].map(([n, name]) => item('days', name, { on: u.f.days === n, v: n }))
  if (u.menu === 'from') {
    const seen = [...new Map(u.list.items.filter((c) => c.kind === 'person').map((c) => [c.who.addr, c.who])).values()].slice(0, 6)
    inside = html`<div class="menu-input"><input type="text" id="from-text" placeholder="名字或地址，按回车" aria-label="发件人" autocomplete="off"></div>${u.f.from ? item('from', '不限发件人', { v: '' }) : ''}${seen.map((p) => item('from', nameOf(p), { v: p.addr, on: u.f.from === p.addr }))}`
  }
  if (u.menu === 'talk') inside = html`${item('reply-all', '回复全部', { icon: ICONS.replyAll })}${item('forward', '转发', { icon: ICONS.forward })}${line}${item('unseen', '标为未读', { icon: ICONS.mail })}${item('copy-addr', '复制邮箱地址', { icon: ICONS.file })}${line}${item('delete', u.talk && u.talk.count > 1 ? `整组 ${u.talk.count} 封移到已删除` : '移到已删除', { cls: 'is-danger', icon: ICONS.trash })}`
  if (u.menu === 'row') {
    const c = u.list.items.find((x) => x.id === u.of)
    inside = c ? html`${item(c.unread > 0 ? 'read' : 'unseen', c.unread > 0 ? '标为已读' : '标为未读', { id: c.id, icon: ICONS.mail })}${line}${item('delete', c.count > 1 ? `整组 ${c.count} 封移到已删除` : '移到已删除', { id: c.id, cls: 'is-danger', icon: ICONS.trash })}` : ''
  }
  if (u.menu === 'mail') {
    const m = u.talk?.items.find((x) => x.id === u.of)
    inside = html`${item('reply', '回复这封', { id: u.of, icon: ICONS.reply })}${item('reply-all', '回复全部', { id: u.of, icon: ICONS.replyAll })}${item('forward', '转发', { id: u.of, icon: ICONS.forward })}${m?.hasHtml ? item('original', '在网页里看原样', { id: u.of, icon: ICONS.external }) : ''}${line}${item('delete-one', '这封移到已删除', { id: u.of, cls: 'is-danger', icon: ICONS.trash })}`
  }
  return html`<div class="pop-menu" id="menu" role="menu" data-css="${u.at}" data-key="menu-${u.menu}-${u.of}">${inside}</div>`
}

