// 面板：接人的操作，向后台要东西，画出来。状态都从后台取，面板关掉再打开就重新取一遍，再回到上次看的地方。画面在 panel-view.js。
import { arrows, copy, draw, tips, toast } from './common.js'
import { joined, lang, langOf, setLang, t as say } from './lang.js'
import { ASK_MAX, createRequests } from './rpc.js'
import { readOwn, tellVersion } from './version.js'
import { eventReady, failed, failText, skillWhy } from './words.js'
import { altered, blank, byAi, changes, lastMail, panel, ROW, waiting } from './panel-view.js'
/** @import { Calls, CallName, Conversation, Draft, DraftInput, Fail, Id, Mail, Place } from '../protocol.ts' */
/** @typedef {{ account: string; to: string; cc: string; bcc: string; subject: string; text: string }} Typed 框里现在的字 */

const { orca } = /** @type {any} */ (window), { plugin } = orca
const frame = /** @type {HTMLElement} */ (document.getElementById('frame')), view = /** @type {HTMLElement} */ (document.getElementById('panel'))
const u = blank()
const body = () => document.getElementById('body')
const send = createRequests((name, input, o) => plugin.request(name, input, o), (what) => console.warn(`[邮件] ${what}`))

/** 请求没送到或没等到回答，也当作「没做成」返回，调用的地方只看一种。原因写进控制台。
 * @template {CallName} N @param {N} name @param {Calls[N][0]} [input] @param {{ bulk?: boolean; timeoutMs?: number }} [o] @returns {Promise<Calls[N][1] | { fail: Fail; lost?: boolean }>} */
async function call(name, input, o) {
  const at = Date.now()
  try {
    const r = await send(name, input, o)
    if (failed(r)) console.warn(`[邮件] ${name} 没做成：${r.fail.kind}${r.fail.code ? `/${r.fail.code}` : ''}，${Date.now() - at} 毫秒`)
    return r
  } catch (e) {
    const x = /** @type {{ code?: string; message?: string; cause?: { code?: string } }} */ (e)
    console.error(`[邮件] ${name} 没有送到后台或没等到回答，${Date.now() - at} 毫秒，${x?.code ?? '没有错误码'}${x?.cause?.code ? `，起因 ${x.cause.code}` : ''}`, e)
    return { fail: { kind: 'local', side: null, code: x?.code ?? 'REQUEST' }, lost: true }
  }
}

// ---------- 说哪种话 ----------
let toldLocale = ''
/** 人选定了就用那一种；没选，跟着 Orca 的界面语言走，并把它告诉后台：后台自己问不到。Orca 只在面板载入时给一次，开着时换了语言，要等面板重新载入。 */
function speak() {
  const own = typeof orca.locale === 'string' && orca.locale !== '', locale = own ? orca.locale : navigator.language, choice = u.state?.settings.language ?? 'auto'
  setLang(choice === 'auto' ? langOf(locale) : choice)
  document.documentElement.lang = lang() === 'zh' ? 'zh-CN' : 'en'; document.title = say('name'); frame.setAttribute('aria-label', say('name'))
  if (!u.state || toldLocale === locale) return
  toldLocale = locale; if (!own) console.warn(`[邮件] Orca 没给界面语言，改用浏览器的 ${locale}`)
  void call('ui.locale', { locale, from: own ? 'orca' : 'browser' }).then((r) => { if (failed(r)) toldLocale = '' })
}

let toldErrors = 0
/** 面板自己出的错：写进控制台，也记进后台日志。 @param {string} what @param {unknown} e */
function report(what, e) {
  const x = /** @type {any} */ (e), code = x?.code ?? x?.cause?.code ?? x?.name; console.error(`[邮件] ${what}，${code ?? ''}`, e)
  if (++toldErrors <= 20) void call('ui.error', { where: 'panel', what: `${what}：${x?.stack ?? x}`.slice(0, 1500), ...(code && { code: String(code) }) })
}

// ---------- 画 ----------
/** 现在这张确认卡是什么时候换上来的。 */
let asked = '', askedAt = 0
function render() {
  speak(); draw(view, panel(u))
  const ask = u.state?.pending[0]?.id ?? ''; if (ask !== asked) { asked = ask; askedAt = Date.now() }
  // 宽度和位置用脚本设，不写在网页代码里：禁止行内样式的环境也能用
  for (const el of /** @type {NodeListOf<HTMLElement>} */ (view.querySelectorAll('[data-css]'))) if (el.style.cssText !== el.dataset.css) el.style.cssText = el.dataset.css ?? ''
  const t = u.talk // 对话底部的卡片露出来了，就算看过这一版
  if (ready && t && u.view === 'talk' && !t.loading) for (const d of waiting(u)) if (byAi(d)) look(d)
  keepPlace()
}
/** 看得见的是哪几行。返回要不要重画。 */
function measure() {
  const b = body(), rows = document.getElementById('rows'); if (!b || !rows) return false
  const top = b.scrollTop - rows.offsetTop + b.offsetTop, from = Math.max(0, Math.floor(top / ROW / 4) * 4 - 8), to = from + Math.ceil((b.clientHeight || 600) / ROW) + 24
  if (from === u.win[0] && to === u.win[1]) return false
  u.win = [from, to]; return true
}
/** @param {number} top */
function scrollTo(top) { const b = body(); if (!b) return; b.scrollTop = top; if (measure()) { render(); b.scrollTop = top } }
const bottom = () => { const b = body(); if (b) b.scrollTop = b.scrollHeight }

