// 设置网页：接人的操作，向后台要东西，画出来。画面在 web-view.js。
import { arrows, draw, html, plainly, tips, toast } from './common.js'
import { lang, pick, t as say } from './lang.js'
import { readOwn, tellVersion } from './version.js'
import { buttonsOf, eventReady, failed, failText, thingOf } from './words.js'
import { call, isGone, login, onLeave, report, speak } from './web-call.js'
import { blankWeb, wanted, web } from './web-view.js'
/** @import { Account, AccountInput, BlockedWhy, Door, Ended, Pending, Settings, State } from '../protocol.ts' */
/** @import { Form, Told } from './web-view.js' */
/** @import { Key } from './lang.js' */
const app = /** @type {HTMLElement} */ (document.getElementById('app')), w = blankWeb()
const PAGES = ['accounts', 'filter', 'blocked']
function render() { if (isGone()) return; if (w.state) speak(w.state.lang); draw(app, web(w)) }
/** @param {string} id */
const box = (id) => /** @type {HTMLInputElement | null} */ (document.getElementById(id))
/** @param {Pending} p */
const sameAs = (p) => (/** @type {Pending} */ x) => x.kind === p.kind && x.account === p.account && x.addr === p.addr
/** @param {string} page */
function go(page) {
  w.page = /** @type {typeof w.page} */ (PAGES.includes(page) ? page : 'accounts'); w.asking = ''; history.replaceState(null, '', `#page=${w.page}`); render(); scrollTo(0, 0)
  if (w.page === 'filter') void loadBots(); if (w.page !== 'accounts') void loadBlocked()
}
/** 这件事有结果了。成没成只听后台的，不自己看账号变没变来猜：账号可能是被别的改动改的。 @param {Pending} p @param {Ended} end @returns {Told} */
function outcome(p, { how, why }) {
  const addr = plainly(p.addr), ok = how === 'done'
  const because = () => (how === 'expired' ? say('end.expired', { yes: buttonsOf(p).yes }) : how === 'refused' ? say('end.refused', { no: buttonsOf(p).no }) : how === 'replaced' ? say('end.replaced') : say('end.dropped', { why: pick(why) }))
  const tell = (/** @type {Key} */ done, /** @type {Key} */ not, /** @type {Key | ''} */ more = '', /** @type {Key | ''} */ again = '') => ({ id: p.id, ok, title: () => say(ok ? done : not, { addr }), text: () => (ok ? (more && say(more)) : again ? `${because()}${lang() === 'zh' ? '' : ' '}${say(again)}` : because()) })
  if (p.kind === 'add') return tell('end.add', 'end.addNot', 'end.add.sub', 'end.add.again')
  if (p.kind === 'change') return tell('end.change', 'end.changeNot', '', 'end.change.again')
  if (p.kind === 'remove') return tell('end.remove', 'end.removeNot')
  if (p.kind === 'wipe') return tell('end.wipe', 'end.wipeNot')
  return p.was ? tell('end.mode', 'end.modeNot') : tell('end.on', 'end.onNot')
}
/** own：刚在这个网页上改的，等着的那张因此没了，不用再说一遍。 @param {State | null} old @param {State} s @param {boolean} own */
function settle(old, s, own) {
  for (const p of s.pending) w.told = w.told.filter((x) => !x.id.startsWith(`${p.kind}-`))
  for (const p of old?.pending ?? []) if (!s.pending.some((x) => x.id === p.id)) {
    const end = s.ended?.find((x) => x.id === p.id)
    if (!end) { console.warn(`[邮件] 后台没说 ${p.id} 后来怎么样了，不猜`); continue }
    if (s.pending.some(sameAs(p)) || (own && p.kind === 'event' && end.how === 'dropped')) continue
    w.told = [...w.told.filter((y) => !y.id.startsWith(`${p.kind}-`)), { ...outcome(p, end), id: `${p.kind}-${p.id}` }]
  }
}
/** @param {State} s @param {boolean} [own] */
function take(s, own = false) { if (!w.state || s.rev >= w.state.rev) { const old = w.state; w.state = s; settle(old, s, own); if (s.settings.mode !== 'event') { w.want = null; w.slow = false } if (old && old.blocked !== s.blocked && w.page !== 'accounts') void loadBlocked(true) } if (s.settings.mode === 'event') w.first = null; if (w.form?.id && !s.accounts.some((a) => a.id === w.form?.id)) w.form = null }
async function look() {
  if (document.hidden || isGone()) return
  const s = await call('state'); if (isGone()) return
  if (failed(s)) { if (!w.lost) console.warn(`[邮件] 后台没有回应：${s.fail.code ?? s.fail.kind}`); w.lost = true } else { w.lost = false; take(s); void tellVersion('settings', s.version, call) }
  render()
}
async function poll() { await look(); if (!isGone()) setTimeout(() => void poll(), 2000) }
async function loadBots() { const r = await call('bots'); if (failed(r)) { w.botsFail = () => failText(r.fail); if (!w.bots) w.bots = null } else { w.botsFail = ''; w.bots = r } render() }
let seq = 0
/** @param {boolean} [quiet] */
async function loadBlocked(quiet = false) {
  const n = ++seq; if (!quiet) { w.blocked.items = []; w.blocked.loading = true; w.blocked.fail = null; render() }
  const r = await call('blocked', w.why.length > 0 ? { why: w.why } : {}); if (n !== seq) return
  w.blocked.loading = false; if (failed(r)) w.blocked.fail = r.fail; else w.blocked = { items: r.items, counts: r.counts, next: r.next, loading: false, fail: null }
  render()
}

