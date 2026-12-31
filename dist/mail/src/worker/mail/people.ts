// 发件人、收件人、归哪个对话、发件地址核实过没有。
import type { Person } from '../../protocol.ts'
import { idOf, type Store } from '../store.ts'
import { oneLine } from './decode.ts'
import type { Address } from './lib.ts'

export const person = (a: Address | undefined): Person => ({ name: oneLine(a?.name ?? '').slice(0, 200), addr: oneLine(a?.address ?? '').toLowerCase().slice(0, 254) })
export const persons = (list: Address[] | undefined) => (list ?? []).slice(0, 500).map(person).filter((p) => p.addr !== '')

export type Belongs = { conv: string; kind: 'person' | 'list'; who: string; whoAddr: string }
export const withPerson = (account: string, p: Person): Belongs => ({ conv: idOf('c', account, 'p', p.addr), kind: 'person', who: p.name, whoAddr: p.addr })
/** List-Id: 名字 <编号> */
export function withList(account: string, header: string): Belongs | null {
  const m = /^(.*?)<([^<>]+)>\s*$/.exec(header.trim())
  const key = oneLine(m?.[2] ?? header).toLowerCase().slice(0, 200)
  if (!key) return null
  return { conv: idOf('c', account, 'l', key), kind: 'list', who: oneLine((m?.[1] ?? '').replace(/^\s*"|"\s*$/g, '')).slice(0, 200) || key, whoAddr: key }
}

/** 主域名：mx.qq.com → qq.com，mail.a.com.cn → a.com.cn。只求够用。 */
export function mainDomain(host: string): string {
  const parts = host.toLowerCase().replace(/\.$/, '').split('.')
  const two = /^(com|net|org|gov|edu|ac|co)$/.test(parts.at(-2) ?? '') && (parts.at(-1)?.length ?? 0) === 2
  return parts.slice(two ? -3 : -2).join('.')
}
/**
 * 先把引号和括号处理掉再按分号拆：地址的前半段放进引号里，什么字都能写，包括「; dmarc=pass」。
 * 引号里只有普通地址才留着，别的换成问号；括号里的说明去掉；没有收尾的返回 null。
 */
function plainResults(s: string): string | null {
  let out = ''
  let deep = 0
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (deep > 0) { if (c === '\\') i++; else if (c === '(') deep++; else if (c === ')') deep--; continue }
    if (c === '(') { deep = 1; out += ' '; continue }
    if (c !== '"') { out += c; continue }
    let inside = ''
    for (i++; i < s.length && s[i] !== '"'; i++) { if (s[i] === '\\') i++; inside += s[i] ?? '' }
    if (i >= s.length) return null
    out += /^[\w.+@-]*$/.test(inside) ? inside : '?'
  }
  return deep > 0 ? null : out
}
/** 每种核实，只认它自己核实的那个域名：DKIM 看签名的域名，SPF 看信封上的寄信地址，DMARC 看发件人。 */
const NAMES: Record<string, string[]> = { dmarc: ['header.from'], dkim: ['header.d', 'header.i'], spf: ['smtp.mailfrom', 'smtp.mail', 'smtp.from'] }
/**
 * 看收信服务器写的 Authentication-Results。只认最上面那条，而且要是收信这一家写的；
 * 别的可能是寄信的人自己塞进来的。拆不干净、互相矛盾的，一律当不知道。
 */
export function verifiedBy(header: string, from: string, mine: string[]): 'yes' | 'no' | 'unknown' {
  if (header.length > 4_000) return 'unknown' // 正常的只有几百字
  const flat = plainResults(header)
  if (flat === null) return 'unknown'
  const [server = '', ...rest] = flat.split(';')
  const by = server.trim().split(/\s+/)[0] ?? ''
  if (!by || !mine.map(mainDomain).includes(mainDomain(by))) return 'unknown'
  const domain = mainDomain(from.split('@').at(-1) ?? '')
  const results = rest.flatMap((r) => {
    const [, what = '', said = '', more = ''] = /^\s*(dmarc|dkim|spf)\s*=\s*([a-z]+)(?=\s|$)(.*)$/is.exec(r) ?? []
    if (!what) return []
    const says = new Map([...more.matchAll(/(?:^|\s)([a-z]+\.[a-z]+)\s*=\s*(\S+)/gi)].map((m) => [m[1]!.toLowerCase(), m[2]!]))
    const name = NAMES[what.toLowerCase()]!.map((k) => says.get(k)).find((v) => v !== undefined)
    return [{ what: what.toLowerCase(), said: said.toLowerCase(), of: name === undefined ? null : mainDomain(name.split('@').at(-1)!) }]
  })
  const dmarc = results.filter((r) => r.what === 'dmarc')
  if (dmarc.length > 1 && dmarc.some((r) => r.said !== dmarc[0]!.said || r.of !== dmarc[0]!.of)) return 'unknown'
  if (dmarc[0]?.said === 'pass') return dmarc[0].of === null || (domain !== '' && dmarc[0].of === domain) ? 'yes' : 'unknown'
  if (dmarc[0]?.said === 'fail') return 'no'
  if (domain !== '' && results.some((r) => r.said === 'pass' && r.of === domain)) return 'yes'
  return results.some((r) => r.said === 'fail') ? 'no' : 'unknown'
}
/** 主人用这个邮箱给 TA 发过信：看「已发送」和从这里发出的记录。别的邮箱不算：那里面的「已发送」是另一个账号说了算的。对方来过信、来信里写着在回主人的哪封，都不算：谁都能写。 */
export const wroteTo = (store: Store, account: string, addr: string): boolean => store.get(`SELECT 1 FROM mail m, json_each(m.tos) p WHERE m.account=?2 AND m.out=1 AND p.value->>'addr'=?1 UNION ALL SELECT 1 FROM mail m, json_each(m.ccs) p WHERE m.account=?2 AND m.out=1 AND p.value->>'addr'=?1 UNION ALL SELECT 1 FROM sent s, json_each(s.tos) p WHERE s.account=?2 AND lower(p.value)=?1 LIMIT 1`, addr.toLowerCase(), account) !== null
export const messageId = (s: string | undefined) => /<[^<>\s]{1,990}>/.exec(s ?? '')?.[0] ?? ''
export const messageIds = (s: string | undefined) => [...(s ?? '').matchAll(/<[^<>\s]{1,990}>/g)].map((m) => m[0])