// ---------- 记住看到哪 ----------
// 收起侧边栏、切到别的面板时，Orca 会把这个面板整个扔掉，所以看到哪、看过草稿的哪一版都放在后台。
/** 上次的位置取回来以前，不能存，也不能把草稿当成看过。 */
let ready = false
/** 人已经自己点过东西，就不再跳回上次的地方。 */
let acted = false
let placed = '', placing = 0
/** 人看到了这份草稿现在的样子。已经有看过的版本就不换，除非 again。 @param {Draft} d @param {boolean} [again] */
function look(d, again = false) {
  if (u.seen[d.id] && !again) return
  u.seen[d.id] = d; if (byAi(d)) void call('draft.seen', { id: d.id, rev: d.rev })
}
/** @returns {Place} */
const here = () => ({ view: u.view, box: u.box, account: u.account, conversation: u.talk?.id ?? null, draft: u.c?.draft.id ?? null, fresh: u.c !== null && u.c.fresh && !u.c.touched && !u.c.dirty, from: u.c?.from ?? 'list', q: u.q, unread: u.f.unread, hasFile: u.f.hasFile, aiDraft: u.f.aiDraft, days: u.f.days, sender: u.f.from, top: Math.round(u.view === 'list' ? body()?.scrollTop ?? 0 : listTop) })
/** 位置变了就过一会儿存；now 是马上存。 @param {boolean} [now] */
function keepPlace(now = false) {
  if (!ready || !u.state) return
  const p = here(), text = JSON.stringify(p); if (text === placed) return
  clearTimeout(placing); const put = () => { placed = text; void call('panel.place', p) }
  if (now) put(); else placing = window.setTimeout(put, 400)
}
/** 第一次取到情况以后：先认回看过的草稿和上次的筛选。草稿列表要先到，这样后台说「没变过」的，指的一定不比手上的旧。 */
async function recall() {
  await loadDrafts(); const r = await call('panel.load')
  if (failed(r)) return null
  for (const x of r.seen) { const now = u.drafts.find((d) => d.id === x.id); if (now) u.seen[x.id] = x.was ?? now }
  const p = r.place; if (!p || acted) return null
  u.box = p.box; u.account = u.state?.accounts.some((a) => a.id === p.account) ? p.account : ''; u.q = p.q
  u.f = { unread: p.unread, hasFile: p.hasFile, aiDraft: p.aiDraft, days: p.days, from: p.sender }
  return p
}
/** 列表到了以后，回到上次的那一页、那个位置。 @param {Place} p */
async function goBack(p) {
  for (let n = 0; n < 20 && u.list.next && !u.list.fail && u.list.items.length * ROW < p.top + 800 && !acted; n++) await more()
  if (acted) return
  scrollTo(p.top); listTop = p.top
  if (p.view === 'trash') { u.view = 'trash'; await loadTrash(false); return }
  if (p.conversation && (p.view === 'talk' || (p.view === 'write' && p.from === 'talk'))) { await openTalk(p.conversation, true); if (acted) return }
  const d = p.view === 'write' ? u.drafts.find((x) => x.id === p.draft) : null
  if (d && d.send?.phase !== 'sending') openDraft(d, { fresh: p.fresh })
}

// ---------- 从后台取 ----------
let running = false, again = false, last = 0, timer = 0
/** 后台说有变化就来一次；太密的并成一次，一秒最多一回。 */
function refresh() {
  if (running) { again = true; return }
  clearTimeout(timer); const wait = last + 1000 - Date.now()
  if (wait > 0) { timer = window.setTimeout(refresh, wait); return }
  running = true; last = Date.now()
  void loadAll().finally(() => { running = false; if (again) { again = false; refresh() } })
}
async function loadAll() {
  const s = await call('state')
  if (failed(s)) { u.dead = s.fail.code ?? s.fail.kind; if (!u.state) render(); clearTimeout(timer); timer = window.setTimeout(refresh, 3000); return }
  const first = !u.state
  u.dead = ''; if (!u.state || s.rev >= u.state.rev || s.version !== u.state.version) u.state = s // 换了一版的后台，rev 从头数
  void tellVersion('panel', s.version, call)
  if (u.account && !s.accounts.some((a) => a.id === u.account)) { u.account = ''; void loadList(false) }
  if (s.accounts.length === 0) { u.view = 'list'; u.c = null; u.talk = null; u.menu = ''; render(); return }
  if (s.settings.mode === 'event') u.guide = false
  /** @type {Place | null} */
  let back = null
  if (!ready) { back = await recall(); ready = true; if (back?.q) { render(); const box = /** @type {HTMLInputElement | null} */ (document.getElementById('search')); if (box) box.value = back.q } }
  if (first) render()
  await Promise.all([loadDrafts(), u.list.items.length === 0 && u.list.loading ? loadList(false) : loadList(true), u.view === 'talk' ? loadTalk() : null, u.view === 'trash' ? loadTrash(true) : null, loadTransfers()])
  if (back) await goBack(back)
  render()
}
let listSeq = 0, listTop = 0
/** 刚删掉的几组，后台做完以前先不显示。 @type {Set<Id>} */
const hidden = new Set()
/** @param {string} [after] @returns {Calls['conversations'][0]} */
function query(after) {
  const f = u.f, inbox = u.box !== 'sent', q = u.q.trim()
  const since = f.days === 1 ? new Date().setHours(0, 0, 0, 0) : f.days > 0 ? Date.now() - f.days * 86400000 : 0
  return { box: inbox ? 'inbox' : 'sent', ...(u.account && { account: u.account }), ...(q && { q }), ...(inbox && f.unread && { unread: true }), ...(f.hasFile && { hasFile: true }), ...(inbox && f.aiDraft && { aiDraft: true }), ...(inbox && f.from && { from: f.from }), ...(since && { since }), ...(after && { after }) }
}
/** 在服务器上找到的，本机一页里可能还没有。 @type {Conversation[]} */
let far = []
/** quiet：后台有变化时悄悄换上第一页，已经翻出来的后几页留着。 @param {boolean} quiet */
async function loadList(quiet) {
  if (u.box === 'drafts') { u.list.loading = false; return }
  const seq = ++listSeq
  if (!quiet) { far = []; u.list = { ...blank().list }; u.win = [0, 20]; listTop = 0; const b = body(); if (b && u.view === 'list') b.scrollTop = 0; render() }
  const r = await call('conversations', query()); if (seq !== listSeq) return
  const l = u.list; l.loading = false
  if (failed(r)) { l.fail = r.fail; if (!quiet) render(); return }
  const end = r.items.at(-1), have = new Set(r.items.map((c) => c.id)), older = r.next !== null && end ? l.items.filter((c) => !have.has(c.id) && c.at <= end.at) : []
  l.fail = null; l.items = place([...r.items, ...older]); if (older.length === 0) l.next = r.next
  if (!quiet) render()
}
/** 合上服务器上找到的，拿掉刚删的，按时间排。 @param {Conversation[]} items */
function place(items) {
  const have = new Set(items.map((c) => c.id)), all = [...items, ...far.filter((c) => !have.has(c.id))].filter((c) => !hidden.has(c.id))
  return far.length > 0 ? all.sort((a, b) => b.at - a.at) : all
}
async function more() {
  const l = u.list; if (l.more || l.loading || !l.next || u.box === 'drafts') return
  const seq = listSeq; l.more = true; l.fail = null; render()
  const r = await call('conversations', query(l.next)); l.more = false
  if (seq !== listSeq) { if (l === u.list) render(); return }
  if (failed(r)) l.fail = r.fail; else { const have = new Set(l.items.map((c) => c.id)); l.items = place([...l.items, ...r.items.filter((c) => !have.has(c.id))]); l.next = r.next }
  render()
}
async function searchFar() {
  const l = u.list, q = u.q.trim(), some = (u.state?.accounts ?? []).filter((a) => !u.account || a.id === u.account); if (!q || l.far === 'busy') return
  l.far = 'busy'; render()
  const all = await Promise.all(some.map(async (a) => ({ a, r: await call('search.server', { account: a.id, q }) }))); if (u.list !== l) return
  const bad = all.filter((x) => failed(x.r)); far = all.flatMap((x) => (failed(x.r) ? [] : x.r.items))
  l.far = 'done'; l.farFail = bad.length > 0 ? () => say('far.fail', { names: bad.map((x) => x.a.name).join(say('far.glue')), why: failText(/** @type {{ fail: Fail }} */ (bad[0]?.r).fail) }) : ''; l.items = place(l.items); render()
}
let polling = 0
async function loadTransfers() {
  const r = await call('transfers'); if (failed(r)) return
  u.transfers = r.items; clearTimeout(polling)
  if (u.transfers.some((t) => t.status === 'running')) polling = window.setTimeout(() => void loadTransfers().then(render), 700)
}

