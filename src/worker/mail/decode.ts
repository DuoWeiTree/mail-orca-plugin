// 把一段信的原始字节变成文字：先解传输编码，再按字符集解。写错字符集的老系统很多，所以认不出时会自己判断。

/** 解 base64。中间断掉的（只取了前一截）丢掉最后不完整的一组。 */
export function fromBase64(raw: Buffer): Buffer {
  return Buffer.from(raw.toString('latin1').replace(/[^A-Za-z0-9+/]/g, '').replace(/^((?:.{4})*).{1}$/s, '$1'), 'base64')
}
export function fromQuoted(raw: Buffer): Buffer {
  const out = Buffer.allocUnsafe(raw.length)
  const hex = (c: number | undefined) => (c === undefined ? -1 : c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1)
  let n = 0
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!
    if (c !== 61) { out[n++] = c; continue }
    if (raw[i + 1] === 10) { i += 1; continue } // 行尾的 = 表示这一行没完
    if (raw[i + 1] === 13 && raw[i + 2] === 10) { i += 2; continue }
    const a = hex(raw[i + 1])
    const b = hex(raw[i + 2])
    if (a >= 0 && b >= 0) { out[n++] = a * 16 + b; i += 2 } else if (i + 2 < raw.length) out[n++] = c // 末尾断掉的半个就不要了
  }
  return out.subarray(0, n)
}
export const transfer = (raw: Buffer, encoding: string): Buffer => {
  const e = encoding.toLowerCase()
  return e === 'base64' ? fromBase64(raw) : e === 'quoted-printable' ? fromQuoted(raw) : raw
}

const alias = (charset: string) => {
  const c = charset.trim().toLowerCase().replace(/^["']|["']$/g, '').replace(/^x-|^cs/, '')
  return /^(gb2312|gb_2312.*|gbk|gb18030|cp936|ms936|936|hz-gb-2312|euc-cn|chinese)$/.test(c) ? 'gb18030' : /^(us-ascii|ascii|ansi_x3.*|unknown.*|default|8bit|)$/.test(c) ? '' : /^utf-?8/.test(c) ? 'utf-8' : /^cp(\d+)$/.test(c) ? c.replace('cp', 'windows-') : c
}
/** 截断的地方可能正好切在一个字中间，去掉末尾的坏字。 */
const tail = (s: string) => s.replace(/\ufffd{1,3}$/, '')
const strict = (bytes: Buffer, charset: string, cut: boolean) => {
  // 只取了前一截时，末尾最多有 3 个字节凑不成一个字
  for (let drop = 0; drop <= (cut ? 3 : 0); drop++) {
    try { return new TextDecoder(charset, { fatal: true }).decode(bytes.subarray(0, bytes.length - drop)) } catch { /* 换下一种试，最后总有一种兜底 */ }
  }
  return null
}
/** 说的字符集能解就用它；解不通或没说，先当 UTF-8，再当 GB18030。 */
export function toText(bytes: Buffer, charset: string, cut = false): string {
  const said = alias(charset)
  if (said) {
    const exact = strict(bytes, said, cut)
    if (exact !== null) return exact
  }
  const guess = strict(bytes, 'utf-8', cut) ?? strict(bytes, 'gb18030', cut)
  if (guess !== null) return guess
  try { return tail(new TextDecoder(said || 'utf-8').decode(bytes)) } catch { return tail(new TextDecoder('utf-8').decode(bytes)) }
}

/** 信头里直接放了非 ASCII 字节的（老系统），库会解成乱码；拿原始字节自己认。 */
export type RawHeaders = Map<string, { text: string; plain: boolean }> & { /** 写在最上面一条 Received 之前的那几样：只可能是收信服务器加的。 */ aboveReceived: Set<string> }
export function rawHeaders(raw: Buffer | undefined): RawHeaders {
  const out = Object.assign(new Map<string, { text: string; plain: boolean }>(), { aboveReceived: new Set<string>() })
  if (!raw) return out
  const lines: Buffer[][] = [] // 折成几行的先放一起，最后再接：每行都接一次的话，折得多了会很慢
  let from = 0
  for (let i = 0; i <= raw.length; i++) {
    if (i < raw.length && raw[i] !== 10) continue
    const line = raw.subarray(from, i > from && raw[i - 1] === 13 ? i - 1 : i)
    from = i + 1
    if (line.length === 0) continue
    if ((line[0] === 32 || line[0] === 9) && lines.length > 0) lines.at(-1)!.push(line)
    else lines.push([line])
  }
  for (const pieces of lines) {
    const line = pieces.length === 1 ? pieces[0]! : Buffer.concat(pieces)
    const colon = line.indexOf(58)
    const name = line.subarray(0, colon).toString('latin1').trim().toLowerCase()
    if (colon <= 0 || out.has(name)) continue // 同名的只认最上面那条：那是最后一台服务器加的
    if (!out.has('received')) out.aboveReceived.add(name)
    const value = line.subarray(colon + 1)
    out.set(name, { text: toText(Buffer.from(value), '').trim(), plain: !value.some((b) => b > 127) })
  }
  return out
}

/** 一行里不该有的：换行、控制字符、看不见的字、把字倒着显示的符号。 */
const INVISIBLE = /[\u200b\u200c\u2060\ufeff\u00ad\u180e]/g
const DISGUISE = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]/gu
export const oneLine = (s: string) => s.toWellFormed().replace(INVISIBLE, '').replace(DISGUISE, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/ {2,}/g, ' ').trim()
/** 去掉行尾空格。不用正则：一长串空格后面跟一个字，正则会从每个空格各试一遍。 */
function noTail(line: string): string {
  let n = line.length
  while (n > 0 && (line.charCodeAt(n - 1) === 32 || line.charCodeAt(n - 1) === 9)) n--
  return n === line.length ? line : line.slice(0, n)
}
/** 正文：换行统一，空行最多留一行。disguised 说明去掉过会骗人的字符。 */
export function cleanText(s: string): { text: string; disguised: boolean } {
  const well = s.toWellFormed()
  const text = well.replace(INVISIBLE, '').replace(DISGUISE, '').replace(/\r\n?|[\u2028\u2029\u0085]/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').replace(/\u00a0/g, ' ').split('\n').map(noTail).join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return { text, disguised: /[\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]/u.test(well) }
}
