// 看一封信分几段：哪一段是要显示的文字，哪些是附件。只看结构，不取内容。
import type { MailFile } from '../../protocol.ts'
import type { TextPart } from '../store.ts'
import { t } from '../../ui/lang.js'
import { oneLine } from './decode.ts'
import type { Structure } from './lib.ts'

export function partsOf(root: Structure | undefined): { text: TextPart | null; html: TextPart | null; files: MailFile[] } {
  let text: TextPart | null = null
  let html: TextPart | null = null
  const files: MailFile[] = []
  const walk = (p: Structure, inside: string) => {
    if (p.childNodes?.length && p.type !== 'message/rfc822') { for (const c of p.childNodes) walk(c, p.type); return }
    const part = p.part ?? '1'
    const name = p.dispositionParameters?.filename ?? p.parameters?.name
    const readable = (p.type === 'text/plain' || p.type === 'text/html') && p.disposition !== 'attachment' && !name
    if (readable) {
      const mine: TextPart = { part, html: p.type === 'text/html', charset: p.parameters?.charset ?? '', encoding: p.encoding ?? '', size: p.size ?? 0 }
      if (mine.html) html ??= mine
      else text ??= mine
      return
    }
    if (p.type.startsWith('multipart/')) return
    // 嵌在网页信里的小图标不算附件
    if (p.type.startsWith('image/') && inside === 'multipart/related' && p.disposition !== 'attachment') return
    const usual = p.type === 'message/rfc822' ? t('file.mail') : p.type === 'text/calendar' ? t('file.event') : t('file.numbered', { n: files.length + 1 })
    // 字节数是编码后的；base64 每 4 个字节是 3 个，每 76 个字节还有一个换行
    files.push({ part, name: oneLine(name ?? '') || usual, size: Math.max(0, Math.round((p.size ?? 0) * (p.encoding?.toLowerCase() === 'base64' ? 0.75 * (76 / 78) : 1))) })
  }
  if (root) walk(root, '')
  return { text, html, files }
}

/** 嵌在信里的图片，网页代码里用 cid:编号 指过来。只认几种普通的图，不要 SVG：它能带脚本。 */
export function imagesOf(root: Structure | undefined): { part: string; cid: string; type: string; encoding: string; size: number }[] {
  const out: ReturnType<typeof imagesOf> = []
  const walk = (p: Structure) => {
    if (p.type === 'message/rfc822') return
    for (const c of p.childNodes ?? []) walk(c)
    const cid = p.id?.replace(/^<|>$/g, '')
    if (p.part && cid && /^image\/(png|jpe?g|gif|webp|bmp)$/.test(p.type)) out.push({ part: p.part, cid, type: p.type, encoding: p.encoding ?? '', size: p.size ?? 0 })
  }
  if (root) walk(root)
  return out.slice(0, 50)
}