// ---------- 草稿和发出去的 ----------
/** 自己存过一次就加一；早于它问到的草稿列表是旧的，不能用。 */
let edits = 0
/** @type {Set<Id> | null} */
let told = null
/** 这次打开面板以后发的、还没说过结果的。发得太快时见不到「发送中」，所以自己记着。 @type {Set<Id>} */
const going = new Set()
/** @param {boolean} [blocked] 是不是发送被拦下以后来取的 @returns {Promise<void>} */
async function loadDrafts(blocked = false) {
  const at = edits, r = await call('drafts'); if (failed(r)) return
  if (at !== edits || u.c?.saving) return loadDrafts(blocked)
  const old = u.drafts; u.drafts = r.items; u.left = r.left; u.sent = r.sent; u.picking = r.picking
  const known = told; told = new Set(r.sent.map((x) => x.draft))
  if (known) {
    for (const x of r.sent) if (!known.has(x.draft)) toast(say('say.sentTo', { s: joined(x.to) }))
    for (const d of r.items) if (d.send && d.send.phase !== 'sending' && (going.delete(d.id) || old.find((o) => o.id === d.id)?.send?.phase === 'sending')) toast(d.send.phase === 'failed' ? say('say.failed', { why: d.send.fail ? failText(d.send.fail) : say('why.unknown') }) : d.send.phase === 'partly' ? say('say.partly') : say('say.unsure'))
  }
  if (r.left === 0) for (const id of Object.keys(u.seen)) if (!r.items.some((d) => d.id === id)) delete u.seen[id]
  follow(blocked)
}
/** 正在写的这份，后台那边变了没有。 @param {boolean} blocked */
function follow(blocked) {
  const c = u.c; if (!c || c.leaving) return
  const d = u.drafts.find((x) => x.id === c.draft.id)
  if (!d) { if (!c.sending && u.left === 0) c.gone = true; return }
  c.gone = false
  if (d.rev === c.draft.rev) { c.draft = d; return }
  const what = changes(c.draft, d).filter((x) => x.text)
  if (what.every((x) => x.key === 'files' && !x.less)) {
    // 自己刚加的附件。后台已经记成人动过，AI 换不掉了
    c.draft = d; if (c.gate) c.gate.next = d; u.seen[d.id] = d; c.touched = true
    return
  }
  if (c.gate) { c.gate = { ...c.gate, next: d, ok: false, blocked: c.gate.blocked || blocked } } else c.gate = { old: c.draft, next: d, blocked, held: c.dirty, ok: false, before: false }
  console.info(`[邮件] 草稿 ${d.id} 在看过以后变了：${what.map((x) => x.key).join('、')}${blocked ? '，这次没有发' : ''}`)
  if (!c.gate.held) fill(d)
}
/** 把这一版填进框里。 @param {Draft} d */
function fill(d) {
  const c = u.c; if (!c) return
  c.draft = c.base = d; c.gen++; c.dirty = false; c.cc ||= d.cc.length + d.bcc.length > 0; c.typed = typedOf(d)
}
/** @param {Draft} d @returns {Typed} */
const typedOf = (d) => ({ account: d.account, to: d.to.join(say('w.joinTo')), cc: d.cc.join(say('w.joinTo')), bcc: d.bcc.join(say('w.joinTo')), subject: d.subject, text: d.text })
/** 「名字 <地址>」里有空格，只按逗号分号分；没有尖括号的，空格也算分开。 @param {string} s */
const split = (s) => s.split(s.includes('<') ? /[,，;；、\n]+/ : /[,，;；、\s]+/).map((x) => x.trim()).filter(Boolean)

