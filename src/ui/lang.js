// 说哪种话、从哪一句取。给人看的字和写给 bot 的话都在 lang-zh.js、lang-en.js 里，代码里只写名字。
// 面板、本机网页和后台用同一份；不碰页面，也不依赖别的东西。日志不走这里，不翻译。
import en from './lang-en.js'
import zh from './lang-zh.js'
/** @typedef {keyof typeof zh} Key */
/** @typedef {'zh' | 'en'} Lang */
/** 人选的：跟随 Orca，或者定死一种。 @typedef {'auto' | Lang} Choice */

const ALL = { zh, en }
/** @type {Lang} */
let now = 'zh'
export const lang = () => now
/** @param {Lang} to @returns {boolean} 变了没有 */
export function setLang(to) { const other = now !== to; now = to; return other }
/** zh 开头的都用中文，别的都用英文。 @param {string | null | undefined} locale @returns {Lang} */
export const langOf = (locale) => (/^zh\b/i.test((locale ?? '').replace('_', '-')) ? 'zh' : 'en')
/** @param {unknown} x @returns {x is Choice} */
export const isChoice = (x) => x === 'auto' || x === 'zh' || x === 'en'
/** @param {string} k @returns {k is Key} */
export const has = (k) => Object.hasOwn(zh, k)

/** 一句话拆成几段：写死的字，和填进去的东西（可以是一段网页）。{n|email|emails} 按 n 是不是 1 选一个。
 * @param {Key} key @param {Record<string, unknown>} [p] @returns {unknown[]} */
export const parts = (key, p = {}) => ALL[now][key].split(/(\{[^{}]+\})/).filter(Boolean).map((x) => {
  const m = /^\{(\w+)(?:\|([^|]*)\|(.*))?\}$/.exec(x); if (!m) return x
  const v = p[m[1] ?? '']; return m[2] === undefined ? v ?? '' : Number(v) === 1 ? m[2] : m[3]
})
/** @param {Key} key @param {Record<string, unknown>} [p] */
export const t = (key, p) => (p ? parts(key, p).join('') : ALL[now][key])
/** 名字是拼出来的，或者是后台给的：认识就取，不认识就用 or 那一句；or 也没给，原样写出来（旧版后台给的是整句）。
 * @param {string} key @param {Key} [or] */
export const pick = (key, or) => (has(key) ? t(key) : or ? t(or) : key)
/** @param {string[]} some */
export const joined = (some) => some.join(t('join'))

/** 「为什么被过滤」存在库里的样子：名字，有参数的后面跟一个竖线再写参数。 @param {Key} key @param {string} [s] */
export const reason = (key, s) => (s === undefined ? key : `${key}|${s}`)
/** 0.1.4 和更早的版本存的是写好的中文句子，反查出是哪一句。认不出的原样留着。 @param {string} saved @returns {{ key: Key | null; s: string }} */
export function reasonOf(saved) {
  const at = saved.indexOf('|'), key = at < 0 ? saved : saved.slice(0, at)
  if (has(key)) return { key, s: at < 0 ? '' : saved.slice(at + 1) }
  const [head = '\0'] = zh['why.rule'].split('{s}')
  if (saved.startsWith(head)) return { key: 'why.rule', s: saved.slice(head.length) }
  const old = Object.entries(zh).find(([k, v]) => k.startsWith('why.') && v === saved)?.[0]
  return { key: old && has(old) ? old : null, s: '' }
}
/** @param {string} saved */
export const reasonText = (saved) => { const { key, s } = reasonOf(saved); return key ? t(key, { s }) : saved }

/** 服务器的原话照原样显示，只把插件自己遮住、替换掉的地方换成现在的语言。 @param {string} said */
export const saidText = (said) => (said === zh['said.withheld'] ? t('said.withheld') : said.replaceAll(zh['said.hidden'], t('said.hidden')))
/** 还不知道用哪种语言时，两种都写。 @param {Key} key @param {Record<string, string>} [p] */
export const both = (key, p = {}) => [zh, en].map((d) => d[key].replace(/\{(\w+)\}/g, (_, k) => p[k] ?? '')).join(' / ')
