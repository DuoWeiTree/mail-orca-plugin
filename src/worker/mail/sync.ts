// 把一个文件夹里的新信取到本机：只取信头和约 200 字摘要。中途断了再来一次，不漏也不重。
import { giveBack } from '../memory.ts'
import type { SavedAccount } from '../../protocol.ts'
import { MailError } from '../fail.ts'
import { describeError, type Log } from '../log.ts'
import { idOf, type MailRow, type Store, type TextPart } from '../store.ts'
import { cleanText, oneLine, rawHeaders, toText, transfer } from './decode.ts'
import { htmlToText, splitQuoted } from './html.ts'
import type { Fetched, Imap } from './lib.ts'
import { partsOf } from './parts.ts'
import { signsOf } from '../handoff/filter.ts'
import { messageId, messageIds, person, persons, verifiedBy, withList, withPerson, type Belongs } from './people.ts'

export const DAY = 86_400_000
export const KEEP_DAYS = 90
export const KEEP_MAILS = 2000
const BATCH = 50
/** 每次核对最近这么多封的已读标记，顺便看有没有在别处删掉。 */
const RECHECK = 200
const HEADERS = ['subject', 'from', 'list-id', 'authentication-results', 'references', 'in-reply-to', 'auto-submitted', 'precedence', 'list-unsubscribe', 'return-path', 'x-spam-flag', 'received']
const SNIPPET = 200

/** 服务器拒绝搜索时库只给 false。当成「没有」的话，这批信就永远漏掉了，所以当出错，走重试。 */
export async function searchUids(x: Imap, query: Record<string, unknown>): Promise<number[]> {
  const got = await x.search(query, { uid: true })
  if (got === false) throw new MailError('server', 'SEARCH_REFUSED', '服务器拒绝了一次搜索')
  return got
}

export type SyncDeps = { store: Store; log: Log; now?: () => number }

export function rowOf(m: Fetched, account: SavedAccount, at: { folder: string; use: string; validity: string }, d: SyncDeps): { row: MailRow; part: TextPart | null } {
  const e = m.envelope ?? {}
  const raw = rawHeaders(m.headers)
  const from = person(e.from?.[0] ?? e.sender?.[0])
  const odd = raw.get('from')
  if (odd && !odd.plain) from.name = oneLine(odd.text.replace(/<[^<>]*>\s*$/, '').replace(/^"|"\s*$/g, '')).slice(0, 200)
  const subject = raw.get('subject')
  const tos = persons(e.to)
  const ccs = persons(e.cc)
  const reply = person(e.replyTo?.[0])
  // 只有「已发送」里的才算主人发的。发件人谁都能写成主人的地址，不能信
  const out = at.use === 'sent'
  const replies = messageId(e.inReplyTo ?? raw.get('in-reply-to')?.text)
  const refs = messageIds(raw.get('references')?.text).slice(-20)
  const parts = partsOf(m.bodyStructure)
  const part = parts.text ?? parts.html
  const belongs = belongsTo({ account: account.id, out, replies, from, first: tos[0] ?? ccs[0], list: raw.get('list-id')?.text ?? '' }, d.store)
  const when = new Date(m.internalDate ?? e.date ?? 0).getTime()
  // 寄信的人可以自己塞一条「核实过了」。收信服务器加的在它自己那条 Received 的上面，所以只认上面的；
  // Gmail 加在下面，但它每封都加、也总在最上面一条，单独放行
  const results = account.provider === 'gmail' || raw.aboveReceived.has('authentication-results') ? raw.get('authentication-results')?.text ?? '' : ''
  const row: MailRow = {
    id: idOf('m', account.id, at.folder, at.validity, m.uid), account: account.id, folder: at.folder, use: at.use, validity: at.validity, uid: m.uid,
    msgid: messageId(e.messageId), replies, refs: refs.join(' '), ...belongs, out: out ? 1 : 0, dup: 0,
    fromName: from.name, fromAddr: from.addr, replyTo: reply.addr && reply.addr !== from.addr ? JSON.stringify(reply) : '', tos: JSON.stringify(tos), ccs: JSON.stringify(ccs),
    subject: oneLine(subject && !subject.plain ? subject.text : e.subject ?? '').slice(0, 500), at: Number.isFinite(when) ? when : 0, unread: m.flags?.has('\\Seen') ? 0 : 1, snippet: '',
    part: part ? JSON.stringify([part, ...(parts.text && parts.html ? [parts.html] : [])]) : '', html: parts.html ? 1 : 0, files: JSON.stringify(parts.files), size: m.size ?? 0,
    verified: verifiedBy(results, from.addr, [account.imap.host, account.addr.split('@')[1] ?? '']), got: (d.now ?? Date.now)(),
    signs: signsOf((name) => raw.get(name)?.text ?? '', m.bodyStructure?.type ?? '')
  }
  return { row, part }
}