/** @param {Draft} d @param {{ fresh?: boolean }} [o] */
function openDraft(d, o = {}) {
  if (d.send?.phase === 'sending') { toast(say('say.wait')); return }
  keepTop()
  const old = altered(u, d), from = u.view === 'talk' ? 'talk' : 'list'
  u.c = { draft: d, base: d, gen: 0, typed: typedOf(d), dirty: false, touched: false, fresh: o.fresh === true, saved: 0, saving: null, sending: false, leaving: false, gate: old ? { old, next: d, blocked: false, held: false, ok: false, before: false } : null, gone: false, cc: d.cc.length + d.bcc.length > 0, ask: false, error: '', up: null, from }
  look(d); u.view = 'write'; u.menu = ''; u.modes = false; u.asking = ''; render()
  if (old) return
  const at = /** @type {HTMLTextAreaElement | null} */ (document.getElementById(d.to.length > 0 ? 'text' : 'to')); at?.focus(); at?.setSelectionRange(0, 0)
}
/** @param {'new' | 'reply' | 'reply-all' | 'forward'} kind @param {Id} [mail] */
async function start(kind, mail) {
  const mine = kind === 'reply' ? u.drafts.find((d) => !d.send && !byAi(d) && d.replyTo === mail) : null
  if (mine) { openDraft(mine); return } // 上次没写完的接着写
  if (u.busy.start) return
  u.busy.start = '1'; const r = await call('draft.start', { kind, ...(mail ? { mail } : u.account && { account: u.account }) }); delete u.busy.start
  if (failed(r)) { toast(failText(r.fail)); return }
  edits++; u.drafts = [r, ...u.drafts.filter((d) => d.id !== r.id)]; openDraft(r, { fresh: true })
}
/** 存草稿。一条请求装不下的长正文，先分段传。 @param {DraftInput} input */
async function store(input) {
  if (new TextEncoder().encode(JSON.stringify(input)).length <= ASK_MAX) return call('draft.save', input)
  const upload = randomId(), text = input.text
  for (let at = 0, seq = 0; at < text.length; seq++) {
    let end = Math.min(text.length, at + 10_000); if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1] ?? '')) end-- // 不从一个表情中间切开
    const r = await call('draft.text', { upload, seq, text: text.slice(at, end) }); if (failed(r)) return r
    at = end
  }
  return call('draft.save', { ...input, text: '', textFrom: upload })
}
const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) => x.toString(16).padStart(2, '0')).join('')
let saver = 0
function later() { clearTimeout(saver); saver = window.setTimeout(() => void save().then(render), 800) }
/** 存这一份；正在存就等它存完再看。without 是要去掉的附件。返回存好了没有。 @param {Id} [without] @returns {Promise<boolean>} */
async function save(without) {
  const c = u.c; clearTimeout(saver); if (!c) return false
  if (c.saving) { await c.saving; return save(without) }
  if ((!c.dirty && !without) || c.gone || c.gate?.held) return !c.gone && !c.gate?.held
  c.saving = (async () => {
    const t = c.typed; c.dirty = false
    // 附件不写就是全留着，这样人刚选的文件不会被这次存冲掉
    const input = { id: c.draft.id, account: t.account, replyTo: c.draft.replyTo, to: split(t.to), cc: split(t.cc), bcc: split(t.bcc), subject: t.subject, text: t.text, ...(without && { files: c.draft.files.filter((f) => f.id !== without).map((f) => f.id) }) }
    const r = await store(input); edits++
    if (failed(r)) { c.dirty = true; if (r.fail.kind === 'not-found') c.gone = true; else c.error = () => say('say.unsaved', { why: failText(r.fail) }); return false }
    if (c.gate) c.gate.next = r
    c.draft = r; c.saved = Date.now(); c.error = ''; c.touched = true; u.seen[r.id] = r; u.drafts = u.drafts.map((d) => (d.id === r.id ? r : d)); return true
  })()
  try { return await c.saving } finally { c.saving = null }
}
/** 写信页的「发送」。按下的一瞬间就锁住，连点只算一次。 */
async function sendNow() {
  const c = u.c; if (!c || c.sending || c.up || c.gone || u.picking === c.draft.id || (c.gate && !c.gate.ok)) return
  c.sending = true; c.error = ''; render()
  const files = c.draft.files.map((f) => f.id).join(), shown = c.draft.rev, wrote = c.dirty || c.saving !== null
  try {
    if (!await save()) return
    if (c.gate && !c.gate.ok) return
    if (!wrote && c.draft.rev !== shown) { c.error = () => say('say.changed'); return } // 按下的时候看到的不是这一版
    if (c.draft.files.map((f) => f.id).join() !== files) { c.error = () => say('say.filesChanged'); return }
    // 带上人看到的这一版的标记。对不上时后台不发，绝不自己拿新的再发
    const r = await call('send', { draft: c.draft.id, rev: c.draft.rev })
    if (!failed(r)) { going.add(c.draft.id); leave(); toast(r.phase === 'sent' ? say('say.sent') : say('say.sending')); refresh(); return }
    if (r.fail.code === 'CHANGED' || r.lost) {
      await loadDrafts(r.fail.code === 'CHANGED')
      if (r.lost && u.drafts.find((d) => d.id === c.draft.id)?.send) { leave(); return } // 其实送到了
      if (!c.gate || c.gate.ok) c.error = () => (r.lost ? say('say.lost') : failText(r.fail))
      return
    }
    c.error = () => failText(r.fail)
  } finally { c.sending = false; render() }
}
/** 离开写信页。 */
function leave() { const c = u.c; clearTimeout(saver); if (!c) return; c.leaving = true; u.c = null; u.view = c.from === 'talk' && u.talk ? 'talk' : 'list'; render(); if (u.view === 'talk') bottom(); else { scrollTo(listTop); void loadList(true).then(render) } }
/** @param {boolean} tell */
async function closeDraft(tell) {
  const c = u.c; if (!c || c.sending) return
  if (c.fresh && !c.touched && !c.dirty && !c.up) { leave(); edits++; u.drafts = u.drafts.filter((d) => d.id !== c.draft.id); await call('draft.drop', { id: c.draft.id }); refresh(); return } // 点开没写就走，不留空草稿
  const wrote = c.touched || c.dirty
  if (c.dirty && !await save()) { if (u.c === c) render(); return }
  if (u.c !== c) return
  leave(); if (tell || wrote) toast(say('say.saved'))
}
/** 发件箱里的「再发一次」和「只发给没收到的」。rev 是按钮所在那张卡片画出来时的那一版。 @param {Id} id @param {string} rev */
async function resend(id, rev) {
  const d = u.drafts.find((x) => x.id === id); if (!d?.send || u.busy[id] || d.send.phase === 'sending') return
  u.busy[id] = '1'; u.asking = ''; render()
  const r = await call('send', { draft: id, rev, ...(d.send.phase === 'unsure' && { again: true }) }); if (!failed(r)) going.add(id); await loadDrafts(); delete u.busy[id]; render()
  if (!failed(r)) return
  toast(failText(r.fail)); const now = u.drafts.find((x) => x.id === id); if (r.fail.code === 'CHANGED' && now) { u.seen[id] = d; openDraft(now) }
}
/** @param {Id} id */
async function dropDraft(id) {
  if (u.busy[id]) return
  u.busy[id] = '1'; const r = await call('draft.drop', { id }); edits++; delete u.busy[id]; u.asking = ''
  if (failed(r)) toast(failText(r.fail)); await loadDrafts(); render()
}

