// 面板和本机网页共用的：拼网页、图标、时间和大小的说法、悬停提示、轻提示。上半部分不碰页面，自动测试直接用。
// 拼网页和「只改有变化的地方」两段照钉钉插件的 src/ui/common.js。
import { lang, t as say } from './lang.js'
/** 已经是网页代码的一段，不用再转。 */
class Raw {
  /** @param {string} s */
  constructor(s) { this.s = s }
  toString() { return this.s }
}
/** 只给写死在代码里的字用，别人写的内容一律不许经过这里。 @param {string} s */
const raw = (s) => new Raw(s)
const MARKS = /** @type {Record<string, string>} */ ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })
/** @param {unknown} v @returns {string} */
const put = (v) => v instanceof Raw ? v.s : typeof v === 'function' ? put(v()) : Array.isArray(v) ? v.map(put).join('') : v === null || v === undefined || v === false ? '' : String(v).replace(/[&<>"']/g, (c) => MARKS[c] ?? c)
/** 拼网页。给的是函数就现算：已经显示着的错误要跟着语言换，所以存的是「怎么说」，不是说好的句子。填进去的字一律转义：发件人名、主题、正文、附件名都是外人写的，不能变成网页代码。
 * @param {TemplateStringsArray} s @param {unknown[]} v */
export const html = (s, ...v) => raw(s.reduce((out, x, i) => out + x + (i < v.length ? put(v[i]) : ''), ''))
export const ICONS = {
  mail: raw('<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>'),
  mailLg: raw('<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>'),
  refresh: raw('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>'),
  edit: raw('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>'),
  more: raw('<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/></svg>'),
  back: raw('<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>'),
  chevronDown: raw('<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>'),
  chevronUp: raw('<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"/></svg>'),
  search: raw('<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>'),
  x: raw('<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>'),
  paperclip: raw('<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>'),
  download: raw('<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/></svg>'),
  file: raw('<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/></svg>'),
  fileText: raw('<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M16 13H8"/><path d="M16 17H8"/><path d="M10 9H8"/></svg>'),
  sparkle: raw('<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z"/></svg>'),
  reply: raw('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>'),
  replyAll: raw('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="7 14 2 9 7 4"/><polyline points="12 14 7 9 12 4"/><path d="M22 20v-7a4 4 0 0 0-4-4H7"/></svg>'),
  forward: raw('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 14 20 9 15 4"/><path d="M4 20v-7a4 4 0 0 1 4-4h12"/></svg>'),
  send: raw('<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>'),
  external: raw('<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>'),
  check: raw('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>'),
  trash: raw('<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>'),
  save: raw('<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z"/><path d="M17 21v-8H7v8"/><path d="M7 3v5h8"/></svg>'),
  sliders: raw('<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 21v-7"/><path d="M4 10V3"/><path d="M12 21v-9"/><path d="M12 8V3"/><path d="M20 21v-5"/><path d="M20 12V3"/><path d="M1 14h6"/><path d="M9 8h6"/><path d="M17 16h6"/></svg>'),
  shield: raw('<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/></svg>'),
  moon: raw('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>'),
  bolt: raw('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h7l-1 8 10-12h-7Z"/></svg>'),
  plus: raw('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>'),
  eye: raw('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>'),
  chevronRight: raw('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>'),
  undo: raw('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>'),
}

// ---------- 说法 ----------
const day = (/** @type {number} */ x) => new Date(x).setHours(0, 0, 0, 0)
const daysAgo = (/** @type {number} */ t, /** @type {number} */ now) => Math.round((day(now) - day(t)) / 86400000)
/** @param {number} t */
export const clock = (t) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
/** 「今天」「昨天」「12 月 28 日」，不是今年的带年份。 @param {number} t @param {number} now */
export function dayText(t, now = Date.now()) {
  const n = daysAgo(t, now), d = new Date(t)
  if (n === 0 || n === 1) return say(n === 0 ? 'time.today' : 'time.yesterday')
  const m = say('time.months').split(' ')[d.getMonth()]
  return say(d.getFullYear() === new Date(now).getFullYear() ? 'time.day' : 'time.dayYear', { y: d.getFullYear(), m, d: d.getDate() })
}
/** 列表里的时间：今天写几点，再早写哪天。 @param {number} t @param {number} now */
export const shortTime = (t, now = Date.now()) => (daysAgo(t, now) === 0 ? clock(t) : lang() === 'en' ? dayText(t, now) : dayText(t, now).replaceAll(' ', ''))
/** @param {number} t @param {number} now */
export const longTime = (t, now = Date.now()) => `${dayText(t, now)} ${clock(t)}`
/** @param {number} t @param {number} now */
export const ago = (t, now = Date.now()) => (now - t < 60000 ? say('time.now') : now - t < 3600000 ? say('time.minutes', { n: Math.floor((now - t) / 60000) }) : longTime(t, now))
/** @param {number} n */
export const sizeText = (n) => (n < 1024 ? say('size.bytes', { n }) : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`)
/** 显示用的名字：没有名字就用地址。 @param {{ name: string; addr: string }} p */
export const nameOf = (p) => p.name.trim() || p.addr

/** 自己的邮箱地址、登录名、服务器，给人认的写法：一律小写（大写的 I 和小写的 l 长得一样），有非英文字母的点出来，不然「о」和「o」看不出区别。 @param {string} s */
export function plainly(s) {
  const all = [...s], at = all.findIndex((c) => c > '\x7f'), low = s.toLowerCase()
  return at >= 0 ? say('odd.letter', { s: low, n: at + 1, c: all[at] }) : /(^|[@.])xn--/.test(low) ? say('odd.domain', { s: low }) : low
}
/** 说的是哪个邮箱。有同名的就写地址，不然分不清。 @param {{ accounts: { id: string; name: string; addr: string }[] }} s @param {string} id */
export const boxName = (s, id) => { const a = s.accounts.find((x) => x.id === id); return !a ? '' : s.accounts.some((x) => x !== a && x.name === a.name) ? plainly(a.addr) : a.name }

// ---------- 下面的要在页面里用 ----------
/** 只改有变化的地方：正在填的字、滚动位置、动画都不受影响。带 data-key 的按它对应。 @param {Element} box @param {{ toString(): string }} code */
export function draw(box, code) { const t = document.createElement('template'); t.innerHTML = String(code); children(box, t.content) }
/** @param {Node} n */
const keyOf = (n) => (n instanceof HTMLElement ? n.dataset.key ?? '' : '')
/** @param {Element} old @param {Element | DocumentFragment} next */
function children(old, next) {
  const keyed = new Map(Array.from(old.childNodes).filter(keyOf).map((n) => [keyOf(n), n])); let at = old.firstChild
  for (const n of Array.from(next.childNodes)) {
    const k = keyOf(n), m = k ? keyed.get(k) ?? null : at
    if (!m || m.nodeName !== n.nodeName || keyOf(m) !== k) { old.insertBefore(n, at); continue }
    if (at && m === at) at = at.nextSibling; else old.insertBefore(m, at)
    if (m instanceof Element && n instanceof Element) { attributes(m, n); children(m, n) } else if (m.nodeValue !== n.nodeValue) m.nodeValue = n.nodeValue
  }
  while (at) { const x = at.nextSibling; at.remove(); at = x }
}
/** @param {Element} old @param {Element} next */
function attributes(old, next) {
  for (const a of Array.from(old.attributes)) if (!next.hasAttribute(a.name)) { old.removeAttribute(a.name); if (a.name === 'checked' && old instanceof HTMLInputElement) old.checked = false }
  for (const a of Array.from(next.attributes)) if (old.getAttribute(a.name) !== a.value) { old.setAttribute(a.name, a.value); if (a.name === 'selected' && old instanceof HTMLOptionElement) old.selected = true; if (a.name === 'checked' && old instanceof HTMLInputElement) old.checked = true }
}
let toastTimer = 0
/** 轻提示。带按钮的停 4 秒多一点，点了就做。 @param {string} text @param {{ label: string; run: () => void; ms?: number }} [action] */
export function toast(text, action) {
  const t = document.getElementById('toast'); if (!t || !text) return
  t.textContent = text; clearTimeout(toastTimer)
  if (action) { const b = document.createElement('button'); b.type = 'button'; b.className = 'toast-action'; b.textContent = action.label; b.addEventListener('click', () => { t.classList.remove('show'); clearTimeout(toastTimer); action.run() }); t.append(b) }
  t.classList.add('show'); toastTimer = window.setTimeout(() => t.classList.remove('show'), action ? action.ms ?? 4200 : Math.max(2600, text.length * 160))
}
/** 面板里用不了新的复制办法，所以放进一个看不见的框，选中，复制。 @param {string} text @param {string} done */
export function copy(text, done) {
  const t = document.createElement('textarea'); t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;left:-999px;top:0'; document.body.append(t); t.select()
  const ok = document.execCommand('copy'); t.remove(); if (!ok) console.error('没复制成：execCommand 返回 false'); toast(ok ? done : say('copy.failed'))
}
/** 悬停或用键盘停到带 data-tip 的东西上，显示提示；滚动、点击、按 Esc 就收起。总在 box 里面，不会被切掉。 @param {HTMLElement} box */
export function tips(box) {
  const tip = /** @type {HTMLElement} */ (document.getElementById('tooltip')); let on = /** @type {Element | null} */ (null)
  const hide = () => { on = null; tip.classList.remove('show') }
  const show = (/** @type {Event} */ e) => {
    const el = e.target instanceof Element ? e.target.closest('[data-tip]') : null; if (!el) { hide(); return } if (el === on) return
    if (e.type === 'focusin' && !el.matches(':focus-visible')) return
    on = el; tip.textContent = el.getAttribute('data-tip'); tip.style.left = '0px'; tip.style.top = '0px'; tip.classList.add('show'); const b = box === document.body ? new DOMRect(0, 0, innerWidth, innerHeight) : box.getBoundingClientRect(), r = el.getBoundingClientRect(), t = tip.getBoundingClientRect()
    const x = r.left - b.left + r.width / 2 - t.width / 2, room = r.top - b.top, above = room - t.height - 6, y = room < 44 || above < 8 ? r.bottom - b.top + 6 : above
    tip.style.left = `${Math.max(8, Math.min(b.width - t.width - 8, x))}px`; tip.style.top = `${Math.max(8, Math.min(b.height - t.height - 8, y))}px`
  }
  box.addEventListener('mouseover', show); box.addEventListener('focusin', show); box.addEventListener('focusout', hide); box.addEventListener('mouseleave', hide); box.addEventListener('click', hide)
  box.addEventListener('scroll', hide, true); document.addEventListener('scroll', hide); document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide() })
}
/** 用上下左右键在一组按钮里走，到头了绕回来。 @param {KeyboardEvent} e @param {Element} group */
export function arrows(e, group) {
  const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0; if (!step || e.target instanceof HTMLInputElement) return
  const all = /** @type {HTMLElement[]} */ (Array.from(group.querySelectorAll('button:not(:disabled)'))), at = all.findIndex((b) => b === document.activeElement)
  e.preventDefault(); all[at < 0 ? (step > 0 ? 0 : all.length - 1) : (at + step + all.length) % all.length]?.focus()
}
