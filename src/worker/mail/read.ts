// 看信：正文要看的时候才取，取过的留在本机。只取文字那一段，附件一个字节也不取。
import type { Conversation, Fail, Mail, Person } from '../../protocol.ts'
import { MailError, toFail } from '../fail.ts'
import { describeError, type Log } from '../log.ts'
import { filesOf, people, type BodyRow, type MailRow, type Store, type TextPart } from '../store.ts'
import { cleanText, oneLine, toText, transfer } from './decode.ts'
import { imagesOf } from './parts.ts'
import { htmlToText, splitQuoted } from './html.ts'
import type { Imap } from './lib.ts'
import type { Sessions } from './sessions.ts'
import { collect } from './sync.ts'

/** 本机每封最多存这么多字节的文字。 */
const KEEP = 256 * 1024
/** 一页对话里每封最多给这么多字，看全文另取。 */
const SHOWN = 20_000
const FULL = 600 * 1024
const PAGE = 50
const MAILS = 20
const ANSWER = 900_000
/** 看原样时，网页代码最多取这么多；嵌在信里的图片合计最多这么多（都是编码后的字节）。 */
const HTML_MAX = 2 * 1024 * 1024
const IMAGES_MAX = 6 * 1024 * 1024

type Body = Omit<BodyRow, 'mail' | 'used'>
const cutBytes = (s: string, max: number) => (Buffer.byteLength(s) <= max ? s : Buffer.from(s).subarray(0, max).toString('utf8').replace(/\ufffd$/, ''))

export function bodyOf(raw: Buffer, part: TextPart, max: number): Body & { rough: boolean } {
  const s = toText(transfer(raw, part.encoding), part.charset, raw.length < part.size)
  const h = part.html ? htmlToText(s) : { ...splitQuoted(cleanText(s).text), hidden: false, rough: false }
  const main = cleanText(h.text)
  const quoted = h.quoted === null ? null : cleanText(h.quoted).text
  // 整封都是引用（比如只转了一句）：当正文给
  const text = main.text || quoted || ''
  const cut = cutBytes(text, max)
  return { text: cut, quoted: main.text && quoted ? cutBytes(quoted, max / 4) : null, hidden: h.hidden || main.disguised || cleanText(s).disguised ? 1 : 0, more: cut.length < text.length || raw.length < part.size ? 1 : 0, rough: h.rough }
}

const like = (s: string) => `%${s.replace(/[\\%_]/g, '\\$&')}%`