// ---------- 附件拖进来 ----------
const BLOCK = 47 * 1024, DROP_MAX = 20 * 1024 * 1024
/** @param {DataTransfer} t */
async function dropped(t) {
  const c = u.c; if (!c || c.sending || c.gone) return
  if (c.up) { toast(say('say.oneDrop')); return }
  const files = Array.from(t.items).flatMap((i) => { if (i.kind !== 'file') return []; const f = i.getAsFile(); return i.webkitGetAsEntry()?.isDirectory || !f ? [null] : [f] })
  if (files.length === 0) return
  if (files.includes(null)) { toast(say('say.noFolder')); return }
  const all = /** @type {File[]} */ (files), size = all.reduce((n, f) => n + f.size, 0)
  if (size > DROP_MAX) { toast(say('say.dropBig')); return }
  for (const f of all) {
    c.up = { name: f.name, got: 0, size: f.size }; render()
    const upload = randomId()
    try {
      for (let at = 0, seq = 0; at < f.size || seq === 0; at += BLOCK, seq++) {
        const bytes = new Uint8Array(await f.slice(at, at + BLOCK).arrayBuffer()); let s = ''; for (const b of bytes) s += String.fromCharCode(b)
        const r = await call('draft.file', { id: c.draft.id, upload, name: f.name, seq, data: btoa(s), last: at + BLOCK >= f.size }, { bulk: true })
        if (failed(r)) throw r
        c.up.got = r.got; if (u.c === c) render()
      }
    } catch (e) {
      const x = /** @type {any} */ (e); console.error(`[邮件] 附件没加上，${f.size} 字节，${x?.fail?.kind ?? x?.name ?? ''} ${x?.fail?.code ?? x?.cause?.code ?? ''}`, e)
      c.up = null; c.error = () => say('say.notAdded', { name: f.name, why: x?.fail ? failText(x.fail.code === 'DROP' ? { ...x.fail, kind: 'too-big' } : x.fail) : say('say.unreadable') }); break
    }
    c.up = null; edits++; await loadDrafts()
  }
  render()
}

// ---------- 对话 ----------
const seenTried = /** @type {Set<Id>} */ (new Set())
function keepTop() { if (u.view === 'list') listTop = body()?.scrollTop ?? 0 }
/** @param {Id} id @param {boolean} [back] 是重开面板后回到上次的地方，列表里可能还没有它 */
async function openTalk(id, back = false) {
  const c = u.list.items.find((x) => x.id === id), t = u.talk; if (!c && t?.id !== id && !back) return
  keepTop(); u.view = 'talk'; u.menu = ''; u.modes = false; u.asking = ''
  if (c || back) u.talk = { id, who: c?.who ?? { name: '', addr: '' }, account: c?.account ?? '', kind: c?.kind ?? 'person', count: c?.count ?? 0, items: [], next: null, loading: true, earlier: false, fail: null }
  render(); await loadTalk(); render(); bottom()
}
async function loadTalk() {
  const t = u.talk; if (!t) return
  const r = await call('conversation', { id: t.id }); if (u.talk !== t) return
  const first = t.loading; t.loading = false
  if (failed(r)) { t.fail = r.fail; if ((!first || !t.who.addr) && r.fail.kind === 'not-found') closeTalk(); return }
  const b = body(), low = !b || u.view !== 'talk' || b.scrollHeight - b.scrollTop - b.clientHeight < 60, had = t.items.at(-1)?.id
  const start = r.items[0], have = new Set(r.items.map((m) => m.id)), older = start && r.next ? t.items.filter((m) => !have.has(m.id) && m.at <= start.at) : []
  if (r.items.length === 0) { closeTalk(); return }
  if (!t.who.addr) { const m = r.items.findLast((x) => !x.out), one = m?.from ?? r.items[0]?.to[0]; if (one) t.who = one; t.account = r.items[0]?.account ?? '' }
  // 取过全文的留着全文
  t.items = [...older, ...r.items.map((m) => { const old = t.items.find((x) => x.id === m.id); return old && m.more && !old.more ? { ...m, text: old.text, more: false } : m })]
  t.fail = null; if (older.length === 0) t.next = r.next
  t.count = r.count // 后台数的整组封数：没列出来的也算，不自己推
  if (!first && low && t.items.at(-1)?.id !== had && u.view === 'talk') { render(); bottom() }
  void markSeen()
}
async function markSeen() {
  const t = u.talk; if (!t || document.hidden || u.view === 'list') return
  const ids = t.items.filter((m) => !m.out && m.unread && !seenTried.has(m.id)).map((m) => m.id); if (ids.length === 0) return
  ids.forEach((id) => seenTried.add(id)); await call('mail.seen', { ids, seen: true })
}
function closeTalk() { u.talk = null; u.c = null; u.view = 'list'; u.menu = ''; u.asking = ''; seenTried.clear(); render(); scrollTo(listTop); void loadList(true).then(render) }
async function earlier() {
  const t = u.talk; if (!t?.next || t.earlier) return
  t.earlier = true; render(); const r = await call('conversation', { id: t.id, before: t.next }); t.earlier = false; if (u.talk !== t) return
  if (failed(r)) { toast(failText(r.fail)); render(); return }
  const b = body(), left = b ? b.scrollHeight - b.scrollTop : 0, have = new Set(t.items.map((m) => m.id))
  t.items = [...r.items.filter((m) => !have.has(m.id)), ...t.items]; t.next = r.next; render(); if (b) b.scrollTop = b.scrollHeight - left
}
/** 取全文，或者再取一次没取到的正文。 @param {Id} id */
async function full(id) {
  if (u.busy[id]) return true
  u.busy[id] = '1'; render(); const r = await call('mail.full', { id }); delete u.busy[id]
  if (failed(r)) { toast(failText(r.fail)); render(); return false }
  if (u.talk) u.talk.items = u.talk.items.map((m) => (m.id === id ? r : m))
  if (r.fail) toast(failText(r.fail)); render(); return !r.fail
}
/** 一组里每一封的编号。enough 够了就停。 @param {Id} id @param {(m: Mail) => boolean} want @param {(got: Id[]) => boolean} [enough] @returns {Promise<Id[] | { fail: Fail }>} */
async function idsOf(id, want, enough = () => false) {
  /** @type {Id[]} */
  const ids = []; let before = /** @type {string | null} */ (null)
  do {
    const r = await call('conversation', { id, ...(before && { before }) }); if (failed(r)) return r
    ids.push(...r.items.filter(want).map((m) => m.id)); before = r.next
  } while (before && !enough(ids))
  return ids
}
/** @param {Id} id @param {boolean} seen */
async function markConversation(id, seen) {
  const c = u.list.items.find((x) => x.id === id), t = u.talk?.id === id ? u.talk : null, n = c?.unread ?? 0
  const ids = await idsOf(id, (m) => !m.out && m.unread === seen, (got) => (seen ? got.length >= n : got.length > 0)); if (failed(ids)) { toast(failText(ids.fail)); return }
  const some = seen ? ids : ids.slice(-1); if (t) closeTalk()
  if (some.length === 0) { toast(seen ? say('say.noUnread') : say('say.noMark')); return }
  const r = await call('mail.seen', { ids: some, seen }); toast(failed(r) ? failText(r.fail) : seen ? say('say.seen') : say('say.unseen')); refresh()
}

