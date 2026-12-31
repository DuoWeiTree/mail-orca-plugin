// 登录被拒时服务器回的那一句。最有用的线索常在这里（「没开通 IMAP」「要用授权码」），所以要留；
// 但有的服务器会把登录内容说回来：整句命令、编码过的、只有半截的都见过。所以分两步：
// 一、认得出是哪一截的，抹掉那一截，别的话留着；二、再把抹过的话换着写法还原一遍和密码比（trace），还对得上就整句不要。
// 这句话只是给人看原因用的，丢了不要紧，密码进日志才要紧，所以拿不准的一律整句不要。
// 抹不掉的：自己发明的写法（每个字换成别的字、挪几位、加密、看着像的外国字母），和 4 个字以内的碎片。这样的服务器没见过，人和 bot 也没法直接拿去登录。
import type { MailError } from './fail.ts'

const MASK = '[已隐藏]'
const MOST = 200
/** 整句不要时，换成这一句。 */
export const WITHHELD = '（服务器的原话疑似带着密码，没有记）'
/** 和密码连着相同这么多个字，就当是密码的一截。 */
const PIECE = 5
/** 服务器回话里的常用词。密码里也有这个词时，单独出现的不算密码的一截：抹掉它反而说出了密码里有什么。 */
const COMMON = new Set(['password', 'passwd', 'username', 'login', 'logon', 'account', 'authentication', 'authorization', 'authenticate', 'service', 'server', 'client', 'support', 'invalid', 'incorrect', 'failed', 'error', 'wrong', 'please', 'hostname', 'mailbox', 'email', 'access', 'denied', 'disabled'])

/** 变小写，但长度不变：有的字（土耳其的 İ）变小写后会多出一个，后面的位置就全错开了。 */
const lower = (s: string) => s.replace(/[A-Z]+|[^\x00-\x7f]/g, (c) => { const l = c.toLowerCase(); return l.length === c.length ? l : c })
/** text 里和 secret 有一截相同的，连同紧挨着的英文字母、数字、符号一起抹掉。 */
function wipe(text: string, secret: string, piece = PIECE): string {
  const low = lower(text), key = lower(secret), n = Math.min(piece, key.length)
  if (n === 0) return text
  const hit = new Uint8Array(text.length), usual = new Uint8Array(text.length)
  for (const m of low.matchAll(/[a-z]+/g)) if (COMMON.has(m[0])) usual.fill(1, m.index, m.index + m[0].length)
  for (let i = 0; i + n <= low.length; i++) if (key.includes(low.slice(i, i + n)) && !(usual[i] && usual.subarray(i, i + n).every(Boolean))) hit.fill(1, i, i + n)
  for (let i = low.indexOf(key); i >= 0; i = low.indexOf(key, i + 1)) hit.fill(1, i, i + key.length) // 整个密码就是一个常用词的，照样抹
  // 半截的两头可能还剩几个字，一起带走。中文不算，不然一整句没有空格的话会全没
  const near = (c: string | undefined) => c !== undefined && /[!-~]/.test(c)
  for (let i = 1; i < text.length; i++) if (hit[i - 1] && near(text[i])) hit[i] = 1
  for (let i = text.length - 2; i >= 0; i--) if (hit[i + 1] && near(text[i])) hit[i] = 1
  let out = ''
  for (let i = 0; i < text.length; i++) if (!hit[i]) out += text[i]; else if (!hit[i - 1]) out += MASK
  return out
}
const latin = (s: string) => Buffer.from(s).toString('latin1')
const share = (a: string, b: string, n: number) => { for (let i = 0; i + n <= a.length; i++) if (b.includes(a.slice(i, i + n))) return true; return false }
/** 看着像 base64 或十六进制的一段，解开来里面有没有密码或登录名。从哪个字开始切的不知道，几种切法都试。 */
function wipeCoded(text: string, password: string, users: string[]): string {
  const key = latin(password), names = users.map(latin).filter((u) => u.length >= 4)
  // 大小写被改过的解不开，直接和编码后的样子比
  const coded = [password, ...users.flatMap((u) => [`\0${u}\0${password}`, `${u}\0${u}\0${password}`]), `x${password}`, `xx${password}`].map((s) => Buffer.from(s).toString('base64').replace(/=+$/, '').toLowerCase())
  return text.replace(/[A-Za-z0-9+/_-]{6,}={0,2}/g, (run) => {
    const bytes = [0, 1, 2, 3].map((k) => Buffer.from(run.slice(k), 'base64').toString('latin1'))
    if (/^[0-9a-f]+$/i.test(run)) bytes.push(...[0, 1].map((k) => Buffer.from(run.slice(k, k + Math.floor((run.length - k) / 2) * 2), 'hex').toString('latin1')))
    const bad = bytes.some((b) => (key.length >= 4 && share(b, key, 4)) || names.some((u) => b.includes(u))) || coded.some((c) => share(run.toLowerCase(), c, Math.min(8, c.length)))
    return bad ? MASK : run
  })
}
/** 说回来的登录命令：从命令名往后全部不要。「LOGIN Login error」这种是服务器自己的话，要留。 */
function wipeCommand(text: string, users: string[]): string {
  const names = users.filter(Boolean).map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return text.replace(/\b(AUTH(?:ENTICATE)?)\s+(?:PLAIN|LOGIN|CRAM-MD5|XOAUTH2|OAUTHBEARER|NTLM|SCRAM-\S+)(?![\w-])[\s\S]*/i, `$1 ${MASK}`)
    .replace(new RegExp(`\\b(LOGIN)\\s+(?:["{]|\\S*@${names.map((n) => `|${n}(?!\\w)`).join('')})[\\s\\S]*`, 'i'), `$1 ${MASK}`)
}