/** 收到的归发件人（邮件列表按列表归）；发出的归被回复那封所在的对话，新写的归第一个收件人。 */
function belongsTo(m: { account: string; out: boolean; replies: string; from: { name: string; addr: string }; first: { name: string; addr: string } | undefined; list: string }, store: Store): Belongs {
  if (!m.out) return withList(m.account, m.list) ?? withPerson(m.account, m.from)
  return repliedTo(store, m.account, m.replies) ?? withPerson(m.account, m.first ?? m.from)
}
const repliedTo = (store: Store, account: string, msgid: string) => (msgid ? store.get<Belongs>('SELECT conv, kind, who, whoAddr FROM mail WHERE account=? AND msgid=? ORDER BY out, dup LIMIT 1', account, msgid) : null)

/** 从文字那一段的开头做一句摘要。 */
export function snippetOf(raw: Buffer, part: TextPart): string {
  const s = toText(transfer(raw, part.encoding), part.charset, raw.length < part.size)
  const { text } = cleanText(part.html ? htmlToText(s).text : s)
  return oneLine(splitQuoted(text).text).slice(0, SNIPPET).toWellFormed()
}
const rangeOf = (uids: number[]) => uids.join(',')
export const collect = async <T>(list: AsyncIterable<T>): Promise<T[]> => { const out: T[] = []; for await (const x of list) out.push(x); return out }

/** 取这些信的信头和摘要，存进本机库。新的在前。 */
export async function takeHeaders(x: Imap, account: SavedAccount, at: { folder: string; use: string; validity: string }, uids: number[], d: SyncDeps, /** 补取以前没取到的：这次还取不到也不算出错。 */ late = false): Promise<string[]> {
  const ids: string[] = []
  const newest = [...uids].sort((a, b) => b - a)
  for (let i = 0; i < newest.length; i += BATCH) {
    const got = await collect(x.fetch(rangeOf(newest.slice(i, i + BATCH)), { uid: true, flags: true, envelope: true, internalDate: true, size: true, bodyStructure: true, headers: HEADERS }, { uid: true }))
    d.store.must(account.id)
    if (!late) {
      const lost = await confirmGone(x, newest.slice(i, i + BATCH).filter((u) => !got.some((m) => m.uid === u)), { ...at, account: account.id, what: '取信头' }, d)
      d.store.must(account.id)
      for (const uid of lost) d.store.run('INSERT OR IGNORE INTO missing VALUES(?,?,?,?,?,0,0,1)', account.id, at.folder, at.validity, uid, (d.now ?? Date.now)())
    }
    const rows = new Map(got.filter((m) => m.uid).map((m) => [m.uid, rowOf(m, account, at, d)]))
    // 文字在同一段的一起取，少来回几趟
    const groups = new Map<string, number[]>()
    for (const [uid, { part }] of rows) if (part) { const k = `${part.part} ${part.html ? 8192 : 1536}`; groups.set(k, [...(groups.get(k) ?? []), uid]) }
    for (const [k, some] of groups) {
      const [key = '1', max] = k.split(' ')
      for (const m of await collect(x.fetch(rangeOf(some), { uid: true, bodyParts: [{ key, start: 0, maxLength: Number(max) }] }, { uid: true }))) {
        const mine = rows.get(m.uid)
        const raw = m.bodyParts?.get(key)
        if (mine?.part && raw) mine.row.snippet = snippetOf(raw, mine.part)
      }
    }
    d.store.put([...rows.values()].map((r) => r.row))
    ids.push(...[...rows.values()].map((r) => r.row.id))
  }
  // 自己接着自己回的：前一封可能和后一封同一批才到，全到齐了再从早到晚归一遍
  d.store.together(() => {
    for (const m of ids.map((id) => d.store.mail(id)).filter((r): r is MailRow => r?.out === 1 && r.replies !== '').sort((a, b) => a.at - b.at)) {
      const b = repliedTo(d.store, account.id, m.replies)
      if (b && b.conv !== m.conv) d.store.run('UPDATE mail SET conv=?, kind=?, who=?, whoAddr=? WHERE id=?', b.conv, b.kind, b.who, b.whoAddr, m.id)
    }
  })
  return ids
}