// ---------- 删信和移回 ----------
/** 删一整组，或者只删一封。 @param {Id} conversation @param {Id} [one] */
async function remove(conversation, one) {
  if (u.busy[conversation]) return
  u.busy[conversation] = '1'; const t = u.talk, whole = !one || (t?.items.length === 1 && !t.next)
  const count = t?.id === conversation ? t.count : u.list.items.find((x) => x.id === conversation)?.count // 人看到的封数，对不上说明刚来了新的，后台不删
  if (whole) { hidden.add(conversation); u.list.items = place(u.list.items); if (u.view === 'talk') closeTalk(); else render() } else if (t) { t.items = t.items.filter((m) => m.id !== one); t.count--; render() }
  const r = await call('mail.trash', whole ? { conversation, ...(count && { count }) } : { ids: [one ?? ''] }, { timeoutMs: 120_000 })
  delete u.busy[conversation]; hidden.delete(conversation)
  if (failed(r)) toast(failText(r.fail))
  else toast(r.rest ? say('say.movedSome', { n: r.done, why: failText(r.rest) }) : whole && count && r.done < count ? say('say.movedLeft', { n: r.done, left: count - r.done }) : r.done > 1 ? say('say.movedMany', { n: r.done }) : say('say.moved'), r.ids.length > 0 ? { label: say('say.undo'), run: () => void restore(r.ids) } : undefined)
  if (failed(r) && !whole && u.view === 'talk') await loadTalk()
  await loadList(true); render()
}
/** @param {Id[]} ids */
async function restore(ids) {
  if (ids.length === 0) return
  for (const id of ids) u.busy[id] = '1'
  render(); let fail = /** @type {Fail | null} */ (null)
  for (let i = 0; i < ids.length && !fail; i += 500) { // 一批最多 500 封
    const some = ids.slice(i, i + 500), r = await call('mail.restore', { ids: some }, { timeoutMs: 120_000 })
    if (failed(r)) fail = r.fail; else u.trash.items = u.trash.items.filter((t) => !some.includes(t.id))
  }
  for (const id of ids) delete u.busy[id]
  toast(fail ? failText(fail) : say('say.back')); render(); refresh()
}
let trashSeq = 0
/** @param {boolean} quiet */
async function loadTrash(quiet) {
  const seq = ++trashSeq; if (!quiet) { u.trash = { ...blank().trash }; render() }
  const r = await call('trash', u.account ? { account: u.account } : {}), t = u.trash; if (seq !== trashSeq) return
  t.loading = false; if (failed(r)) { t.fail = r.fail; render(); return }
  const end = r.items.at(-1), have = new Set(r.items.map((x) => x.id)), older = r.next && end ? t.items.filter((x) => !have.has(x.id) && x.trashedAt <= end.trashedAt) : []
  t.fail = null; t.items = [...r.items, ...older]; if (older.length === 0) t.next = r.next; render()
}
async function moreTrash() {
  const t = u.trash; if (!t.next || t.loading) return
  t.loading = true; render(); const r = await call('trash', { ...(u.account && { account: u.account }), after: t.next }); t.loading = false; if (u.trash !== t) return
  if (failed(r)) t.fail = r.fail; else { const have = new Set(t.items.map((x) => x.id)); t.fail = null; t.items.push(...r.items.filter((x) => !have.has(x.id))); t.next = r.next } render()
}

// ---------- 设置和网页 ----------
/** @param {Partial<import('../protocol.ts').Settings>} next */
async function saveSettings(next) {
  if (u.busy.mode) return
  u.busy.mode = '1'; render(); const r = await call('settings.save', next); delete u.busy.mode
  if (failed(r)) toast(failText(r.fail)); else if (!u.state || r.rev >= u.state.rev) u.state = r
  render()
}
/** @param {Calls['web.open'][0]} to */
async function web(to) {
  const r = await call('web.open', to); if (failed(r)) { toast(failText(r.fail)); return }
  const url = r.url; if (r.opened || !url) toast(say('say.opened'))
  else toast(say('say.notOpened'), { label: say('say.copyUrl'), ms: 30_000, run: () => copy(url, say('say.copiedUrl')) })
}

// ---------- 菜单 ----------
/** @param {HTMLElement} b */
function openMenu(b) {
  const name = b.dataset.v ?? '', id = b.dataset.id ?? ''
  if (u.menu === name && u.of === id) { closeMenu(); return }
  u.menu = name; u.of = id; u.modes = false; u.at = 'left:0;top:0;visibility:hidden'; render()
  putMenu(b); /** @type {HTMLElement | null | undefined} */ (document.getElementById('menu')?.querySelector('input,button'))?.focus({ preventScroll: true })
}
/** 把菜单摆在点它的那个按钮旁边，不出面板。 @param {HTMLElement} b */
function putMenu(b) {
  const m = document.getElementById('menu'); if (!m) return
  const f = frame.getBoundingClientRect(), r = b.getBoundingClientRect(), s = m.getBoundingClientRect(), right = r.left - f.left > f.width / 2
  const x = Math.max(8, Math.min(f.width - s.width - 8, right ? r.right - f.left - s.width : r.left - f.left)), low = r.bottom - f.top + 4, y = low + s.height > f.height - 8 ? Math.max(8, r.top - f.top - s.height - 4) : low
  u.at = `left:${Math.round(x)}px;top:${Math.round(y)}px`; render()
}
/** 现在的菜单是点哪个按钮开的。 */
const opener = () => /** @type {HTMLElement | undefined} */ (Array.from(view.querySelectorAll('[data-act="menu"]')).find((b) => b instanceof HTMLElement && b.dataset.v === u.menu && (b.dataset.id ?? '') === u.of))
function closeMenu() {
  if (!u.menu) return
  const inside = document.getElementById('menu')?.contains(document.activeElement), back = opener()
  u.menu = ''; render(); if (inside) back?.focus()
}
function relist() { u.menu = ''; void loadList(false) }
function clearSearch() { u.q = ''; const s = /** @type {HTMLInputElement | null} */ (document.getElementById('search')); if (s) s.value = '' }

