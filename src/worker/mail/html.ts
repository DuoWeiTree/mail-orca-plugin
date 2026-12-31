// 把 HTML 信变成文字：链接写出真实地址，隐藏的字去掉并说明，引用的旧邮件分开放。只扫一遍，不建整棵树。
import { t } from '../../ui/lang.js'

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])
const RAW = new Set(['script', 'style', 'title', 'noscript', 'template', 'textarea', 'xmp', 'iframe'])
const BLOCK = new Set(['address', 'article', 'aside', 'blockquote', 'center', 'dd', 'div', 'dl', 'dt', 'fieldset', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'tr', 'ul'])
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–', middot: '·', bull: '•', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', times: '×', yen: '¥', euro: '€', pound: '£', cent: '¢', deg: '°', ensp: ' ', emsp: ' ', thinsp: ' ', zwnj: '', zwj: '\u200d', shy: '', larr: '←', rarr: '→', uarr: '↑', darr: '↓', check: '✓' }
export const entities = (s: string) => s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z][a-z0-9]{1,30}));?/gi, (whole, hex?: string, dec?: string, name?: string) => {
  if (name !== undefined) return NAMED[name] ?? NAMED[name.toLowerCase()] ?? whole
  const n = hex ? parseInt(hex, 16) : Number(dec)
  return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : ''
})
function attributes(s: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of s.matchAll(/([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) out[m[1]!.toLowerCase()] ??= entities(m[2] ?? m[3] ?? m[4] ?? '')
  return out
}
type Color = { r: number; g: number; b: number; a: number }
/** 一处文字看不看得见，和从外面继承来的样子。字号和颜色里面的可以改回来，别的藏法改不回来。paper 是 null 就是底色说不准（有图片），那就当看得见。 */
type Look = { gone: boolean; tiny: boolean; ink: Color | null; paper: Color | null }
const WHITE: Color = { r: 255, g: 255, b: 255, a: 1 }
const SEEN: Look = { gone: false, tiny: false, ink: null, paper: WHITE }
const COLORS: Record<string, string> = { white: 'ffffff', snow: 'fffafa', ivory: 'fffff0', ghostwhite: 'f8f8ff', whitesmoke: 'f5f5f5', black: '000000', gray: '808080', grey: '808080', silver: 'c0c0c0', lightgray: 'd3d3d3', lightgrey: 'd3d3d3', red: 'ff0000', green: '008000', blue: '0000ff', yellow: 'ffff00', orange: 'ffa500', navy: '000080' }
/** 认不出的写法返回 null。 */
function colorOf(word: string): Color | null {
  if (word === 'transparent') return { ...WHITE, a: 0 }
  const hex = /^#?([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})$/.exec(COLORS[word] ?? word)?.[1]
  if (hex) {
    const n = (hex.length < 6 ? [...hex].map((c) => c + c) : hex.match(/../g)!).map((x) => parseInt(x, 16))
    return { r: n[0]!, g: n[1]!, b: n[2]!, a: (n[3] ?? 255) / 255 }
  }
  const [, kind, inside] = /^(rgb|hsl)a?\(([^()]{1,80})\)$/.exec(word) ?? []
  const v = inside?.split(/[\s,/]+/).filter(Boolean).map((x) => ({ n: parseFloat(x), percent: x.endsWith('%') })) ?? []
  if (v.length < 3 || v.some((x) => Number.isNaN(x.n))) return null
  const a = v[3] ? v[3].n / (v[3].percent ? 100 : 1) : 1
  if (kind === 'rgb') { const [r, g, b] = v.map((x) => (x.percent ? x.n * 2.55 : x.n)); return { r: r!, g: g!, b: b!, a } }
  const [h, sat, light] = [v[0]!.n, v[1]!.n / 100, v[2]!.n / 100]
  const f = (n: number) => { const k = (n + h / 30) % 12; return 255 * (light - sat * Math.min(light, 1 - light) * Math.max(-1, Math.min(k - 3, 9 - k, 1))) }
  return { r: f(0), g: f(8), b: f(4), a }
}
/** 一段样式拆成「哪一项：什么」。同一样写了几次的，最后一次算数，带 !important 的压过不带的。 */
type Style = Map<string, { v: string; strong: boolean }>
const USED = new Set(['display', 'visibility', 'mso-hide', 'content-visibility', 'opacity', 'filter', 'max-height', 'max-width', 'height', 'width', 'overflow', 'overflow-x', 'overflow-y', 'text-indent', 'left', 'top', 'right', 'margin-left', 'margin-top', 'margin-right', 'transform', 'zoom', 'clip', 'clip-path', 'font', 'font-size', 'color', 'background', 'background-color', 'background-image'])
function addStyle(to: Style, css: string): Style {
  const plain = css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '').slice(0, 20_000)
  // d\69splay 就是 display
  for (const one of (plain.includes('\\') ? plain.replace(/\\([0-9a-f]{1,6})\s?/gi, (_, h: string) => { const n = parseInt(h, 16); return n > 31 && n <= 0x10ffff ? String.fromCodePoint(n) : '' }).replace(/\\/g, '') : plain).split(';')) {
    const at = one.indexOf(':')
    if (at < 0) continue
    const k = one.slice(0, at).trim().toLowerCase()
    if (!USED.has(k)) continue
    const raw = one.slice(at + 1).trim().toLowerCase().replace(/\s+/g, ' ')
    const strong = /!\s?important$/.test(raw)
    if (!strong && to.get(k)?.strong) continue
    to.set(k, { v: strong ? raw.replace(/ ?!\s?important$/, '') : raw, strong })
  }
  return to
}
/** 大概合多少像素；不是长度的是 NaN。 */
const UNIT: Record<string, number> = { px: 1, pt: 1.33, em: 16, rem: 16, ex: 8, ch: 8, pc: 16, in: 96, cm: 38, mm: 3.8, vw: 10, vh: 8, '%': 5 }
const pixels = (v: string | undefined) => { const m = /^(-?\d*\.?\d+) ?(px|pt|em|rem|ex|ch|pc|in|cm|mm|vw|vh|%)?$/.exec(v ?? ''); return m ? Number(m[1]) * UNIT[m[2] ?? 'px']! : NaN }
/** 藏起来的字：人看不到，AI 却会读到。只认得出常见的藏法，认不全：靠复杂选择器、动画、被别的东西盖住的都认不出。 */
function lookOf(tag: string, a: Record<string, string>, style: Style, up: Look): Look {
  const is = (k: string) => style.get(k)?.v
  const zero = (k: string) => pixels(is(k)) === 0
  /** 1 像素高的条，里面的字一样看不见。 */
  const thin = (k: string) => { const n = pixels(is(k)); return n >= 0 && n <= 1 }
  const far = (k: string, n: number) => pixels(is(k)) <= -n
  const opacity = is('opacity')
  const rect = /^rect\(([^()]{1,60})\)$/.exec(is('clip') ?? '')?.[1]?.split(/[\s,]+/).filter(Boolean).map(pixels)
  const gone = up.gone || 'hidden' in a || is('display') === 'none' || /^(hidden|collapse)$/.test(is('visibility') ?? '') || is('mso-hide') === 'all' || is('content-visibility') === 'hidden' ||
    (opacity !== undefined && parseFloat(opacity) < (opacity.endsWith('%') ? 5 : 0.05)) || /opacity\((0?\.0\d*|0%?|[0-4]%)\)/.test(is('filter') ?? '') ||
    zero('max-height') || zero('zoom') || ((thin('height') || thin('width') || thin('max-width') || thin('max-height')) && ['overflow', 'overflow-x', 'overflow-y'].some((k) => /^(hidden|clip)/.test(is(k) ?? ''))) ||
    far('text-indent', 100) || ['left', 'top', 'right', 'margin-left', 'margin-top', 'margin-right'].some((k) => far(k, 400)) ||
    /rotate[xy]\( ?-?(90|270)deg|scale(x|y|3d)?\( ?0?(\.0*)? ?[,)]|translate(x|y|3d)?\( ?-\d{4,}/.test(is('transform') ?? '') || /inset\( ?([5-9]\d|\d{3,})(\.\d+)?%|(circle|ellipse)\( ?0/.test(is('clip-path') ?? '') ||
    (rect?.length === 4 && (rect[2]! - rect[0]! <= 1 || rect[1]! - rect[3]! <= 1))
  const size = is('font-size') ?? /(?:^| )(0|\d*\.?\d+(?:px|pt|r?em|ex|%))(?=[ /])/.exec(is('font') ?? '')?.[1]
  const [, num, unit] = /^(\d*\.?\d+) ?([a-z%]*)$/.exec(size ?? '') ?? []
  const n = Number(num)
  // 0 大小的外框里再写回正常字号，是群发软件很常见的排版办法，不是藏字
  const tiny = num === undefined ? up.tiny : n === 0 ? true : unit === 'em' || unit === '%' ? up.tiny || n * (unit === '%' ? 0.01 : 1) <= 0.1 : unit === 'rem' ? n <= 0.1 : n <= 2
  const ink = colorOf((is('color') ?? (tag === 'font' ? a.color ?? '' : '')).trim().toLowerCase()) ?? up.ink
  return { gone, tiny, ink, paper: paperOf(a, is, up.paper) }
}
/** 这一处的底色。写了图片、渐变、半透明的说不准。 */
function paperOf(a: Record<string, string>, is: (k: string) => string | undefined, up: Color | null): Color | null {
  if (a.background || /url\(|gradient\(/.test(`${is('background') ?? ''} ${is('background-image') ?? ''}`)) return null
  const said = is('background-color') ?? is('background')?.match(/#[0-9a-f]+|(?:rgb|hsl)a?\([^()]*\)|[a-z]+/g)?.find((w) => colorOf(w) !== null) ?? a.bgcolor?.trim().toLowerCase()
  if (said === undefined || /^(none|inherit|initial|unset|)$/.test(said)) return up
  const c = colorOf(said)
  return c === null ? null : c.a === 0 ? up : c.a < 1 ? null : c
}
/** 字和底色几乎一样，就是看不见的。 */
const unseen = (l: Look) => l.gone || l.tiny || (l.ink !== null && (l.ink.a < 0.05 || (l.paper !== null && Math.max(Math.abs(l.ink.r - l.paper.r), Math.abs(l.ink.g - l.paper.g), Math.abs(l.ink.b - l.paper.b)) <= 12)))
/**
 * 信里自带的 <style>。认得标签、类、编号、*，几个类连着写，和「外面 里面」「外面 > 里面」这两种上下级；带冒号、方括号、加号的不认。
 * @media 里只看 screen 和 all，别的是给手机、深色、打印用的；只记下手机上会把哪些类展开，见 opens。
 */
type Part = { tag: string; id: string; classes: string[]; /** 和左边那一段：true 是紧挨着的上一层。 */ direct: boolean }
type Rule = { parts: Part[]; weight: number; style: Style }
type Sheet = { /** 按最里面那一段的编号、类或标签找。 */ by: Map<string, Rule[]>; n: number; /** 手机上会展开的类：电脑上收成 0 高的内容不是藏字。 */ opens: Set<string>; /** 上下级最多比这么多次，写坏的信不能越看越慢。 */ left: number }
type Node = { tag: string; id: string; classes: string[]; up: Node | null }
const RULES = 2000
const COMPARES = 2_000_000
function partsOf(selector: string): Part[] | null {
  const out: Part[] = []
  let direct = false
  for (const w of selector.replace(/>/g, ' > ').trim().split(/\s+/)) {
    if (w === '>') { direct = true; continue }
    const m = /^(\*|[a-z][a-z0-9]*)?((?:[.#][\w-]+)*)$/i.exec(w)
    if (!w || !m) return null
    const more = m[2]!.match(/[.#][\w-]+/g) ?? []
    out.push({ tag: (m[1] ?? '').replace('*', '').toLowerCase(), id: more.find((x) => x[0] === '#')?.slice(1) ?? '', classes: more.filter((x) => x[0] === '.').map((x) => x.slice(1)), direct })
    direct = false
  }
  return out.length > 0 && out.length <= 10 ? out : null
}
function addSheet(sheet: Sheet, css: string): void {
  const s = css.replace(/\/\*[\s\S]*?(?:\*\/|$)|<!--|-->/g, '')
  for (let i = 0; i < s.length && sheet.n < RULES;) {
    const open = s.indexOf('{', i)
    if (open < 0) return
    const head = s.slice(i, open).slice(-2000).replace(/^[\s\S]*[;}]/, '').trim() // @import …; 后面接着的才是；} 是上面那种 @media 的收尾
    let end = open + 1
    if (/^@media\s+(only\s+)?(screen|all)$/i.test(head)) { i = end; continue } // 电脑上也算数，照平常的看
    if (head.startsWith('@')) {
      for (let deep = 1; end < s.length && deep > 0; end++) { const c = s.charCodeAt(end); if (c === 123) deep++; else if (c === 125) deep-- }
      if (/^@media/i.test(head)) for (const m of s.slice(open + 1, end).matchAll(/([^{}]{1,500})\{([^{}]{0,2000})\}/g)) if (/max-height\s*:\s*(?!0(?:px)?\s*(?:[;!}]|$))/i.test(m[2]!)) for (const c of m[1]!.match(/\.[\w-]+/g) ?? []) sheet.opens.add(c.slice(1))
      i = end
      continue
    }
    end = s.indexOf('}', open)
    if (end < 0) end = s.length
    const body = s.slice(open + 1, end)
    if (body.length < 4000) {
      const style = addStyle(new Map(), body)
      if (style.size > 0) for (const one of head.split(',')) {
        const parts = partsOf(one)
        const last = parts?.at(-1)
        if (!parts || !last) continue
        const key = last.id ? `#${last.id}` : last.classes[0] ? `.${last.classes[0]}` : last.tag || '*'
        const rule: Rule = { parts, style, weight: parts.reduce((n, p) => n + (p.id ? 10_000 : 0) + p.classes.length * 100 + (p.tag ? 1 : 0), 0) }
        const had = sheet.by.get(key)
        if (had) had.push(rule); else sheet.by.set(key, [rule])
        sheet.n++
      }
    }
    i = end + 1
  }
}
const fits = (p: Part, n: Node) => (!p.tag || p.tag === n.tag) && (!p.id || p.id === n.id) && p.classes.every((c) => n.classes.includes(c))
/** 从里往外对。「外面 里面」取最近的那一层，极少数写法会漏，不会多。 */
function matches(parts: Part[], node: Node, sheet: Sheet): boolean {
  if (--sheet.left < 0 || !fits(parts.at(-1)!, node)) return false
  let at = node.up
  for (let i = parts.length - 2; i >= 0; i--) {
    const near = parts[i + 1]!.direct
    while (at && !fits(parts[i]!, at)) { if (near || --sheet.left < 0) return false; at = at.up }
    if (!at) return false
    at = at.up
  }
  return true
}
function styleOf(node: Node, a: Record<string, string>, sheet: Sheet): Style {
  const out: Style = new Map()
  if (sheet.n > 0 && sheet.left >= 0) {
    const all = ['*', node.tag, ...node.classes.map((c) => `.${c}`), ...(node.id ? [`#${node.id}`] : [])].flatMap((k) => sheet.by.get(k) ?? []).filter((r) => matches(r.parts, node, sheet))
    if (all.length > 1) all.sort((x, y) => x.weight - y.weight) // 一样重的，后写的算数
    for (const r of all) for (const [p, one] of r.style) if (one.strong || !out.get(p)?.strong) out.set(p, one)
    if (out.has('max-height') && node.classes.some((c) => sheet.opens.has(c))) out.delete('max-height')
  }
  return a.style ? addStyle(out, a.style) : out
}
const QUOTE = /gmail_quote|yahoo_quoted|moz-cite-prefix|ntes_.*quote|qmquote|mailquote|x_gmail_quote/i

const isSpace = (c: number) => c === 32 || (c >= 9 && c <= 13)
const isLetter = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
/**
 * 从 at（标签名后面）找这个标签在哪结束。引号只有跟在等号后面才算；没有收尾的引号当普通字；
 * 碰到下一个「<」也算结束。每个字最多看一次，写坏的信也不会越看越慢。
 */
function tagEnd(html: string, at: number, lastQuote: Record<number, number>): { end: number; next: number } {
  let eq = false
  for (let i = at; i < html.length; i++) {
    const c = html.charCodeAt(i)
    if (c === 62) return { end: i, next: i + 1 }
    if (c === 60) return { end: i, next: i }
    if ((c === 34 || c === 39) && eq && i < lastQuote[c]!) { i = html.indexOf(String.fromCharCode(c), i + 1); eq = false; continue }
    if (c === 61) eq = true
    else if (!isSpace(c)) eq = false
  }
  return { end: html.length, next: html.length }
}

/** 攒文字。只看末尾那一小块，不回头扫整篇。 */
class Sink {
  parts: string[] = []
  #tail() { return this.parts.at(-1)?.at(-1) ?? '' }
  add(s: string) { const t = /^\s$/.test(this.#tail()) ? s.replace(/^ +/, '') : s; if (t) this.parts.push(t) }
  #trim() {
    for (let p = this.parts.at(-1); p !== undefined; p = this.parts.at(-1)) {
      let n = p.length
      while (n > 0 && p.charCodeAt(n - 1) === 32) n--
      if (n === p.length) return
      this.parts.pop()
      if (n > 0) { this.parts.push(p.slice(0, n)); return }
    }
  }
  /** 另起一行；已经在行首就不动。 */
  line() { if (this.parts.length > 0 && this.#tail() !== '\n') this.br() }
  br() { this.#trim(); this.parts.push('\n') }
}
/** 浏览器会去掉网址两头的空白和中间的换行，「//」开头的会补上 https。照着做，不然骗人的链接就漏掉了。 */
const realLink = (href: string) => { const h = href.replace(/[\u0000-\u001f\u007f]/g, '').trim(); return /^[\\/]{2}[^\\/]/.test(h) ? `https://${h.slice(2)}` : h }

export function htmlToText(raw: string): { text: string; quoted: string | null; hidden: boolean; /** 样式太绕，没比完：后面的 <style> 没看，隐藏的字可能没认全。 */ rough: boolean } {
  const html = raw.replace(/data:[^"'\s>)]{200,}/gi, '') // 直接写在信里的图片
  type Open = { tag: string; node: Node; look: Look; hidden: boolean; quoted: boolean; href: string; from: number }
  const stack: Open[] = []
  /** 每种标签现在开着几个：没开着的收尾标签直接跳过，不用翻整摞。 */
  const open = new Map<string, number>()
  const count = (tag: string, n: number) => open.set(tag, (open.get(tag) ?? 0) + n)
  const sheet: Sheet = { by: new Map(), n: 0, opens: new Set(), left: COMPARES }
  const main = new Sink()
  const old = new Sink()
  let hidden = false
  const top = () => stack.at(-1)
  const sink = (o = top()) => (o?.quoted ? old : main)
  const add = (s: string) => { if (top()?.hidden) { if (s.trim()) hidden = true } else sink().add(s) }
  const line = () => { if (!top()?.hidden) sink().line() }
  const shut = () => {
    const o = top()!
    const href = o.tag === 'a' && !o.hidden ? realLink(o.href) : ''
    if (/^(https?|mailto|ftp):/i.test(href)) {
      const label = sink(o).parts.slice(o.from).join('').trim()
      const real = href.replace(/^mailto:/i, '').slice(0, 500)
      if (label && label !== real && label.replace(/\/$/, '') !== real.replace(/\/$/, '')) sink(o).parts.push(` <${real}>`)
      else if (!label) sink(o).parts.push(`<${real}>`)
    }
    if (BLOCK.has(o.tag)) line()
    if (o.tag === 'td' || o.tag === 'th') add(' ')
    stack.pop()
    count(o.tag, -1)
  }
  const closeTo = (tag: string) => { if (open.get(tag)) while (stack.length > 0) { const mine = top()!.tag === tag; shut(); if (mine) return } }
  const words = (s: string) => { if (s) add(entities(top()?.tag === 'pre' ? s : s.replace(/[ \t\r\n\f]+/g, ' '))) }
  const lastQuote = { 34: html.lastIndexOf('"'), 39: html.lastIndexOf("'") }

  let at = 0 // 到这里为止的文字已经收好了
  for (let i = html.indexOf('<'); i >= 0; i = html.indexOf('<', i)) {
    const c = html.charCodeAt(i + 1)
    const closing = c === 47
    if (c === 33 || c === 63) { // <!-- 说明 -->、<!DOCTYPE>、<?xml>
      words(html.slice(at, i))
      const long = html.startsWith('<!--', i)
      const end = html.indexOf(long ? '-->' : '>', i + (long ? 4 : 2))
      at = i = end < 0 ? html.length : end + (long ? 3 : 1)
      continue
    }
    if (!isLetter(closing ? html.charCodeAt(i + 2) : c)) { i++; continue } // 只是一个小于号
    words(html.slice(at, i))
    let n = i + (closing ? 2 : 1)
    const from = n
    for (; n < html.length; n++) { const x = html.charCodeAt(n); if (isSpace(x) || x === 47 || x === 62 || x === 60) break }
    const tag = html.slice(from, n).toLowerCase()
    const { end, next } = tagEnd(html, n, lastQuote)
    const inside = html.slice(n, end)
    at = i = next
    if (closing) { closeTo(tag); continue }
    if (RAW.has(tag)) {
      const close = new RegExp(`</${tag}\\s*>`, 'gi')
      close.lastIndex = at
      const from = at
      const hit = close.exec(html)
      at = i = hit ? close.lastIndex : html.length
      if (tag === 'style') addSheet(sheet, html.slice(from, Math.min(hit?.index ?? html.length, from + 200_000)))
      continue
    }
    if (tag === 'br') { if (!top()?.hidden) sink().br(); continue }
    const a = attributes(inside)
    const up = top()
    const node: Node = { tag, id: a.id ?? '', classes: a.class ? a.class.slice(0, 500).split(/\s+/).filter(Boolean).slice(0, 10) : [], up: up?.node ?? null }
    const look = lookOf(tag, a, styleOf(node, a, sheet), up?.look ?? SEEN)
    if (tag === 'img') { if (a.alt?.trim() && !look.gone) add(t('pic', { s: a.alt.trim().slice(0, 100) })); continue }
    if (tag === 'a') closeTo('a') // 链接不能套链接，浏览器也是这样收的
    if (BLOCK.has(tag)) line()
    if (tag === 'li') add('• ')
    if (VOID.has(tag) || /\/\s?$/.test(inside)) continue
    const quoted = top()?.quoted === true || tag === 'blockquote' || QUOTE.test(`${a.class?.slice(0, 200) ?? ''} ${a.id?.slice(0, 200) ?? ''}`)
    stack.push({ tag, node, look, hidden: unseen(look), quoted, href: a.href ?? '', from: (quoted ? old : main).parts.length })
    count(tag, 1)
    if (stack.length > 2000) for (const o of stack.splice(0, 1000)) count(o.tag, -1) // 故意写坏的信：层数太深就丢掉外面的
  }
  words(html.slice(at))
  const quoted = old.parts.join('')
  return { text: main.parts.join(''), quoted: quoted.trim() ? quoted : null, hidden, rough: sheet.left < 0 }
}

const HEAD = /^\s*(?:-{2,}\s*(?:原始邮件|原邮件|original message|forwarded message|转发邮件|回复的原邮件)\s*-{2,}|_{10,}|(?:在|于).{4,120}(?:写道|wrote)\s*[:：]|on .{6,160} wrote:|.{0,120}<[^<>\s]+@[^<>\s]+>.{0,40}写道\s*[:：])\s*$/i
/** 把回信里带着的旧邮件分出来。转发的不分：那就是正文。 */
export function splitQuoted(text: string): { text: string; quoted: string | null } {
  const lines = text.split('\n')
  // 从最后往前数，哪一行起全是「>」开头的
  let tail = lines.length
  while (tail > 0 && /^\s*(>|$)/.test(lines[tail - 1]!)) tail--
  let cut = -1
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.length > 600) continue // 引用的开头不会这么长
    const two = `${lines[i]} ${lines[i + 1] ?? ''}`
    const block = /^\s*(发件人|from)\s*[:：]/i.test(lines[i]!) && lines.slice(i + 1, i + 6).some((l) => /^\s*(收件人|to|主题|subject)\s*[:：]/i.test(l))
    if (HEAD.test(lines[i]!) || block || (/^\s*on /i.test(lines[i]!) && two.length <= 600 && HEAD.test(two))) { cut = i; break }
    if (/^\s*>/.test(lines[i]!) && i >= tail) { cut = i; break }
  }
  if (cut <= 0 || lines.slice(0, cut).every((l) => l.trim() === '')) return { text, quoted: null } // 上面什么都没写：多半是转发
  return { text: lines.slice(0, cut).join('\n').trim(), quoted: lines.slice(cut).join('\n').trim() }
}
