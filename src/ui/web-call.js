// 本机网页向后台要东西：先用地址里那把只能用一次的钥匙换一个口令，之后每个请求带着口令。设置网页和「看原样」共用。
import { draw, html } from './common.js'
import { lang, langOf, setLang, t as say } from './lang.js'
import { ver } from './version.js'
import { failed } from './words.js'
/** @import { Calls, Fail } from '../protocol.ts' */
/** @import { Lang } from './lang.js' */

// 网页不在 Orca 里，深浅色跟着系统
const dark = matchMedia('(prefers-color-scheme: dark)'), paint = () => { document.documentElement.classList.toggle('dark', dark.matches); document.documentElement.classList.toggle('light', !dark.matches) }
paint(); dark.addEventListener('change', paint)

/** 口令只在这一页的内存里：浏览器存储会写进硬盘，本机别的程序翻得到。所以刷新以后要从面板重新打开。 */
let pass = '', idleMs = 0, seen = 0, misses = 0
let gone = false
export const isGone = () => gone
const where = () => (location.pathname.endsWith('/mail.html') ? 'mail' : 'settings')
/** 换成这种话，标题和读屏用的语言一起换。 @param {Lang} to */
export function speak(to) { setLang(to); document.documentElement.lang = lang() === 'zh' ? 'zh-CN' : 'en'; if (where() === 'settings') document.title = say('web.title') }
// 说哪种话由后台定，打开这一页的网址里带着；没带（人直接打开的）就看浏览器的
const given = new URLSearchParams(location.hash.slice(1)).get('lang'); speak(given === 'zh' || given === 'en' ? given : langOf(navigator.language))
/** 失效时还要多说的一句，由页面自己给。 @type {() => string} */
let more = () => ''
/** @param {() => string} f */
export const onLeave = (f) => { more = f }
/** 口令没用了（太久没动、Orca 重开过，或者网页是直接打开的）。 @param {string} why @param {() => string} [text] */
function leave(why, text = () => say('web.gone')) {
  if (gone) return
  gone = true; pass = ''; console.warn(`[邮件] 网页失效：${why}`)
  const app = document.getElementById('app'); if (app) draw(app, html`<main class="gone" data-key="gone">${where() === 'settings' ? html`<div class="brand-name">${say('web.title')}${ver('')}</div>` : ''}<div>${text}</div>${more() ? html`<div>${more()}</div>` : ''}</main>`)
}
/** 读地址里 # 后面的东西，先把钥匙从地址里抹掉，再拿它换口令。 @returns {Promise<URLSearchParams | null>} */
export async function login() {
  const q = new URLSearchParams(location.hash.slice(1)), key = q.get('key')
  if (!key) { leave('没有钥匙'); return null }
  q.delete('key'); history.replaceState(null, '', `${location.pathname}${q.size > 0 ? `#${q}` : ''}`)
  try {
    const r = await fetch('login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }) }), x = await r.json()
    if (!r.ok) { leave(`钥匙没通过，状态 ${r.status} ${x.why ?? ''}`, x.why === 'key-used' ? () => say('web.used') : undefined); return null }
    pass = x.pass; idleMs = x.idleMs; seen = Date.now()
  } catch (e) { console.error(`[邮件] 换口令时没连上后台 ${/** @type {any} */ (e)?.cause?.code ?? ''}`, e); leave('没连上后台'); return null }
  return q
}
/** @param {string} at @param {unknown} input @param {boolean} [last] */
const post = (at, input, last = false) => fetch(at, { method: 'POST', headers: { 'content-type': 'application/json', 'x-pass': pass }, body: JSON.stringify(input ?? {}), keepalive: last })
/** 用完了：告诉后台口令作废，它好关掉。 */
export function bye() { if (!pass) return; post('bye', {}, true).catch((e) => console.warn('[邮件] 没能告诉后台这一页关了，它过一会儿自己会关', e)); pass = '' }
window.addEventListener('pagehide', () => {
  bye(); for (const x of document.querySelectorAll('input')) if (x.id === 'password') x.value = '' // 按「后退」回来时，浏览器会把整页原样拿出来
  leave('页面关了')
})
/** 没连上也当作「没做成」返回，lost 说明是网页到后台这一段断了。
 * @template {keyof Calls} N @param {N} name @param {Calls[N][0]} [input] @returns {Promise<Calls[N][1] | { fail: Fail; lost?: boolean }>} */
export async function call(name, input) {
  const at = Date.now(), no = () => ({ fail: /** @type {Fail} */ ({ kind: 'local', side: null, code: 'PASS' }) })
  // 太久没说过话，后台那边已经关了，这个端口现在可能是别的程序的：一个字都不能再发，尤其是密码
  if (pass && at - seen >= idleMs) leave('太久没动')
  if (gone) return no()
  try {
    const r = await post(`api/${name}`, input)
    if (r.status === 401) { leave(`${name} 回了 401`); return no() }
    if (!r.ok) throw Object.assign(new Error(`状态 ${r.status}`), { code: `HTTP_${r.status}` })
    const v = await r.json(); misses = 0; if (name !== 'state' && name !== 'ui.error' && name !== 'ui.version') seen = Date.now() // 自己定时问的不算有动静，后台也这么算
    if (failed(v)) console.warn(`[邮件] ${name} 没做成：${v.fail.kind}${v.fail.code ? `/${v.fail.code}` : ''}，${Date.now() - at} 毫秒`)
    return v
  } catch (e) {
    const x = /** @type {any} */ (e), code = x?.code ?? x?.cause?.code ?? 'REQUEST'
    if (name !== 'state') console.error(`[邮件] ${name} 没等到后台回答，${Date.now() - at} 毫秒，${code}`, e)
    if (x?.name === 'TypeError' && ++misses >= 3) leave('连着三次连不上，后台换了端口') // 后台重开以后端口会变，再等也等不回来
    return { fail: { kind: 'local', side: null, code }, lost: true }
  }
}
let told = 0
/** 网页自己出的错：写进控制台，也记进后台日志。 @param {string} what @param {unknown} e */
export function report(what, e) {
  const x = /** @type {any} */ (e), code = x?.code ?? x?.cause?.code ?? x?.name; console.error(`[邮件] ${what}，${code ?? ''}`, e)
  if (pass && ++told <= 20) void call('ui.error', { where: where(), what: `${what}：${x?.stack ?? x}`.slice(0, 1500), ...(code && { code: String(code) }) })
}
window.addEventListener('error', (e) => report('网页出错', e.error ?? e.message))
window.addEventListener('unhandledrejection', (e) => report('网页有没接住的错误', e.reason))