/** 每个按钮做什么。 @type {Record<string, (b: HTMLElement, id: string, v: string) => unknown>} */
const acts = {
  back: () => (u.view === 'write' ? closeDraft(false) : u.view === 'talk' ? closeTalk() : (u.view = 'list', render(), scrollTo(listTop), loadList(true).then(render))),
  menu: (b) => openMenu(b),
  check: async (_, id) => { const r = await call('check', id || u.account ? { account: id || u.account } : {}); if (failed(r)) toast(failText(r.fail)); refresh() },
  new: () => start('new'),
  reply: (_, id) => start('reply', id || lastMail(u.talk)?.id), 'reply-all': (_, id) => start('reply-all', id || lastMail(u.talk)?.id), forward: (_, id) => start('forward', id || u.talk?.items.at(-1)?.id),
  box: (_, id, v) => { if (u.box === v) return; u.box = /** @type {typeof u.box} */ (v); u.asking = ''; u.modes = false; relist(); if (v === 'drafts') { const b = body(); if (b) b.scrollTop = 0; render() } },
  account: (_, id, v) => { u.account = v; relist() },
  filter: (_, id, v) => { const k = /** @type {'unread' | 'hasFile' | 'aiDraft'} */ (v); u.f[k] = !u.f[k]; relist(); render() },
  days: (_, id, v) => { u.f.days = Number(v); relist() },
  from: (_, id, v) => { u.f.from = v; relist() },
  reset: () => { u.f = blank().f; clearSearch(); relist(); render() },
  'clear-q': () => { clearSearch(); relist(); render(); document.getElementById('search')?.focus() },
  reload: () => loadList(false), more: () => more(), far: () => searchFar(),
  talk: (_, id) => openTalk(id), earlier: () => earlier(),
  unfold: async (_, id) => { const m = u.talk?.items.find((x) => x.id === id); if (!m) return; if (m.more && !u.open[id] && !await full(id)) return; u.open[id] = !u.open[id]; render() },
  full: (_, id) => full(id),
  quote: (_, id) => { u.quotes[id] = !u.quotes[id]; render() },
  original: (_, id) => web({ page: 'mailbox', mail: id }),
  save: async (b, id) => { const key = `${id}|${b.dataset.part}`; if (u.busy[key]) return; u.busy[key] = '1'; const r = await call('file.save', { mail: id, part: b.dataset.part ?? '' }); delete u.busy[key]; if (failed(r)) { toast(failText(r.fail)); return } await loadTransfers(); render() },
  cancel: async (_, id) => { const r = await call('file.cancel', { id }); if (failed(r)) toast(failText(r.fail)); await loadTransfers(); render() },
  folder: async (_, id) => { const r = await call('file.open', { id }); if (failed(r)) toast(r.fail.kind === 'not-found' ? say('say.fileGone') : failText(r.fail)) },
  draft: (_, id) => { const d = u.drafts.find((x) => x.id === id); if (d) openDraft(d); else { toast(say('say.draftGone')); refresh() } },
  drop: (_, id) => { if (u.view === 'talk' && u.asking !== id) { u.asking = id; render(); return } return dropDraft(id) },
  ask: (_, id) => { u.asking = u.asking === id ? '' : id; render() },
  resend: (_, id, rev) => resend(id, rev),
  'skill-on': async () => {
    if (u.busy.skill) return
    u.busy.skill = '1'; render(); const r = await call('skill.set', { install: true }); delete u.busy.skill
    if (failed(r)) toast(failText(r.fail)); else { u.state = r; const bad = r.skill.places.find((p) => p.code); toast(bad ? say('skill.bad', { at: bad.at, why: skillWhy(bad.code ?? '') }) : say('skill.installed')) }
    render()
  },
  'skill-hint-off': async () => { const r = await call('skill.hint-off'); if (failed(r)) toast(failText(r.fail)); else { u.state = r; render() } },
  hush: (_, id) => { u.hush[id] = true; render() },
  cc: () => { if (u.c) { u.c.cc = true; render(); document.getElementById('cc')?.focus() } },
  before: () => { if (u.c?.gate) { u.c.gate.before = !u.c.gate.before; render() } },
  review: () => { const g = u.c?.gate; if (g) { g.held = false; fill(g.next); render() } },
  mine: async () => {
    const c = u.c; if (!c) return
    if (c.gone) { const t = c.typed, r = await store({ account: t.account, replyTo: c.draft.replyTo, to: split(t.to), cc: split(t.cc), bcc: split(t.bcc), subject: t.subject, text: t.text }); edits++; if (failed(r)) c.error = () => failText(r.fail); else { u.drafts = [r, ...u.drafts]; c.gone = false; c.gate = null; c.draft = r; c.touched = true; c.saved = Date.now(); u.seen[r.id] = r } } else { c.gate = null; c.dirty = true; await save() }
    render()
  },
  unfile: async (_, id) => { await save(id); render() },
  pick: async () => { const c = u.c; if (!c) return; const r = await call('draft.pick', { id: c.draft.id }); if (failed(r)) c.error = () => failText(r.fail); else u.picking = c.draft.id; render() },
  unpick: async () => { const c = u.c; if (!c) return; const r = await call('draft.pick', { id: c.draft.id, stop: true }); if (failed(r)) c.error = () => failText(r.fail); await loadDrafts(); render() },
  keep: () => closeDraft(true),
  trash: () => { if (u.c) { u.c.ask = !u.c.ask; render(); /** @type {HTMLElement | null} */ (view.querySelector('.inline-confirm button'))?.focus() } },
  'trash-yes': async () => { const c = u.c; if (!c || c.saving) { if (c) await c.saving } if (!c) return; const r = await call('draft.drop', { id: c.draft.id }); edits++; if (failed(r)) { c.error = () => failText(r.fail); c.ask = false; render(); return } u.drafts = u.drafts.filter((d) => d.id !== c.draft.id); leave(); toast(say('say.dropped')) },
  send: () => sendNow(),
  renew: () => { keepPlace(true); location.reload() },
  modes: () => { u.modes = !u.modes; u.guide = false; u.menu = ''; render(); if (u.modes) /** @type {HTMLElement | null} */ (view.querySelector('.mode-opt'))?.focus(); else document.getElementById('modes')?.focus() },
  mode: (_, id, v) => { const s = u.state; if (!s) return; if (v === 'silent') { u.guide = false; if (s.settings.mode === 'silent' && !s.eventCheck) render(); else return saveSettings({ mode: 'silent' }) } else if (s.settings.mode === 'event') return; else if (eventReady(s)) return saveSettings({ mode: 'event' }); else { u.guide = true; render() } },
  'guide-off': () => { u.guide = false; render() },
  every: (_, id, v) => saveSettings({ every: /** @type {import('../protocol.ts').Every} */ (Number(v)) }),
  pending: async (_, id, v) => {
    // 卡片刚换成别的内容时，手可能已经按下去了，先不算。「取消」随时能点：点错了什么也不会改
    if (u.busy.pending || (v === 'yes' && Date.now() - askedAt < 600)) return
    u.busy.pending = '1'; render(); const r = await call('pending.answer', { id, yes: v === 'yes' }, { timeoutMs: 60_000 }); delete u.busy.pending
    if (failed(r)) { toast(failText(r.fail)); refresh() } else { if (!u.state || r.rev >= u.state.rev) u.state = r; if (v === 'yes') toast(say('say.done')); refresh() }
    render()
  },
  'web-codes': () => web({ page: 'blocked', why: 'code' }),
  'web-accounts': () => web({ page: 'accounts' }), 'web-filter': () => web({ page: 'filter' }), 'web-blocked': () => web({ page: 'blocked' }),
  'open-trash': () => { keepTop(); u.view = 'trash'; u.menu = ''; u.modes = false; return loadTrash(false) },
  'more-trash': () => moreTrash(), restore: (_, id) => (u.busy[id] ? undefined : restore([id])),
  delete: (_, id) => { const c = id || u.talk?.id; if (c) return remove(c) },
  'delete-one': (_, id) => { if (u.talk) return remove(u.talk.id, id) },
  unseen: (_, id) => markConversation(id || (u.talk?.id ?? ''), false), read: (_, id) => markConversation(id, true),
  'copy-addr': () => { if (u.talk) copy(u.talk.who.addr, say('say.copied')) }
}