// ---------- 邮箱 ----------
let gen = 0
/** 邮箱现在是怎么设的，不算收信的状态。 @param {Account} [a] */
const settingsOf = (a) => (a ? JSON.stringify([a.name, a.addr, a.sender, a.login, a.sentFolder, a.provider, a.imap, a.smtp]) : '')
/** @param {Account} [a] */
function openForm(a) {
  const door = (/** @type {number} */ port) => /** @type {Door} */ ({ host: '', port, tls: 'direct' })
  w.form = { id: a?.id ?? '', gen: ++gen, addr: a?.addr ?? '', name: a?.name ?? '', sender: a?.sender ?? '', login: a?.login ?? '', sentFolder: a?.sentFolder ?? '', provider: a?.provider ?? 'other', imap: a?.imap ?? door(993), smtp: a?.smtp ?? door(465), guess: null, guessing: false, adv: a?.sentMissing === true, show: false, busy: '', result: null, error: null, folders: null, folderFail: '', was: settingsOf(a) }
  w.asking = ''; render(); box('addr')?.focus(); document.getElementById('account')?.scrollIntoView({ block: 'nearest' })
  if (a) { void guess(a.addr, true); void folders(w.form) }
}
/** @param {Form} f */
async function folders(f) { const r = await call('account.folders', { id: f.id }); if (failed(r)) f.folderFail = () => say('form.foldersBad', { why: failText(r.fail) }); else f.folders = r.folders.filter((x) => x.use === null || x.use === 'sent').map((x) => x.path); render() }
let guessTimer = 0
/** 按地址认是哪家。keep：修改已有的，只拿提示，不动服务器。 @param {string} addr @param {boolean} keep */
async function guess(addr, keep) {
  const f = w.form; if (!f) return
  if (!/^\S+@\S+\.\S+$/.test(addr)) { f.guess = null; f.guessing = false; render(); return }
  f.guessing = true; render(); const r = await call('account.guess', { addr }); if (w.form !== f || f.addr !== addr) return
  f.guessing = false
  if (failed(r)) f.guess = null
  else if (!r.ok) f.guess = { label: r.label, help: '', note: null, why: r.why }
  else { f.guess = { label: r.label, help: r.help, note: r.note, why: '' }; if (!keep) { read(f); f.provider = r.provider; f.imap = r.imap; f.smtp = r.smtp; f.gen = ++gen } }
  render()
}
/** 把框里的字收进来，密码除外。 @param {Form} f */
function read(f) {
  const v = (/** @type {string} */ id, /** @type {string} */ old) => box(id)?.value.trim() ?? old, d = (/** @type {'imap' | 'smtp'} */ k) => /** @type {Door} */ ({ host: v(`${k}-host`, f[k].host), port: Number(v(`${k}-port`, String(f[k].port))), tls: v(`${k}-tls`, f[k].tls) })
  Object.assign(f, { addr: v('addr', f.addr), name: v('name', f.name), sender: v('sender', f.sender), login: v('login', f.login), sentFolder: v('sentFolder', f.sentFolder), imap: d('imap'), smtp: d('smtp') })
}
/** 密码只在这里从框里读出来，直接交给后台，不留在别处。 @param {Form} f @returns {AccountInput} */
const input = (f) => ({ ...(f.id && { id: f.id }), name: f.name || (f.addr.split('@')[1] ?? f.addr), addr: f.addr, sender: f.sender, login: f.login, sentFolder: f.sentFolder, provider: f.provider, imap: f.imap, smtp: f.smtp, password: box('password')?.value ?? '' })
/** 在等人到面板上点的都有哪些。有新的，顶上那条会说去哪点，不再弹一闪就没的提示。 @param {State | null} s @returns {string} */
const asked = (s) => (s?.pending ?? []).map((p) => p.id).join()
/** 表单开着的工夫里，面板上可能刚确认了别的改动。照旧的存，会把它改回去。 @param {Form} f */
async function same(f) { const s = await call('state'); if (failed(s)) return true; take(s); return settingsOf(s.accounts.find((a) => a.id === f.id)) === f.was }
/** 先取一次最新的再打开：两秒才自动取一次，刚在面板上确认的可能还没到。 @param {string} id */
async function edit(id) { const s = await call('state'); if (!failed(s)) take(s); else console.warn(`[邮件] 没取到最新的设置：${s.fail.code ?? s.fail.kind}`); const a = w.state?.accounts.find((x) => x.id === id); if (a) openForm(a); else render() }
/** @param {'test' | 'save'} what */
async function submit(what) {
  const f = w.form; if (!f || f.busy || f.guess?.why) return
  clearTimeout(guessTimer); if (!f.id && !f.guess && !f.imap.host) await guess(box('addr')?.value.trim() ?? '', false)
  read(f); f.busy = what; f.result = null; f.error = null; render()
  if (what === 'save' && f.id && !await same(f)) { f.busy = ''; if (w.form === f) f.error = { kind: 'bad-input', side: null, code: 'ACCOUNT_CHANGED' }; render(); return }
  const r = await (what === 'test' ? call('account.test', input(f)) : call('account.save', input(f))); f.busy = ''; if (w.form !== f) { if (!failed(r) && 'rev' in r) take(r); render(); return }
  if (failed(r)) { f.error = r.fail; if (r.fail.code === 'HOST' || r.fail.kind === 'dns' || r.fail.kind === 'refused') f.adv = true }
  else if ('imap' in r) f.result = r
  else { const had = asked(w.state); take(r); delete w.tests[f.id]; w.form = null; if (r.pending.some((p) => !had.includes(p.id))) scrollTo(0, 0); else toast(say('web.saved')) }
  if ([f.error, f.result?.imap, f.result?.smtp].some((x) => x && x !== 'ok' && x.kind === 'cert-name')) f.adv = true // 要改的服务器地址在高级设置里
  render()
}

