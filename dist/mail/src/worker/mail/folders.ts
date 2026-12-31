// 认出收件箱、已发送、草稿、垃圾箱、已删除各是哪个文件夹。服务器标了就按标的，没标按名字找。
import type { Folder } from './lib.ts'

export type Use = 'inbox' | 'sent' | 'drafts' | 'junk' | 'trash'
const FLAG: Record<string, Use> = { '\\Inbox': 'inbox', '\\Sent': 'sent', '\\Drafts': 'drafts', '\\Junk': 'junk', '\\Trash': 'trash' }
const NAMES: [Use, RegExp][] = [
  ['sent', /^(sent|sent (items|messages|mail)|sent-mail|已发送|已发送邮件|已发邮件|已传送|寄件備份|寄件备份|发件箱|已发出)$/i],
  ['drafts', /^(drafts?|草稿|草稿箱|草稿夹)$/i],
  ['junk', /^(junk|junk (e-?mail|mail)|spam|bulk mail|垃圾邮件|垃圾箱|垃圾信件|广告邮件)$/i],
  ['trash', /^(trash|deleted|deleted (items|messages)|已删除|已删除邮件|已刪除的郵件|废件箱|垃圾桶)$/i]
]
export function usesOf(list: Folder[], sentChosen = ''): Map<Use, string> {
  const real = list.filter((f) => !f.flags.has('\\Noselect') && !f.flags.has('\\NonExistent'))
  const out = new Map<Use, string>()
  for (const f of real) { const use = FLAG[f.specialUse ?? '']; if (use && !out.has(use)) out.set(use, f.path) }
  for (const [use, name] of NAMES) if (!out.has(use)) { const f = real.find((x) => name.test(x.name.trim())); if (f) out.set(use, f.path) }
  out.set('inbox', real.find((f) => f.path.toUpperCase() === 'INBOX')?.path ?? out.get('inbox') ?? 'INBOX')
  if (sentChosen && real.some((f) => f.path === sentChosen)) out.set('sent', sentChosen)
  return out
}