// ---------- 接操作 ----------
frame.addEventListener('click', (e) => {
  const at = e.target instanceof Element ? e.target : null, b = /** @type {HTMLElement | null | undefined} */ (at?.closest('[data-act]'))
  if (u.modes && !at?.closest('.mode-popover,#modes')) { u.modes = false; render() }
  if (!b) { if (!at?.closest('#menu')) closeMenu(); return }
  const act = b.dataset.act ?? '', id = b.dataset.id ?? '', v = b.dataset.v ?? ''
  if (act !== 'menu') closeMenu()
  acted = true; Promise.resolve(acts[act]?.(b, id, v)).catch((err) => { report(`「${act}」出错`, err); toast(say('oops')) })
})
let typing = 0
frame.addEventListener('input', (e) => {
  acted = true; const t = e.target; if (!(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement)) return
  if (t.id === 'search') { u.q = t.value; clearTimeout(typing); render(); typing = window.setTimeout(() => { if (u.box === 'drafts') render(); else void loadList(false) }, 300); return }
  const c = u.c; if (!c) return
  if (t.dataset.in === 'reviewed' && c.gate && t instanceof HTMLInputElement) { c.gate.ok = t.checked; if (t.checked) look(c.gate.next, true); render(); return }
  const k = { from: 'account', to: 'to', cc: 'cc', bcc: 'bcc', subject: 'subject', text: 'text' }[t.id]; if (!k) return
  c.typed[/** @type {keyof Typed} */ (k)] = t.value; const was = c.dirty; c.dirty = true; c.error = ''; if (!c.gate?.held) later(); if (!was || k === 'account') render()
})
frame.addEventListener('keydown', (e) => {
  const t = e.target
  if (e.key === 'Escape') { if (u.menu) closeMenu(); else if (u.modes) { u.modes = false; render(); document.getElementById('modes')?.focus() } return }
  if (e.key === 'Enter' && t instanceof HTMLInputElement && t.id === 'from-text') { u.f.from = t.value.trim(); relist(); render(); return }
  if (e.key === 'Enter' && t instanceof HTMLTextAreaElement && t.classList.contains('compose-input') && !e.isComposing) { e.preventDefault(); return }
  const g = t instanceof Element ? t.closest('#menu,[role="radiogroup"],[role="tablist"]') : null; if (g) arrows(e, g)
})
document.addEventListener('scroll', (e) => {
  const b = e.target; if (!(b instanceof HTMLElement) || b.id !== 'body' || u.view !== 'list') return
  keepPlace(); if (u.box === 'drafts') return
  if (measure()) render()
  if (b.scrollHeight - b.scrollTop - b.clientHeight < 600 && !u.list.fail) void more()
}, true)
const files = (/** @type {DragEvent} */ e) => e.dataTransfer?.types.includes('Files') === true
/** @param {boolean} on */
const glow = (on) => document.getElementById('form')?.classList.toggle('is-drop', on)
document.addEventListener('dragover', (e) => { if (!files(e)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = u.c ? 'copy' : 'none'; glow(true) }) // 不挡住的话，松手会让面板跳去打开那个文件
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) glow(false) })
document.addEventListener('drop', (e) => { if (!files(e)) return; e.preventDefault(); glow(false); if (e.dataTransfer) void dropped(e.dataTransfer) })
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); else { keepPlace(true); if (u.c?.dirty) void save() } })
window.addEventListener('pagehide', () => keepPlace(true))
// 菜单的位置是按原来的大小算的，面板变宽变窄要重新摆，不然会伸到外面去
window.addEventListener('resize', () => { if (u.menu) { const b = opener(); if (b) putMenu(b); else closeMenu() } if (u.view === 'list' && measure()) render() })
window.addEventListener('error', (e) => report('面板出错', e.error ?? e.message))
window.addEventListener('unhandledrejection', (e) => report('面板有没接住的错误', e.reason))
plugin.on('changed', () => refresh())
plugin.on('pick.failed', (/** @type {{ draft: Id; fail: Fail }} */ p) => { if (u.c?.draft.id === p.draft) { u.c.error = () => say('say.pickFail', { why: failText(p.fail) }); render() } else toast(say('say.pickFail', { why: failText(p.fail) })) })
setInterval(() => { if (!document.hidden && u.view === 'list') render() }, 30_000) // 「几分钟前」
tips(frame); render(); refresh(); void readOwn(() => { if (u.state) { void tellVersion('panel', u.state.version, call); render() } }, report)