// ---------- 设置 ----------
/** @param {Partial<Settings>} next @param {Key} [done] */
async function save(next, done) {
  if (w.busy.settings) return false
  w.busy.settings = true; render(); const r = await call('settings.save', next); w.busy.settings = false
  if (failed(r)) toast(failText(r.fail)); else { const had = asked(w.state), wait = r.pending.some((p) => p.kind === 'event' && !had.includes(p.id)); take(r, true); if (!wait && done) toast(say(done)) } render(); return !failed(r)
}
let wantTimer = 0
/** 连着勾几下、再换个 bot，停手一秒多合成一次提交：一次一张卡，也不会撞上一分钟只能提几次的限制。去掉正在用的邮箱马上提交。 @param {{ bot?: { id: string; name: string }; id?: string; on?: boolean }} x */
function change({ bot, id, on }) {
  const s = w.state; if (!s) return
  w.want = { bot: bot ?? w.want?.bot ?? null, on: { ...w.want?.on, ...(id && { [id]: on === true }) } }; render()
  clearTimeout(wantTimer); wantTimer = window.setTimeout(() => void submitWant(), id && !on && s.settings.eventAccounts.includes(id) ? 0 : 1200)
}
async function submitWant() {
  const again = (/** @type {number} */ ms) => { clearTimeout(wantTimer); wantTimer = window.setTimeout(() => void submitWant(), ms) }
  if (!w.want) return
  if (w.busy.settings) { again(200); return }
  const mine = w.want, now = await call('state'); if (w.want !== mine) return // 又点了别的，它自己会提交
  if (!failed(now)) take(now)
  const s = w.state; if (!s || !w.want) return // 已经切回静默了
  const { bot, accounts } = wanted(s, mine), had = asked(s), r = await call('settings.save', { bot, eventAccounts: accounts })
  if (failed(r) && r.fail.code === 'ASK_MANY') { console.warn('[邮件] 提得太密，10 秒后自动再提交'); w.slow = true; render(); if (w.want === mine) again(10_000); return }
  w.slow = false; if (w.want === mine) w.want = null
  if (failed(r)) toast(failText(r.fail)); else { take(r, true); if (r.pending.some((p) => !had.includes(p.id))) scrollTo(0, 0); else if (!r.pending.some((p) => p.kind === 'event')) toast(r.settings.mode === 'silent' ? say('fil.noneLeft') : say('web.saved')) }
  render()
}
/** @param {Partial<Settings['filter']>} next */
const saveFilter = (next) => { const s = w.state; return s ? save({ filter: { ...s.settings.filter, ...next } }) : false }
/** @param {HTMLInputElement} t */
async function addRule(t) {
  const s = w.state, key = /** @type {'allow' | 'block'} */ (t.id), x = t.value.trim(); if (!s || !x) return
  if (s.settings.filter[key].includes(x)) { t.value = ''; return }
  if (key === 'allow' && !/^(\S+@|@)?[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+$/u.test(x)) { toast(say('fil.badRule')); return }
  if (await saveFilter({ [key]: [...s.settings.filter[key], x] })) t.value = ''
}
/** @param {string} id @param {boolean} always */
async function pass(id, always) {
  if (w.busy[id]) return
  w.busy[id] = true; render(); const r = await call('blocked.pass', { mail: id, always }); delete w.busy[id]
  if (failed(r)) toast(failText(r.fail)); else { const x = w.blocked.items.find((b) => b.mail === id); toast(always && x ? say('blk.passedAlways', { addr: x.from.addr }) : say('blk.passed')) } await loadBlocked(true)
}
/** @type {Record<string, (id: string, v: string) => unknown>} */
const acts = {
  page: (_, v) => go(v), add: () => openForm(), edit, 'close-form': () => { w.form = null; render() },
  adv: () => { if (w.form) { w.form.adv = !w.form.adv; render() } }, eye: () => { if (w.form) { w.form.show = !w.form.show; render() } }, test: () => submit('test'),
  'test-saved': async (id) => { const a = w.state?.accounts.find((x) => x.id === id); if (!a) return; w.tests[id] = 'busy'; render(); const r = await call('account.test', { id, name: a.name, addr: a.addr, sender: a.sender, login: a.login, sentFolder: a.sentFolder, provider: a.provider, imap: a.imap, smtp: a.smtp, password: '' }); w.tests[id] = failed(r) ? r.fail : r; render() },
  ask: (id) => { w.asking = w.asking === id ? '' : id; render() },
  remove: async (id) => { w.busy[id] = true; render(); const r = await call('account.remove', { id }); delete w.busy[id]; w.asking = ''; if (failed(r)) toast(failText(r.fail)); else take(r); render(); scrollTo(0, 0) },
  wipe: async () => { w.busy.wipe = true; render(); const r = await call('wipe', { confirm: true }); delete w.busy.wipe; w.asking = ''; if (failed(r)) toast(failText(r.fail)); else take(r); render(); scrollTo(0, 0) },
  skill: async (_, v) => {
    if (w.busy.skill) return
    w.busy.skill = true; render(); const r = await call('skill.set', { install: v === 'on' }); delete w.busy.skill
    if (failed(r)) toast(failText(r.fail)); else { take(r, true); toast(r.skill.places.some((p) => p.code) ? say('sk.some') : v === 'on' ? say('skill.installed') : say('skill.removed')) } render()
  },
  told: (id) => { w.told = w.told.filter((x) => x.id !== id); render() },
  mode: (_, v) => {
    const s = w.state; if (!s) return
    if (v === 'silent') { if (w.first) { w.first = null; render() } else if (s.settings.mode === 'event' || s.eventCheck) return save({ mode: 'silent' }, 'fil.nowSilent'); return }
    if (s.settings.mode === 'event' || w.first) return
    if (eventReady(s)) return save({ mode: 'event' }, 'end.on')
    w.first = { bot: s.settings.bot?.id ?? '', accounts: s.settings.eventAccounts.filter((id) => s.accounts.some((a) => a.id === id)) }; render(); void loadBots() // 先只记在网页里，人在面板上确认了才存
  },
  enable: () => { const f = w.first, b = w.bots?.bots.find((x) => x.id === f?.bot); if (f && b && f.accounts.length > 0) return save({ mode: 'event', bot: { id: b.id, name: b.name }, eventAccounts: f.accounts }) },
  language: (_, v) => save({ language: /** @type {Settings['language']} */ (v) }),
  every: (_, v) => save({ every: /** @type {Settings['every']} */ (Number(v)) }),
  rules: () => { w.rules = !w.rules; render() },
  rule: (_, v) => { const s = w.state, k = /** @type {'ads'} */ (v); if (s) return saveFilter({ [k]: !s.settings.filter[k] }) },
  unrule: (id, v) => { const s = w.state, k = /** @type {'allow' | 'block'} */ (v); if (s) return saveFilter({ [k]: s.settings.filter[k].filter((x) => x !== id) }) },
  why: (_, v) => { const x = /** @type {BlockedWhy} */ (v); w.why = !v ? [] : w.why.includes(x) ? w.why.filter((y) => y !== x) : [...w.why, x]; return loadBlocked() }, retry: () => loadBlocked(),
  'more-blocked': async () => { const b = w.blocked; if (!b.next || b.loading) return; b.loading = true; render(); const r = await call('blocked', { ...(w.why.length > 0 && { why: w.why }), after: b.next }); b.loading = false; if (w.blocked !== b) return; if (failed(r)) toast(failText(r.fail)); else { const have = new Set(b.items.map((x) => x.mail)); b.items.push(...r.items.filter((x) => !have.has(x.mail))); b.next = r.next } render() },
  peek: async (id) => { w.peek = w.peek === id ? '' : id; render(); if (!w.peek || w.peeks[id]) return; const r = await call('blocked.peek', { mail: id }); const bad = r.fail, text = failed(r) ? '' : r.text.trim(); w.peeks[id] = () => (failed(r) ? failText(r.fail) : bad ? say('msg.fail', { why: failText(bad) }) : text || say('noText')); render(); if (failed(r) || r.fail) delete w.peeks[id] },
  pass: (id) => pass(id, false), 'pass-always': (id) => pass(id, true)
}
document.addEventListener('click', (e) => {
  const b = /** @type {HTMLElement | null} */ (e.target instanceof Element ? e.target.closest('[data-act]') : null); if (!b) return
  Promise.resolve(acts[b.dataset.act ?? '']?.(b.dataset.id ?? '', b.dataset.v ?? '')).catch((x) => { report(`「${b.dataset.act}」出错`, x); toast(say('oops')) })
})
document.addEventListener('visibilitychange', () => void look()) // 从 Orca 切回来，马上就是最新的
document.addEventListener('submit', (e) => { e.preventDefault(); void submit('save') })
document.addEventListener('input', (e) => {
  const t = e.target, f = w.form; if (!(t instanceof HTMLInputElement) || !f || !t.closest('#account')) return
  if (t.id === 'addr') { f.addr = t.value.trim(); f.result = null; f.error = null; clearTimeout(guessTimer); guessTimer = window.setTimeout(() => void guess(f.addr, false), 500) }
})
document.addEventListener('change', (e) => {
  const t = e.target, s = w.state; if (!s || !(t instanceof HTMLInputElement || t instanceof HTMLSelectElement)) return
  const id = t.dataset.id ?? ''
  if (t.id === 'bot') { if (w.first) { w.first.bot = t.value; render() } else { const b = w.bots?.bots.find((x) => x.id === t.value); if (b) change({ bot: { id: b.id, name: b.name } }) } }
  if (t instanceof HTMLInputElement && t.dataset.in === 'join') { if (w.first) { const old = w.first.accounts; w.first.accounts = t.checked ? [...old, id] : old.filter((x) => x !== id); render() } else change({ id, on: t.checked }) }
  if (t instanceof HTMLInputElement && t.classList.contains('num-input')) { const n = Math.max(1, Math.min(Number(t.max), Math.round(Number(t.value)) || 1)); t.value = String(n); void save({ batch: { ...s.settings.batch, [t.id]: n } }) }
})
document.addEventListener('keydown', (e) => {
  const t = e.target
  if (e.key === 'Enter' && t instanceof HTMLInputElement && t.classList.contains('chip-input') && !e.isComposing) { e.preventDefault(); void addRule(t) }
  const g = t instanceof Element ? t.closest('[role="radiogroup"]') : null; if (g) arrows(e, g)
})
draw(app, html`<main class="gone" data-key="wait"><span class="spinner"></span></main>`); tips(document.body)
// Orca 重开过，等着点的那几张就都作废了；也可能只是这一页太久没动，卡还在。两种都说得通的话
onLeave(() => { const all = w.state?.pending ?? []; return all.length > 0 ? say('web.undone', { things: all.map(thingOf).join(say('far.glue')) }) : '' })
const q = await login()
if (q) { void readOwn(() => { if (w.state) { void tellVersion('settings', w.state.version, call); render() } }, report); const s = await call('state'); if (failed(s)) w.lost = true; else { take(s); void tellVersion('settings', s.version, call) } if (!isGone()) { if (q.get('why') === 'code') w.why = ['code']; go(q.get('page') ?? 'accounts'); if (w.state?.accounts.length === 0 && w.page === 'accounts') openForm(); setTimeout(() => void poll(), 2000) } }
