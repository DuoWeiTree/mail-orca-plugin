// 把别人写的东西拿给 AI 看时的写法。技能的回答和交给 bot 的信共用，免得两处防伪造的办法不一样。
import { randomBytes } from 'node:crypto'
import type { Person } from '../protocol.ts'

const two = (n: number) => String(n).padStart(2, '0')
export const when = (at: number) => { const d = new Date(at); return `${d.getFullYear() === new Date().getFullYear() ? '' : `${d.getFullYear()}-`}${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}` }
export const bytes = (n: number) => (n < 1024 ? `${n} 字节` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)
/** 名字和地址都是对方写的。尖括号、圆括号和 @ 是我们自己用来标地址、标「已核实」的，对方写了就去掉，再加引号隔开。 */
const ODD = /[\p{Cc}\p{Cf}「」│┌└<>()（）\[\]【】《》〈〉＜＞@＠"“”]+/gu
export const nameOf = (name: string) => { const s = name.replace(ODD, ' ').replace(/\s+/g, ' ').trim(); return s === name || s === '' ? s : `“${s}”` }
export const addrOf = (addr: string) => addr.replace(/[\p{Cc}\p{Cf}「」│┌└<>()（）\[\]【】《》〈〉＜＞"“”\s]+/gu, '')
/** 主题、附件名：去掉看不见的字和换行，空白并成一个，我们用来括它的「」也去掉。外面一定要再加「」或放进竖线里。 */
export const titleOf = (s: string, max: number, none = '没有主题') => { const t = [...s.replace(/[\p{Cc}\p{Cf}\u2028\u2029「」│┌└]+/gu, ' ').replace(/\s+/g, ' ').trim()]; return t.length === 0 ? none : t.length > max ? `${t.slice(0, max - 1).join('')}…` : t.join('') }
export const who = (p: Person) => { const name = p.name === p.addr ? '' : nameOf(p.name); return `${name}<${addrOf(p.addr)}>` }
/** 别人写的每行加竖线，首尾带每次随机的记号：信里伪造不出「原文结束」。 */
export const framed = (text: string, mark: string, end: string, what = '原文') => `┌ ${what} ${mark}\n${text.split('\n').map((l) => `│ ${l}`).join('\n')}\n└ ${what} ${mark} 结束${end}`
export const newMark = () => randomBytes(5).toString('hex')