/** 每个文件夹连着几次缺同样的几封。 */
const short = new Map<string, { uids: string; times: number }>()
const GIVE_UP = 3
/**
 * 要了却没给的：真的不在了才算数。服务器说还在，就是这次没给全，当出错，不推进也不删。
 * 连着几次都缺同样的几封：先记下来跳过，不然后面的新信永远收不到。记下的以后每次收信再试（见 retryMissing），界面会说有几封没取到。返回还在、但取不到的。 */
async function confirmGone(x: Imap, uids: number[], about: { account: string; use: string; what: string }, { log }: SyncDeps): Promise<Set<number>> {
  const key = `${about.account} ${about.use} ${about.what}`
  if (uids.length === 0) { short.delete(key); return new Set() }
  const still = (await searchUids(x, { uid: rangeOf(uids) })).filter((u) => uids.includes(u))
  log.warn('sync.short_answer', { account: about.account, use: about.use, what: about.what, missing: uids.length, still: still.length, then: still.length > 0 ? '服务器没给全，不推进、不删，再来一次' : '确实已经不在了' })
  if (still.length === 0) { short.delete(key); return new Set() }
  const had = short.get(key)
  const times = had?.uids === rangeOf(still) ? had.times + 1 : 1
  short.set(key, { uids: rangeOf(still), times })
  if (times < GIVE_UP) throw new MailError('server', 'FETCH_SHORT', '服务器没有把要的都给全')
  log.error('sync.gave_up', { account: about.account, use: about.use, what: about.what, uids: still.slice(0, 20), times, then: '先跳过，接着收后面的；以后收信时再试' })
  return new Set(still)
}

/** 头几次每次收信都试，还不行就越隔越久，最久一小时：有的坏信会让服务器断开连接，不能每次都去碰。 */
const EAGER = 3
const againAfter = (tries: number) => (tries < EAGER ? 0 : Math.min(2 ** (tries - EAGER) * 60_000, 3_600_000))
/** 以前没取到的，再试一次。返回这次补到的。 */
async function retryMissing(x: Imap, account: SavedAccount, at: { folder: string; use: string; validity: string }, d: SyncDeps): Promise<string[]> {
  const { store, log } = d
  const now = (d.now ?? Date.now)()
  const rows = store.all<{ uid: number; tries: number; tried: number }>('SELECT uid, tries, tried FROM missing WHERE account=? AND folder=? AND validity=? ORDER BY tries, uid', account.id, at.folder, at.validity).filter((r) => r.tried + againAfter(r.tries) <= now).slice(0, BATCH)
  if (rows.length === 0) return []
  const uids = rows.map((r) => r.uid)
  const started = Date.now()
  store.run(`UPDATE missing SET tries=tries+1, tried=? WHERE account=? AND folder=? AND uid IN (${uids.join(',')})`, now, account.id, at.folder) // 先记再试：试的时候断了线，也算试过
  const still = (await searchUids(x, { uid: rangeOf(uids) })).filter((u) => uids.includes(u))
  const gone = uids.filter((u) => !still.includes(u))
  if (gone.length > 0) store.run(`DELETE FROM missing WHERE account=? AND folder=? AND uid IN (${gone.join(',')})`, account.id, at.folder)
  const got = still.length > 0 ? await takeHeaders(x, account, at, still, d, true) : []
  log[got.length + gone.length === uids.length ? 'info' : 'warn']('sync.missing_retried', { account: account.id, use: at.use, tried: uids.length, got: got.length, gone: gone.length, tries: rows.at(-1)!.tries + 1, ms: Date.now() - started })
  return got
}

