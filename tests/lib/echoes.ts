// 服务器把密码换着写法说回来的各种样子。单元测试直接拿来比，黑盒测试让假服务器真的这么说。
const hexOf = (s: string) => [...Buffer.from(s)].map((x) => x.toString(16).padStart(2, '0'))
const cut = (s: string, n: number, by: string) => (s.match(new RegExp(`.{1,${n}}`, 'gu')) ?? []).join(by)
const code = (s: string, f: (n: number) => string) => [...s].map((c) => f(c.codePointAt(0)!)).join('')

export function echoes(password: string, user = 'echo@example.test'): [name: string, text: string][] {
  const hex = hexOf(password), b64 = Buffer.from(password).toString('base64'), both = Buffer.from(`\0${user}\0${password}`).toString('base64'), half = [...password].slice(0, Math.max(5, Math.ceil(password.length / 2))).join('')
  return [
    ['每个字写成 %XX', hex.map((x) => `%${x}`).join('')],
    ['%XX 又编码了一次', hex.map((x) => `%25${x}`).join('')],
    ['半截写成 %XX', hexOf(half).map((x) => `%${x}`).join('')],
    ['十六进制，中间是冒号', hex.join(':')],
    ['十六进制，中间是空格', hex.join(' ')],
    ['十六进制，前面带 0x', hex.map((x) => `0x${x}`).join(', ')],
    ['十六进制，写成 \\x', hex.map((x) => `\\x${x}`).join('')],
    ['base64，每 4 个字断开', cut(b64, 4, ' ')],
    ['base64，每 4 个字一个横杠', cut(b64, 4, '-')],
    ['和用户名编在一起的 base64，每 4 个字断开', cut(both, 4, ' ')],
    ['base64 分成两段', cut(b64, Math.ceil(b64.length / 2), ' ')],
    ['base64 再写成 %XX', hexOf(b64).map((x) => `%${x}`).join('')],
    ['每个字写成 =XX', hex.map((x) => `=${x.toUpperCase()}`).join('')],
    ['每个字写成 &#…;', code(password, (n) => `&#${n};`)],
    ['每个字写成 &#x…;', code(password, (n) => `&#x${n.toString(16)};`)],
    ['每个字写成 \\u…', code(password, (n) => `\\u${n.toString(16).padStart(4, '0')}`)],
    ['八进制', [...Buffer.from(password)].map((n) => `\\${n.toString(8).padStart(3, '0')}`).join('')],
    ['十进制的编号', [...Buffer.from(password)].join(' ')],
    ['全角字', code(password, (n) => String.fromCodePoint(n > 32 && n < 127 ? n + 0xfee0 : n))],
    ['倒着写', [...password].reverse().join('')],
    ['中间加空格', [...password].join(' ')],
    ['中间加横杠', [...password].join('-')],
    ['土耳其字母 İ，后面跟半截', `İ ${half}`],
    ['土耳其字母 İ，后面跟整个', `İ${password}`]
  ]
}
/** 说回来的那一串，有没有连着 n 个字还留着。 */
export const remains = (out: string, echo: string, n = 8): boolean => {
  const all = [...echo], m = Math.min(n, all.length)
  for (let i = 0; i + m <= all.length; i++) if (out.includes(all.slice(i, i + m).join(''))) return true
  return false
}
