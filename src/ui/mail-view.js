// 「看原样」：把信里的网页代码收拾干净，放进一层隔离的框里。外人写的代码只在这一处当网页显示，别的地方一律当文字。
// 三道拦：先删掉会动的东西；再放进不许跑脚本、和外面不同源的框；框里再写明规则，除了图片什么都不许加载，图片也要人点了才加载。
import { html, longTime, nameOf } from './common.js'
import { joined, parts, t as say } from './lang.js'
import { failText } from './words.js'
/** @import { Fail, Mail } from '../protocol.ts' */
/** @typedef {{ mail: Mail | null; html: string | null; images: number; show: boolean; fail: Fail | null; cut: boolean; lies: Lie[]; plain: boolean }} View */
/** 写的是一个地方、实际去另一个地方的链接。 @typedef {{ says: string; host: string }} Lie */
const DROP = 'script,iframe,frame,frameset,object,embed,applet,form,meta,link,base,noscript,template,audio,video,source,portal,dialog,svg,math'
/** 链接最后去哪。只留网页和写信这两种。 @param {string | null} href */
function target(href) { try { const x = new URL((href ?? '').trim()); return ['http:', 'https:', 'mailto:'].includes(x.protocol) ? x : null } catch { return null } }
const safe = (/** @type {string} */ s) => { try { return decodeURIComponent(s) } catch { return s } }
const remote = (/** @type {string} */ s) => /^\s*(https?:)?\/\//i.test(s)
/** 指向本机和内网的图片从来不加载：点了「加载图片」，也不能让信去碰家里的路由器和本机别的程序。 @param {string} src */
function inside(src) {
  // 浏览器解析网址时已经转成小写，全角、带圈的字和「。」也换成了普通的；末尾的点它不去，「localhost.」一样是本机
  try { const h = new URL(src.trim(), 'https://x.example').hostname.replace(/\.+$/, ''); return !h.includes('.') || h.startsWith('[') || /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(h) || /\.(local|localhost|internal|lan|home|arpa)$/i.test(h) } catch { return true }
}
/** 信里的样式想藏掉这几个字，所以每一项都写死。框外面还另列一份，那份它碰不到。 */
const TAG = ['all:initial', 'display:inline', 'visibility:visible', 'opacity:1', 'position:static', 'float:none', 'font:12px sans-serif', 'width:auto', 'height:auto', 'max-width:none', 'max-height:none', 'overflow:visible', 'transform:none', 'clip-path:none', 'filter:none', 'text-indent:0', 'letter-spacing:normal', 'margin:0', 'zoom:1', 'background:#fff', '-webkit-text-fill-color:currentcolor'].map((x) => `${x}!important;`).join('')
/** 套到这么多层的不是正常的信：越深越慢，几万层能卡住几十秒。 */
const DEEP = 500
const LOOSE = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr', 'p', 'li', 'td', 'th', 'tr', 'dt', 'dd', 'option', 'tbody', 'thead', 'tfoot'])
/** 只数开了几层没关，不真的解析。不用收尾的标签不数。 @param {string} code */
export function tooDeep(code) {
  let n = 0
  for (const m of code.matchAll(/<(\/?)([a-z][a-z0-9]*)/gi)) { if (LOOSE.has((m[2] ?? '').toLowerCase())) continue; n = m[1] ? Math.max(0, n - 1) : n + 1; if (n > DEEP) return true }
  return false
}
/** @param {string} code @param {boolean} images 加载远程图片 @param {Record<string, string>} [inline] 嵌在信里的图片，按 cid @returns {{ code: string; images: number; lies: Lie[]; plain: boolean }} images 是有几张远程图片；plain 是套得太深，没按网页显示 */
export function clean(code, images, inline = {}) {
  if (tooDeep(code)) return { code: '', images: 0, lies: [], plain: true }
  /** @type {Lie[]} */
  const lies = []
  const doc = new DOMParser().parseFromString(code, 'text/html'); let n = 0 // 这样解析不会跑脚本，也不会加载任何东西
  for (const el of doc.querySelectorAll(DROP)) if (el.localName === 'form') el.replaceWith(...el.childNodes); else el.remove()
  for (const el of doc.querySelectorAll('input,button,textarea,select')) el.remove() // 信里的输入框多半是骗密码的
  for (const el of doc.querySelectorAll('*')) {
    for (const a of Array.from(el.attributes)) {
      const name = a.name.toLowerCase()
      if (name.startsWith('on') || ['srcdoc', 'srcset', 'ping', 'formaction', 'target', 'autofocus', 'contenteditable', 'background', 'xlink:href'].includes(name) || (name === 'src' && el.localName !== 'img') || (name === 'href' && el.localName !== 'a')) el.removeAttribute(a.name)
    }
    if (el instanceof HTMLImageElement || el.localName === 'img') { const src = el.getAttribute('src')?.trim() ?? '', cid = /^cid:(.+)$/i.exec(src)?.[1], own = cid && (inline[cid] ?? inline[safe(cid)]); if (own) el.setAttribute('src', own); else if (remote(src) && inside(src)) el.removeAttribute('src'); else if (remote(src)) { n++; if (!images) el.removeAttribute('src') } else if (!/^data:image\//i.test(src)) el.removeAttribute('src') }
  }
  for (const a of doc.querySelectorAll('a')) {
    const to = target(a.getAttribute('href')); if (!to) { a.removeAttribute('href'); continue }
    a.setAttribute('href', to.href); a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener noreferrer'); a.removeAttribute('title')
    const text = a.textContent?.trim() ?? '', host = to.protocol === 'mailto:' ? to.pathname : to.host, says = /(?:https?:\/\/)?((?:[\w-]+\.)+[a-z]{2,})/i.exec(text)?.[1]?.toLowerCase(), lie = to.protocol !== 'mailto:' && says && says !== to.hostname && !to.hostname.endsWith(`.${says}`) && !to.hostname.endsWith(says.replace(/^www\./, '.'))
    const tag = doc.createElement('span'); tag.textContent = lie ? say('view.lie', { host }) : ` [${host}] `
    if (lie && lies.length < 20 && !lies.some((x) => x.says === says && x.host === host)) lies.push({ says, host })
    tag.setAttribute('style', TAG + (lie ? 'color:#B42318!important;font-weight:700!important' : 'color:#667085!important')); if (says !== to.hostname || lie) a.after(tag)
  }
  // 点了「加载图片」也只放行信里写着的那几个外网地址：图片跳转到内网、样式里藏着的别的地址，都会被浏览器挡下
  const wants = [...Array.from(doc.images, (x) => x.getAttribute('src') ?? ''), ...Array.from(doc.querySelectorAll('style,[style]'), (x) => (x.localName === 'style' ? x.textContent : x.getAttribute('style')) ?? '').flatMap((t) => Array.from(t.matchAll(/url\(\s*['"]?\s*((?:https?:)?\/\/[^\s'")]+)/gi), (m) => m[1] ?? ''))]
  n += new Set(wants.slice(doc.images.length).filter((x) => !inside(x))).size // 只写在样式里的图片也算，不然没有「加载图片」可点
  const from = images ? [...new Set(wants.filter((x) => remote(x) && !inside(x)).flatMap((x) => { try { const at = new URL(x, 'https://x.example'); return /^[\w.-]+(:\d+)?$/.test(at.host) ? [`${at.protocol}//${at.host}`] : [] } catch { return [] } }))].slice(0, 100) : []
  const rule = `default-src 'none'; style-src 'unsafe-inline'; img-src data: ${from.join(' ')}; form-action 'none'; base-uri 'none'`, style = Array.from(doc.head.querySelectorAll('style')).map((x) => x.outerHTML).join('')
  return { images: n, lies, plain: false, code: `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${rule}"><meta name="referrer" content="no-referrer"><meta http-equiv="x-dns-prefetch-control" content="off"><style>body{margin:16px;font:14px/1.6 sans-serif;color:#1d2433;background:#fff;overflow-wrap:anywhere}img{max-width:100%}</style>${style}</head><body>${doc.body.innerHTML}</body></html>` }
}
/** 框是空的，信由 mail.js 放进去。 @param {View} v */
export function page(v) {
  const m = v.mail; if (!m) return html`<main class="mail-wait" data-key="wait">${v.fail ? failText(v.fail) : html`<span class="spinner"></span>`}</main>`
  return html`<main class="mail-page" data-key="page"><header class="mail-head"><h1 class="mail-title">${m.subject.trim() || say('noSubject')}</h1><div class="mail-line">${nameOf(m.from)}${m.from.name.trim() ? ` <${m.from.addr}>` : ''} · ${longTime(m.at)}</div><div class="mail-line">${say(m.cc.length > 0 ? 'view.toCc' : 'view.to', { s: joined(m.to.map(nameOf)), cc: joined(m.cc.map(nameOf)) })}</div></header>
    ${v.html === null ? html`<div class="mail-wait" data-key="body">${v.fail ? html`<div>${say('view.fail', { why: failText(v.fail) })}</div>` : html`<span class="spinner"></span>`}</div>`
      : html`${v.images > 0 ? html`<div class="mail-bar" data-key="bar"><span>${v.show ? say('view.loaded') : say('view.images', { n: v.images })}</span>${v.show ? '' : html`<button class="btn btn-sm btn-secondary" type="button" data-act="images">${say('view.load')}</button>`}</div>` : ''}${v.lies.length > 0 ? html`<div class="mail-bar mail-lies" role="alert" data-key="lies"><div><div class="mail-lies-title">${say('view.lies')}</div>${v.lies.map((x) => html`<div class="mail-lie">${parts('view.says', { says: x.says, host: html`<b>${x.host}</b>` })}</div>`)}</div></div>` : ''}${v.plain ? html`<div class="mail-bar" data-key="plain"><span>${say('view.plain')}</span></div>` : ''}${v.cut ? html`<div class="mail-bar" data-key="cut"><span>${say('view.cut')}</span></div>` : ''}${v.plain ? html`<pre class="mail-plain" data-key="text">${m.text}</pre>` : html`<iframe class="mail-frame" id="frame" data-key="frame-${v.show}" title="${say('view.frame')}" sandbox="allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer"></iframe>`}`}</main>`
}