export async function syncFolder(x: Imap, account: SavedAccount, folder: string, use: string, d: SyncDeps): Promise<{ fresh: string[]; changed: number; gone: number }> {
  const { store, log } = d
  const now = (d.now ?? Date.now)()
  const started = Date.now()
  const box = await x.mailboxOpen(folder, { readOnly: true })
  store.must(account.id)
  const validity = String(box.uidValidity)
  let had = store.folder(account.id, folder)
  if (had && had.validity !== validity) {
    log.warn('sync.validity_changed', { account: account.id, use, was: had.validity, now: validity, then: '本机缓存作废，重新取' })
    store.dropFolder(account.id, folder)
    had = null
  }
  const first = !had?.ready
  const last = had?.last ?? 0
  let uids: number[] = []
  if (box.exists > 0) {
    // 没有新信时服务器会把最后一封再给一遍，所以要自己再筛
    if (first) uids = await searchUids(x, { since: new Date(now - KEEP_DAYS * DAY) })
    else if (!box.uidNext || box.uidNext - 1 > last) uids = (await searchUids(x, { uid: `${last + 1}:*` })).filter((u) => u > last)
  }
  uids.sort((a, b) => a - b)
  if (uids.length > KEEP_MAILS) { log.info('sync.too_many', { account: account.id, use, found: uids.length, take: KEEP_MAILS }); uids = uids.slice(-KEEP_MAILS) }
  const top = Math.max(last, (box.uidNext || 1) - 1, uids.at(-1) ?? 0)
  const have = new Set(store.all<{ uid: number }>('SELECT uid FROM mail WHERE account=? AND folder=? AND validity=?', account.id, folder, validity).map((r) => r.uid))
  if (!had) store.putFolder({ account: account.id, path: folder, use, validity, last: 0, modseq: '', ready: 0 })
  const fresh = await takeHeaders(x, account, { folder, use, validity }, uids.filter((u) => !have.has(u)), d)

  // 别处标的已读、别处删掉的
  let changed = 0
  const mark = (m: Fetched) => { if (m.uid && m.flags) changed += store.run('UPDATE mail SET unread=? WHERE id=? AND unread<>?', m.flags.has('\\Seen') ? 0 : 1, idOf('m', account.id, folder, validity, m.uid), m.flags.has('\\Seen') ? 0 : 1) }
  const modseq = String(box.highestModseq ?? '')
  if (had?.modseq && modseq && had.modseq !== modseq) for (const m of await collect(x.fetch('1:*', { uid: true, flags: true }, { uid: true, changedSince: BigInt(had.modseq) }))) mark(m)
  const recent = store.all<{ id: string; uid: number }>('SELECT id, uid FROM mail WHERE account=? AND folder=? ORDER BY uid DESC LIMIT ?', account.id, folder, RECHECK).filter((r) => have.has(r.uid))
  let gone: string[] = []
  if (box.exists === 0) gone = store.all<{ id: string }>('SELECT id FROM mail WHERE account=? AND folder=?', account.id, folder).map((r) => r.id)
  else if (recent.length > 0) {
    const there = new Set<number>()
    for (const m of await collect(x.fetch(rangeOf(recent.map((r) => r.uid).sort((a, b) => a - b)), { uid: true, flags: true }, { uid: true }))) { there.add(m.uid); mark(m) }
    const lost = recent.filter((r) => !there.has(r.uid))
    const still = await confirmGone(x, lost.map((r) => r.uid), { account: account.id, use, what: '核对标记' }, d)
    gone = lost.filter((r) => !still.has(r.uid)).map((r) => r.id)
  }
  if (gone.length > 0) store.forget(gone)
  store.putFolder({ account: account.id, path: folder, use, validity, last: top, modseq, ready: 1 }) // 最后才记「取到哪了」：中途断了下次会补
  fresh.push(...await retryMissing(x, account, { folder, use, validity }, d))
  if (first || fresh.length >= 2 * BATCH) giveBack(store) // 一下子收了很多，约省 7 MB【实测】
  log.info('sync.folder', { account: account.id, use, first, fresh: fresh.length, changed, gone: gone.length, exists: box.exists, ms: Date.now() - started })
  return { fresh, changed, gone: gone.length }
}

