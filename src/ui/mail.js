// 看一封信的原样。取信、放进隔离的框，规则在 mail-view.js。
import { draw, tips } from './common.js'
import { t } from './lang.js'
import { failed } from './words.js'
import { bye, call, isGone, login, report } from './web-call.js'
import { clean, page } from './mail-view.js'
const app = /** @type {HTMLElement} */ (document.getElementById('app'))
/** @type {import('./mail-view.js').View} */
const v = { mail: null, html: null, images: 0, show: false, fail: null, cut: false, lies: [], plain: false }
let raw = '', code = ''
/** 嵌在信里的图片。 @type {Record<string, string>} */
let inline = {}
function render() {
  if (isGone()) return
  draw(app, page(v)); const f = /** @type {HTMLIFrameElement | null} */ (document.getElementById('frame')); if (f && v.html !== null && f.srcdoc !== code) f.srcdoc = code
}
function put() { const r = clean(raw, v.show, inline); code = r.code; v.images = r.images; v.lies = r.lies; v.plain = r.plain; v.html = raw; render() }
document.addEventListener('click', (e) => { if (e.target instanceof Element && e.target.closest('[data-act="images"]')) { v.show = true; put() } })
render(); tips(document.body)
const q = await login(), id = q?.get('mail') ?? ''
if (q) {
  const [m, h] = await Promise.all([call('mail.full', { id }), call('mail.html', { id })])
  try {
    if (failed(m)) v.fail = m.fail
    else {
      v.mail = m; document.title = m.subject.trim() || t('view.title')
      if (failed(h)) v.fail = h.fail; else { raw = h.html; inline = h.images; v.cut = h.cut; put() }
    }
  } catch (e) { v.html = null; v.fail = { kind: 'unknown', side: null }; report('信的样子没拼出来', e) }
  bye(); render() // 信已经拿到了，不用再问后台，它可以关了
}