export type Filter = { account?: string; box: 'inbox' | 'sent'; q?: string; unread?: boolean; hasFile?: boolean; aiDraft?: boolean; from?: string; since?: number; after?: string; only?: string[] }
export type Reader = ReturnType<typeof createReader>
export function createReader(d: { log: Log; store: Store; sessions: Sessions }) {
  const { log, store, sessions } = d

  const fetchBody = async (x: Imap, m: MailRow, max: number): Promise<Body> => {
    const parts = m.part ? (JSON.parse(m.part) as TextPart[]) : []
    if (parts.length === 0) return { text: '', quoted: null, hidden: 0, more: 0 }
    let best: Body | null = null
    for (const part of parts) { // 有的信纯文字那段是空的，再看网页那段
      const limit = Math.ceil(max * (part.html ? 4 : 1.4))
      const [got] = await collect(x.fetch(String(m.uid), { uid: true, bodyParts: [{ key: part.part, start: 0, maxLength: limit }] }, { uid: true }))
      const raw = got?.bodyParts?.get(part.part)
      if (!raw) throw new MailError('not-found', 'MAIL_GONE', '服务器上已经没有这封信')
      const { rough, ...body } = bodyOf(raw, part, max)
      if (rough) log.warn('mail.style_rough', { mail: m.id, bytes: raw.length, then: '样式太绕，没比完，隐藏的字可能没认全' })
      best = body
      if (best.text) break
    }
    return best!
  }
  /** 保证这些信的正文在本机。取不到的不抛错，返回每封的原因。 */
  const ensure = async (rows: MailRow[]): Promise<Map<string, Fail>> => {
    const fails = new Map<string, Fail>()
    const need = rows.filter((m) => { if (!store.body(m.id)) return true; store.run('UPDATE body SET used=? WHERE mail=?', Date.now(), m.id); return false })
    if (need.length === 0) return fails
    const started = Date.now()
    const account = need[0]!.account
    try {
      await sessions.run(account, 'view', '取正文', async (x) => {
        let at = '' // 每次都重新打开：连接一直留着的话，服务器还没告诉它刚到的信
        for (const m of need.sort((a, b) => a.folder.localeCompare(b.folder))) {
          if (store.body(m.id)) continue // 重来一次时，已经取到的不再取
          if (at !== m.folder) { await x.mailboxOpen(m.folder, { readOnly: true }); at = m.folder }
          if (x.mailbox && String(x.mailbox.uidValidity) !== m.validity) { fails.set(m.id, { kind: 'not-found', side: 'imap', code: 'UIDVALIDITY' }); continue }
          try {
            const b = await fetchBody(x, m, KEEP)
            store.putBody({ mail: m.id, ...b, used: Date.now() })
            if (!m.snippet && b.text) store.run('UPDATE mail SET snippet=? WHERE id=?', oneLine(b.text).slice(0, 200), m.id)
          } catch (e) {
            if (!(e instanceof MailError)) throw e
            fails.set(m.id, toFail(e, 'imap'))
          }
        }
      })
    } catch (e) {
      const fail = toFail(e, 'imap')
      log.error('body.failed', { account, count: need.length, ms: Date.now() - started, kind: fail.kind, code: fail.code, then: '先给摘要', error: describeError(e) })
      for (const m of need) if (!store.body(m.id)) fails.set(m.id, fail)
      return fails
    }
    log.info('body.fetched', { account, count: need.length, missing: fails.size, ms: Date.now() - started })
    return fails
  }
  const show = (m: MailRow, body: Body | null, fail: Fail | null, max: number): Mail => {
    const text = body ? body.text : m.snippet
    const cut = text.slice(0, max).toWellFormed()
    return {
      id: m.id, account: m.account, conversation: m.conv, out: m.out === 1, from: { name: m.fromName, addr: m.fromAddr }, replyTo: m.replyTo ? (JSON.parse(m.replyTo) as Person) : null,
      to: people(m.tos), cc: people(m.ccs), subject: m.subject, at: m.at, unread: m.unread === 1, text: cut, more: cut.length < text.length || body === null || body.more === 1,
      quoted: body?.quoted?.slice(0, max) ?? null, hidden: body?.hidden === 1, verified: m.verified as Mail['verified'], hasHtml: m.html === 1, files: filesOf(m.files), fail
    }
  }
  const get = (id: string): MailRow => { const m = store.mail(id); if (!m) throw new MailError('not-found', 'MAIL', '没有这封信'); return m }

  const conversations = (f: Filter): { items: Conversation[]; next: string | null } => {
    const v: (string | number)[] = []
    const where = ['m.dup=0']
    const having = [f.only ? '1' : f.box === 'sent' ? 'sum(m.out)>0' : `sum(m.use='inbox')>0`]
    if (f.account) { where.push('m.account=?'); v.push(f.account) }
    if (f.only) { where.push(`m.conv IN (SELECT conv FROM mail WHERE id IN (${f.only.map(() => '?').join(',')}))`); v.push(...f.only) }
    const when = f.box === 'sent' ? 'max(CASE WHEN m.out=1 THEN m.at END)' : 'max(m.at)'
    if (f.q?.trim()) for (const word of f.q.trim().split(/\s+/).slice(0, 5)) {
      having.push(`sum(${['m.subject', 'm.snippet', 'm.fromName', 'm.fromAddr', 'm.tos', 'm.ccs', 'm.files', 'm.who', `coalesce(b.text,'')`].map((c) => `${c} LIKE ? ESCAPE '\\'`).join(' OR ')})>0`)
      v.push(...Array(9).fill(like(word)))
    }
    if (f.unread) having.push(`sum(m.unread AND m.use='inbox')>0`)
    if (f.hasFile) having.push(`sum(m.files<>'[]')>0`)
    if (f.aiDraft) having.push(`m.conv IN (SELECT conv FROM draft WHERE ai<>'')`)
    if (f.from?.trim()) { having.push(`sum(m.out=0 AND (m.fromName LIKE ? ESCAPE '\\' OR m.fromAddr LIKE ? ESCAPE '\\'))>0`); v.push(like(f.from.trim()), like(f.from.trim())) }
    if (f.since) { having.push(`${when}>=?`); v.push(f.since) }
    const [at, conv] = f.after?.split('|') ?? []
    if (at && conv) { having.push(`(${when}<? OR (${when}=? AND m.conv<?))`); v.push(Number(at), Number(at), conv) }
    const rows = store.all<{ conv: string; account: string; n: number; unread: number; at: number; files: number }>(`SELECT m.conv, m.account, count(*) n, sum(m.unread AND m.use='inbox') unread, ${when} at, sum(m.files<>'[]') files FROM mail m ${f.q?.trim() ? 'LEFT JOIN body b ON b.mail=m.id' : ''} WHERE ${where.join(' AND ')} GROUP BY m.conv HAVING ${having.join(' AND ')} ORDER BY at DESC, m.conv DESC LIMIT ${PAGE + 1}`, ...v)
    const items = rows.slice(0, PAGE).map((r): Conversation => {
      const m = store.get<MailRow>(`SELECT * FROM mail WHERE conv=? AND dup=0 ${f.box === 'sent' ? 'AND out=1' : ''} ORDER BY at DESC, id LIMIT 1`, r.conv)!
      const named = store.get<{ who: string }>(`SELECT who FROM mail WHERE conv=? AND who<>'' ORDER BY out, at DESC LIMIT 1`, r.conv)
      return { id: r.conv, account: r.account, who: { name: named?.who ?? '', addr: m.whoAddr }, kind: m.kind, count: r.n, unread: r.unread, at: r.at, subject: m.subject, snippet: m.snippet, hasFile: r.files > 0, aiDraft: store.get<{ id: string }>(`SELECT id FROM draft WHERE conv=? AND ai<>'' ORDER BY at DESC LIMIT 1`, r.conv)?.id ?? null }
    })
    const last = rows[PAGE - 1]
    return { items, next: rows.length > PAGE && last ? `${last.at}|${last.conv}` : null }
  }

  return {
    get, ensure, show, conversations,
    /** 一页对话，从早到晚；连不上时给摘要并说明原因。 */
    async conversation(id: string, before?: string, count = MAILS): Promise<{ items: Mail[]; next: string | null; count: number }> {
      const [at, mail] = before?.split('|') ?? []
      const rows = store.all<MailRow>(`SELECT * FROM mail WHERE conv=? AND dup=0 ${at && mail ? 'AND (at<? OR (at=? AND id<?))' : ''} ORDER BY at DESC, id DESC LIMIT ?`, id, ...(at && mail ? [Number(at), Number(at), mail] : []), count + 1)
      if (rows.length === 0 && !before) throw new MailError('not-found', 'CONVERSATION', '没有这个对话')
      const page = rows.slice(0, count)
      const fails = page.length > 0 ? await ensure([...page]) : new Map<string, Fail>()
      let items = page.map((m) => show(m, store.body(m.id), fails.get(m.id) ?? null, SHOWN))
      let taken = page
      // 单次回答最多 1 MB：放不下就少给几封
      while (items.length > 1 && Buffer.byteLength(JSON.stringify(items)) > ANSWER) { items = items.slice(0, Math.ceil(items.length / 2)); taken = taken.slice(0, items.length) }
      const last = taken.at(-1)
      const all = store.get<{ n: number }>('SELECT count(*) n FROM mail WHERE conv=? AND dup=0', id)?.n ?? 0
      return { items: items.reverse(), count: all, next: last && (rows.length > count || taken.length < page.length) ? `${last.at}|${last.id}` : null }
    },
    async full(id: string): Promise<Mail> {
      const m = get(id)
      const fails = await ensure([m])
      const kept = store.body(id)
      if (!kept?.more) return show(m, kept, fails.get(id) ?? null, FULL)
      const body = await sessions.run(m.account, 'view', '取全文', async (x) => { await x.mailboxOpen(m.folder, { readOnly: true }); return fetchBody(x, m, FULL) })
      return show(m, body, null, FULL)
    },
    /**
     * 信里原来的网页代码，和它嵌在信里的图片。每次现取，不存本机；收拾干净和隔离由网页那边做。
     * 图片按 cid 对应，太大的不取，页面上就空着。
     */
    async html(id: string): Promise<{ html: string; images: Record<string, string>; cut: boolean }> {
      const m = get(id)
      const part = m.part ? (JSON.parse(m.part) as TextPart[]).find((p) => p.html) : undefined
      if (!part) throw new MailError('not-found', 'HTML', '这封信没有网页样子')
      const started = Date.now()
      const got = await sessions.run(m.account, 'view', '取原样', async (x) => {
        const box = await x.mailboxOpen(m.folder, { readOnly: true })
        if (String(box.uidValidity) !== m.validity) throw new MailError('not-found', 'UIDVALIDITY', '文件夹变过了')
        const [a] = await collect(x.fetch(String(m.uid), { uid: true, bodyStructure: true, bodyParts: [{ key: part.part, start: 0, maxLength: HTML_MAX }] }, { uid: true }))
        const raw = a?.bodyParts?.get(part.part)
        if (!raw) throw new MailError('not-found', 'MAIL_GONE', '服务器上已经没有这封信')
        const html = toText(transfer(raw, part.encoding), part.charset, raw.length < part.size)
        const images: Record<string, string> = {}
        let room = IMAGES_MAX
        let left = 0
        for (const p of imagesOf(a.bodyStructure)) {
          if (!html.includes(p.cid)) continue
          if (p.size > room) { left++; continue }
          const [b] = await collect(x.fetch(String(m.uid), { uid: true, bodyParts: [{ key: p.part, start: 0, maxLength: IMAGES_MAX }] }, { uid: true }))
          const data = b?.bodyParts?.get(p.part)
          if (!data || data.length > room) { left++; continue }
          room -= data.length
          images[p.cid] = `data:${p.type};base64,${transfer(data, p.encoding).toString('base64')}`
        }
        return { html, images, cut: raw.length < part.size, left }
      })
      log.info('mail.html', { mail: id, bytes: got.html.length, images: Object.keys(got.images).length, imagesLeft: got.left, cut: got.cut, ms: Date.now() - started })
      return { html: got.html, images: got.images, cut: got.cut }
    },
    /** 先改服务器上的，成了再改本机的。 */
    async seen(ids: string[], seen: boolean): Promise<number> {
      const rows = [...new Set(ids)].slice(0, 500).map((id) => store.mail(id)).filter((m): m is MailRow => m !== null && (m.unread === 1) === seen)
      let done = 0
      for (const [key, some] of Map.groupBy(rows, (m) => `${m.account}\n${m.folder}\n${m.validity}`)) {
        const [account = '', folder = '', validity] = key.split('\n')
        await sessions.run(account, 'view', seen ? '标已读' : '标未读', async (x) => {
          const box = await x.mailboxOpen(folder)
          if (String(box.uidValidity) !== validity) throw new MailError('not-found', 'UIDVALIDITY', '文件夹变过了')
          const range = some.map((m) => m.uid).join(',')
          const ok = await (seen ? x.messageFlagsAdd(range, ['\\Seen'], { uid: true }) : x.messageFlagsRemove(range, ['\\Seen'], { uid: true }))
          if (!ok) throw new MailError('server', 'STORE_REFUSED', '服务器不肯改已读标记')
          await x.mailboxOpen(folder, { readOnly: true })
        })
        store.together(() => { for (const m of some) store.run('UPDATE mail SET unread=? WHERE id=?', seen ? 0 : 1, m.id) })
        done += some.length
      }
      return done
    }
  }
}