/** 清掉过期的，超过上限先清最久没看的正文。只清本机，不动服务器。 */
export function tidyStore({ store, log, now: clock }: SyncDeps, limit = 300 * 1024 * 1024): void {
  try {
    const now = (clock ?? Date.now)()
    // 还攒着没交给 bot 的先不清：清掉就再也交不出去了，而且没人知道
    const KEPT = `id NOT IN (SELECT mail FROM gate WHERE state IN ('waiting','sending'))`
    const old = store.all<{ id: string }>(`SELECT id FROM mail WHERE at<? AND got<? AND ${KEPT}`, now - KEEP_DAYS * DAY, now - DAY).map((r) => r.id)
    for (const f of store.all<{ account: string; folder: string; n: number }>('SELECT account, folder, count(*) n FROM mail GROUP BY account, folder HAVING n>?', KEEP_MAILS))
      old.push(...store.all<{ id: string }>('SELECT id FROM (SELECT id, uid FROM mail WHERE account=? AND folder=? ORDER BY uid LIMIT ?) WHERE ' + KEPT, f.account, f.folder, f.n - KEEP_MAILS).map((r) => r.id))
    if (old.length > 0) store.forget(old)
    let bodies = store.run('DELETE FROM body WHERE used<?', now - 30 * DAY)
    const sent = store.run(`DELETE FROM sent WHERE at<? AND copy<>'pending'`, now - KEEP_DAYS * DAY)
    const gate = store.run(`DELETE FROM gate WHERE at<? AND since<? AND state IN ('blocked','sent')`, now - KEEP_DAYS * DAY, now - KEEP_DAYS * DAY)
    store.run('DELETE FROM trash WHERE done<?', now - KEEP_DAYS * DAY)
    store.run('DELETE FROM missing WHERE since<?', now - KEEP_DAYS * DAY)
    store.run('DELETE FROM batch WHERE at<?', now - KEEP_DAYS * DAY)
    store.shrink()
    for (let n = 1; store.size() > limit && n > 0;) { n = store.run('DELETE FROM body WHERE mail IN (SELECT mail FROM body ORDER BY used LIMIT 200)'); bodies += n; store.shrink() }
    let cut = 0
    for (let n = 1; store.size() > limit && n > 0;) { n = store.forget(store.all<{ id: string }>('SELECT id FROM mail ORDER BY at LIMIT 500').map((r) => r.id)); cut += n; store.shrink() }
    if (old.length + bodies + sent + cut + gate > 0) log.info('store.tidied', { mails: old.length, bodies, sent, gate, overLimit: cut, bytes: store.size() })
  } catch (e) {
    log.error('store.tidy_failed', { error: describeError(e) })
  }
}