const char = (n: number) => (n >= 32 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ')
/** 连着的几个字节，先当 UTF-8，不成再当 Latin-1。 */
const bytesOf = (hex: string[]) => { const b = Buffer.from(hex.join(''), 'hex'), s = b.toString('utf8'); return s.includes('\ufffd') ? b.toString('latin1') : s }
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
/** 把一个字写成好几个字的各种办法，和怎么还原。 */
const UNDO: ((s: string) => string)[] = [
  (s) => s.replace(/(?:%[0-9a-f]{2})+/gi, (m) => bytesOf(m.match(/[0-9a-f]{2}/gi)!)),
  (s) => s.replace(/(?:=[0-9a-f]{2})+/gi, (m) => bytesOf(m.match(/[0-9a-f]{2}/gi)!)),
  (s) => s.replace(/(?:\\x[0-9a-f]{2})+/gi, (m) => bytesOf(m.match(/[0-9a-f]{2}/gi)!)),
  (s) => s.replace(/(?:\\[0-3][0-7]{2})+/g, (m) => bytesOf(m.match(/[0-7]{3}/g)!.map((o) => parseInt(o, 8).toString(16).padStart(2, '0')))),
  (s) => s.replace(/&#x([0-9a-f]{1,6});?/gi, (_, h: string) => char(parseInt(h, 16))).replace(/&#(\d{1,7});?/g, (_, n: string) => char(Number(n))).replace(/&(amp|lt|gt|quot|apos|nbsp);/gi, (_, n: string) => NAMED[n.toLowerCase()]!),
  (s) => s.replace(/(?:[\\%]u|U\+)\{?([0-9a-f]{4,6})\}?/gi, (_, h: string) => char(parseInt(h, 16))),
  (s) => s.replace(/\d{2,3}(?:\D{1,3}\d{2,3}){2,}/g, (m) => { const n = m.match(/\d+/g)!.map(Number); return n.every((x) => x < 256) ? bytesOf(n.map((x) => x.toString(16).padStart(2, '0'))) : n.map(char).join('') }), // 每个字写成十进制的编号
  (s) => s.normalize('NFKC') // 全角字、带圈的字、花体字母
]
/** 只留字母和数字，中间隔着什么都不算。 */
const bare = (s: string) => lower(s.normalize('NFKC')).replace(/[^\p{L}\p{N}]/gu, '')
/** 不管前面拼着什么，密码编码成 base64 后一定会出现的那一段。从第几个字节开始的有三种，三段都给。 */
const cores = (password: string) => [0, 1, 2].map((k) => {
  const b = Buffer.concat([Buffer.alloc(k), Buffer.from(password)])
  return b.toString('base64').replace(/=+$/, '').slice(Math.ceil((k * 8) / 6), Math.floor((b.length * 8) / 6))
})
/**
 * 换着写法还原以后，还看不看得出密码。看得出就说是哪种写法（只说写法，好让日志里有个交代），看不出是空的。
 * 一层层还原三遍：有的把编码过的又编码一次。每一种办法也单独试，免得前一种还原坏了后一种。
 */
export function trace(text: string, password: string): string {
  const seen = new Map([[text, '隔开写']])
  for (const undo of UNDO) { const s = undo(text); if (!seen.has(s)) seen.set(s, '换了写法') }
  let deep = text
  for (let i = 0; i < 3; i++) { for (const undo of UNDO) deep = undo(deep); if (!seen.has(deep)) seen.set(deep, '换了写法') }
  const key = bare(password), back = [...key].reverse().join(''), chars = [...password]
  const hex = Buffer.from(password).toString('hex'), wide = Buffer.from(password, 'utf16le').toString('hex'), base = cores(password).map((c) => bare(c)).filter((c) => c.length >= 4)
  // 中间隔着一样的东西：符号多的密码去掉符号就没剩几个字了，所以连符号一起认
  const spaced = chars.length < 4 ? null : new RegExp(chars.map((c) => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).reduce((all, c, i) => (i === 1 ? `${all}([^]{1,3}?)${c}` : `${all}\\1${c}`)), 'i')
  for (const [s, how] of seen) {
    if (s !== text && wipe(s, password) !== s) return how
    if (spaced?.test(s)) return '隔开写'
    const all = bare(s), rare = bare(s.replace(/[a-z]+/gi, (w) => (COMMON.has(w.toLowerCase()) ? '已' : w))) // 常用词换成一个挡着的字，不让两边连起来
    if (key.length >= 4 && (all.includes(key) || (key.length >= 6 && share(rare, key, 6)))) return how
    if ((key.length >= 4 && share(rare, back, Math.min(5, back.length))) || (chars.length >= 4 && lower(s).includes(lower([...password].reverse().join(''))))) return '倒着写'
    const digits = bare(s.replace(/0x/gi, ' '))
    if ([hex, wide].some((h) => h.length >= 6 && share(digits, h, Math.min(8, h.length)))) return '十六进制'
    if (base.some((c) => share(all, c, Math.min(6, c.length)))) return 'base64'
  }
  return ''
}

/** 服务器没说话（没连上、断了）时是空的。IMAP 取 NO 后面的字，SMTP 取状态码加文字。只看服务器的回话，不看我们发出去的命令。整句没留时叫一声 withheld，由它记日志。 */
export function serverSaid(e: unknown, side: 'imap' | 'smtp', password: string, users: string[], withheld?: (how: string) => void): string {
  if (typeof e !== 'object' || e === null) return ''
  const x = e as Record<string, unknown>
  const code = typeof x.serverResponseCode === 'string' && x.serverResponseCode ? `[${x.serverResponseCode}] ` : ''
  const words = side === 'smtp' ? x.response : typeof x.responseText === 'string' ? `${String(x.responseText).startsWith('[') ? '' : code}${x.responseText}` : code
  if (typeof words !== 'string') return ''
  // 多行的回话每行都带状态码，只留第一个；看不见的字变成空格
  const text = words.replace(/\r?\n\d{3}[- ]/g, ' ').replace(/[\p{C}\p{Z}]+/gu, ' ').trim().slice(0, 4000)
  if (!text) return ''
  let out = wipeCommand(text, users)
  const forms = new Set([password, JSON.stringify(password).slice(1, -1), encodeURIComponent(password), password.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')])
  out = wipeCoded(out, password, users)
  for (const f of forms) out = wipe(out, f)
  const how = trace(out, password)
  if (how) { withheld?.(how); return WITHHELD }
  return [...out].length > MOST ? `${[...out].slice(0, MOST).join('')}…` : out
}

/** 证书上写的名字，和猜该填哪个。cname 是填的那个地址在域名系统里指向的真名。 */
export function certHint(e: unknown, side: 'imap' | 'smtp', host: string, cname: string): NonNullable<MailError['cert']> | null {
  const find = (x: unknown, deep = 0): string => {
    if (typeof x !== 'object' || x === null || deep > 4) return ''
    const y = x as { cert?: { subjectaltname?: unknown; subject?: { CN?: unknown } }; message?: unknown; cause?: unknown }
    if (typeof y.cert?.subjectaltname === 'string') return y.cert.subjectaltname
    if (typeof y.cert?.subject?.CN === 'string') return `DNS:${y.cert.subject.CN}`
    return /altnames: (DNS:.*)$/s.exec(String(y.message ?? ''))?.[1] ?? find(y.cause, deep + 1)
  }
  const all = [...new Set([...find(e).matchAll(/DNS:([^,\s"]+)/g)].map((m) => m[1]!.toLowerCase()))].filter((n) => n.length <= 100 && /^(\*\.)?([a-z0-9_-]+\.)+[a-z0-9-]+$/.test(n))
  if (all.length === 0) return null
  const fits = (h: string) => all.some((n) => n === h || (n.startsWith('*.') && h.slice(h.indexOf('.') + 1) === n.slice(2)))
  const real = cname.toLowerCase().replace(/\.$/, ''), first = /^[\d.]+$|:/.test(host) || !host.includes('.') ? side : host.split('.')[0]!.toLowerCase()
  const exact = all.filter((n) => !n.startsWith('*.')), wild = all.find((n) => n.startsWith('*.'))
  const guess = real && fits(real) ? real : exact.find((n) => n.startsWith(`${first}.`)) ?? exact.find((n) => n.startsWith(`${side}.`)) ?? (wild ? `${first}.${wild.slice(2)}` : exact.length === 1 ? exact[0]! : '')
  return { names: all.slice(0, 3), try: guess === host ? '' : guess }
}
