// 附件的名字是寄信的人起的，什么都可能有。这里变成本机能用的名字，保证只会落在「下载」里。

const MAX_BYTES = 240 // 系统上限是 255，留出「 (12)」的位置

/** 会让名字显示成别的样子的字符，例如把 exe 倒着显示成 gpj。 */
const DISGUISE = '\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069'
const COMMON = new RegExp(`[\\\\/\\u0000-\\u001f\\u007f${DISGUISE}]`, 'g')
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])\s*(\.|$)/i

/** 后缀太长多半不是后缀，不值得保。 */
function split(name: string): [stem: string, ext: string] {
  const dot = name.lastIndexOf('.')
  return dot > 0 && name.length - dot <= 20 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
}

function shorten(name: string): string {
  if (Buffer.byteLength(name) <= MAX_BYTES) return name
  const [stem, ext] = split(name)
  let room = MAX_BYTES - Buffer.byteLength(ext)
  let out = ''
  for (const c of stem) { // 按整个字符截，不把一个字或表情切成两半
    room -= Buffer.byteLength(c)
    if (room < 0) break
    out += c
  }
  return out + ext
}

export function localName(raw: string, platform: string): string {
  let name = raw.toWellFormed().replace(COMMON, '_')
  if (platform === 'darwin') name = name.replaceAll(':', '_')
  if (platform === 'win32') name = name.replace(/[<>:"|?*]/g, '_')
  if (/^\.*$/.test(name)) name = '_'.repeat(Math.max(1, name.length)) // 空的、.、..
  name = shorten(name)
  if (platform === 'win32') {
    name = name.replace(/[. ]+$/, (tail) => '_'.repeat(tail.length))
    if (RESERVED.test(name)) name = `_${name}`
  }
  return name
}

/** a.txt → a (2).txt */
export function withNumber(name: string, n: number): string {
  const [stem, ext] = split(name)
  return `${stem} (${n})${ext}`
}
