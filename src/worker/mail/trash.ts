// 人删信：只移到服务器的「已删除」，记住原来在哪，能移回去。没有彻底删除，AI 的命令也拿不到这里。
// 移之前先记一笔「正在移」。中途断网或被杀，说不准移没移成的，下次收完信再对一遍。
import type { Fail, Id, SavedAccount, Trashed } from '../../protocol.ts'
import { MailError, toFail } from '../fail.ts'
import { describeError, type Log } from '../log.ts'
import { people, type MailRow, type Store } from '../store.ts'
import { usesOf } from './folders.ts'
import type { Imap } from './lib.ts'
import type { Sessions } from './sessions.ts'
import { collect, searchUids } from './sync.ts'

const PAGE = 50
const MOST = 500
/** moving 正在移去「已删除」；in 在「已删除」；restoring 正在移回；back 移回去了。 */
type Row = {
  id: string; /** 「已发送」里同一封有两份时，跟着哪一封走。 */ main: string; account: string; state: 'moving' | 'in' | 'restoring' | 'back'
  folder: string; use: string; validity: string; uid: number
  box: string; boxValidity: string; /** 0 是没找到编号。 */ boxUid: number; /** 移过去以前那边的下一个编号，新来的不会比它小。 */ mark: number
  msgid: string; fromName: string; fromAddr: string; tos: string; subject: string; snippet: string; at: number; size: number
  /** 删的时候还攒着没交给 bot。 */
  waited: number; done: number
}
const COLUMNS = ['id', 'main', 'account', 'state', 'folder', 'use', 'validity', 'uid', 'box', 'boxValidity', 'boxUid', 'mark', 'msgid', 'fromName', 'fromAddr', 'tos', 'subject', 'snippet', 'at', 'size', 'waited', 'done'] as const
/** 有两份的只算一封。 */
const count = (rows: Row[]) => rows.filter((r) => r.main === r.id).length
const range = (uids: number[]) => [...uids].sort((a, b) => a - b).join(',')

export type Trash = ReturnType<typeof createTrash>
export function createTrash(d: { log: Log; store: Store; sessions: Sessions; account: (id: string) => SavedAccount | null; onChange: () => void; /** 移回去了，去收一次。 */ onBack: (account: string) => void }) {
  const { log, store, sessions } = d
  /** 正在移的邮箱，对账时先不碰。 */
  const busy = new Map<string, number>()
  const row = (id: string) => store.get<Row>('SELECT * FROM trash WHERE id=?', id)
  const put = (r: Row) => store.run(`INSERT OR REPLACE INTO trash(${COLUMNS.join(',')}) VALUES(${COLUMNS.map(() => '?').join(',')})`, ...COLUMNS.map((c) => r[c]))
  const drop = (rows: { id: string }[]) => store.together(() => { for (const r of rows) store.run('DELETE FROM trash WHERE id=?', r.id) })
  const mine = (id: string): SavedAccount => { const a = d.account(id); if (!a) throw new MailError('not-found', 'ACCOUNT', '没有这个邮箱'); return a }
  /** 两样都没有的服务器，移信要靠「清除所有打了删除标记的」，会把人在别处标过的信也彻底删掉，所以不做。 */
  const canMove = (x: Imap) => { if (!['MOVE', 'UIDPLUS', 'IMAP4rev2'].some((c) => x.capabilities.has(c))) throw new MailError('unsupported', 'NO_MOVE', '服务器不支持移动单独几封信') }

  /** 库把「连接断了」和「服务器说不行」都只回 false。断了的说不准移没移成，不能当成没移。 */
  const lostLink = (x: Imap) => { if (!x.usable) throw Object.assign(new Error('移信时连接断了'), { code: 'NoConnection' }) }
  const move = async (x: Imap, uids: number[], to: string) => {
    const r = await x.messageMove(range(uids), to, { uid: true })
    if (r) return r
    lostLink(x)
    // 没有 MOVE 的服务器是先复制、打删除标记、再清除。停在半路时标记要去掉，不然信在别处看像是删了
    if (!x.capabilities.has('MOVE') && !await x.messageFlagsRemove(range(uids), ['\\Deleted'], { uid: true })) log.warn('trash.flag_left', { count: uids.length, then: '删除标记没去掉，信还在原处' })
    throw new MailError('server', 'MOVE_REFUSED', '服务器不肯移动')
  }
  /** 在打开着的「已删除」里找这封：编号、寄信人、大小都要对得上。找不到是 0。 */
  const find = async (x: Imap, r: Row, from: number): Promise<number> => {
    const uids = (await searchUids(x, r.msgid ? { header: { 'message-id': r.msgid } } : { uid: `${from}:*` })).filter((u) => u >= from).slice(-MOST)
    if (uids.length === 0) return 0
    const same = (await collect(x.fetch(range(uids), { uid: true, envelope: true, size: true }, { uid: true })))
      .filter((m) => m.size === r.size && (m.envelope?.from?.[0]?.address ?? '').toLowerCase() === r.fromAddr && (m.envelope?.messageId ?? '').includes(r.msgid))
    return Math.max(0, ...same.map((m) => m.uid))
  }
  /** 移成了：记下在「已删除」里的编号，本机的列表里拿掉。 */
  const landed = async (x: Imap, rows: Row[], validity: string, uids?: Map<number, number>) => {
    let opened = false
    for (const r of rows) {
      let uid = uids?.get(r.uid) ?? 0
      if (!uid) {
        if (!opened) { await x.mailboxOpen(r.box, { readOnly: true }); opened = true }
        uid = await find(x, r, r.boxValidity === validity ? r.mark : 1)
      }
      if (!uid) log.warn('trash.not_found', { account: r.account, mail: r.id, then: '信移走了，但在「已删除」里没认出来，移回时再找一次' })
      put({ ...r, state: 'in', boxValidity: validity, boxUid: uid, done: Date.now() })
    }
    store.forget(rows.map((r) => r.id))
  }
  const during = async <T>(account: string, job: () => Promise<T>): Promise<T> => {
    busy.set(account, (busy.get(account) ?? 0) + 1)
    try { return await job() } finally { busy.set(account, busy.get(account)! - 1) }
  }

  const trashSome = async (account: SavedAccount, folder: string, validity: string, mails: MailRow[]): Promise<number> => sessions.run(account.id, 'view', '移到已删除', async (x) => {
    const box = usesOf(await x.list(), account.sentFolder).get('trash')
    if (!box) throw new MailError('unsupported', 'NO_TRASH', '没有找到「已删除」文件夹')
    canMove(x)
    const at = await x.status(box, { uidNext: true, uidValidity: true })
    if (!at) throw new MailError('server', 'STATUS_REFUSED', '服务器不肯说「已删除」的情况')
    const there = String(at.uidValidity ?? '')
    const src = await x.mailboxOpen(folder)
    if (String(src.uidValidity) !== validity) throw new MailError('not-found', 'UIDVALIDITY', '文件夹变过了')
    const has = new Set(await searchUids(x, { uid: range(mails.map((m) => m.uid)) }))
    const here = mails.filter((m) => has.has(m.uid))
    // 已经不在的：上一次断在半路、其实移成了的，接着认；别的是在别处删掉的
    const before = mails.filter((m) => !has.has(m.uid)).map((m) => row(m.id)).filter((r): r is Row => r?.state === 'moving')
    const already = mails.filter((m) => row(m.id)?.state === 'in').length // 同时点了两次，前一次已经移好
    const rows = here.map((m): Row => ({
      id: m.id, main: mails.find((o) => o.dup === 0 && o.out === 1 && m.dup === 1 && o.msgid === m.msgid)?.id ?? m.id, account: account.id, state: 'moving', folder, use: m.use, validity, uid: m.uid, box, boxValidity: there, boxUid: 0, mark: at.uidNext ?? 1,
      msgid: m.msgid, fromName: m.fromName, fromAddr: m.fromAddr, tos: m.tos, subject: m.subject, snippet: m.snippet, at: m.at, size: m.size,
      waited: store.get(`SELECT 1 FROM gate WHERE mail=? AND state='waiting'`, m.id) ? 1 : 0, done: Date.now()
    }))
    store.together(() => rows.forEach(put))
    let uids: Map<number, number> | undefined
    let still = new Set<number>()
    if (rows.length > 0) {
      try {
        const r = await move(x, rows.map((r) => r.uid), box)
        uids = r.uidMap
      } catch (e) {
        if (e instanceof MailError) drop(rows) // 服务器说了不行，信还在原处；连接断了的留着，下次对账
        throw e
      }
      still = new Set((await searchUids(x, { uid: range(rows.map((r) => r.uid)) })))
    }
    drop(rows.filter((r) => still.has(r.uid)))
    const moved = [...rows.filter((r) => !still.has(r.uid)), ...before]
    await landed(x, moved, there, uids)
    if (x.mailbox && !x.mailbox.readOnly) await x.mailboxOpen(folder, { readOnly: true })
    if (still.size > 0) throw new MailError('server', 'MOVE_SHORT', '服务器只移了一部分')
    if (moved.length + already === 0) { store.forget(mails.map((m) => m.id)); throw new MailError('not-found', 'MAIL_GONE', '服务器上已经没有这封信') }
    return count(moved)
  })

  const restoreSome = async (account: SavedAccount, given: Row[]): Promise<number> => sessions.run(account.id, 'view', '从已删除移回', async (x) => {
    const rows = given.map((r) => row(r.id)).filter((r): r is Row => r?.state === 'in' || r?.state === 'restoring')
    const first = rows[0]
    if (!first) return 0 // 同时点了两次，前一次已经移好
    const list = await x.list()
    const to = list.some((f) => f.path === first.folder) ? first.folder : usesOf(list, account.sentFolder).get(first.use as 'inbox' | 'sent')
    if (!to) throw new MailError('unsupported', 'NO_FOLDER', '原来的文件夹已经没有了')
    canMove(x)
    const box = await x.mailboxOpen(first.box)
    const validity = String(box.uidValidity)
    const known = rows.filter((r) => r.boxValidity === validity && r.boxUid > 0).map((r) => r.boxUid)
    const has = new Set(known.length > 0 ? await searchUids(x, { uid: range(known) }) : [])
    const here: Row[] = []
    const lost: Row[] = []
    for (const r of rows) {
      const uid = r.boxValidity === validity && has.has(r.boxUid) ? r.boxUid : await find(x, r, 1)
      if (uid) here.push({ ...r, state: 'restoring', boxValidity: validity, boxUid: uid })
      else lost.push(r)
    }
    // 正在移回时断过、现在「已删除」里没有了：就是移成了
    const before = lost.filter((r) => r.state === 'restoring')
    const gone = lost.filter((r) => r.state !== 'restoring')
    store.together(() => { here.forEach(put); for (const r of before) put({ ...r, state: 'back', done: Date.now() }) })
    if (gone.length > 0) { drop(gone); log.warn('trash.gone', { account: account.id, count: gone.length, because: '服务器的「已删除」里已经没有了，可能被清空过' }) }
    if (here.length > 0) {
      const back = (some: Row[], state: Row['state']) => store.together(() => { for (const r of some) put({ ...r, state, done: state === 'back' ? Date.now() : r.done }) })
      try {
        await move(x, here.map((r) => r.boxUid), to)
      } catch (e) {
        if (e instanceof MailError) back(here, 'in')
        throw e
      }
      const still = new Set(await searchUids(x, { uid: range(here.map((r) => r.boxUid)) }))
      back(here.filter((r) => !still.has(r.boxUid)), 'back')
      back(here.filter((r) => still.has(r.boxUid)), 'in')
      if (still.size > 0) throw new MailError('server', 'MOVE_SHORT', '服务器只移了一部分')
    }
    await x.mailboxOpen(first.box, { readOnly: true })
    if (here.length + before.length === 0) throw new MailError('not-found', 'TRASH_GONE', '「已删除」里已经没有这封信')
    return count([...here, ...before])
  })

  /** 说不准的对一遍账。 */
  const settle = async (account: SavedAccount): Promise<void> => {
    const rows = store.all<Row>(`SELECT * FROM trash WHERE account=? AND state IN ('moving','restoring')`, account.id)
    if (rows.length === 0 || (busy.get(account.id) ?? 0) > 0) return
    await sessions.run(account.id, 'view', '对一遍没移完的信', async (x) => {
      const out = rows.filter((r) => r.state === 'moving')
      for (const [folder, some] of Map.groupBy(out, (r) => r.folder)) {
        const src = await x.mailboxOpen(folder, { readOnly: true })
        const has = new Set(await searchUids(x, { uid: range(some.map((r) => r.uid)) }))
        const same = some.filter((r) => r.validity === String(src.uidValidity))
        drop(some.filter((r) => !same.includes(r) || has.has(r.uid))) // 还在原处：没移成
        const gone = same.filter((r) => !has.has(r.uid))
        if (gone.length > 0) { const at = await x.mailboxOpen(gone[0]!.box, { readOnly: true }); await landed(x, gone, String(at.uidValidity)) }
        log.info('trash.settled', { account: account.id, was: 'moving', moved: gone.length, not: some.length - gone.length })
      }
      for (const [box, some] of Map.groupBy(rows.filter((r) => r.state === 'restoring'), (r) => r.box)) {
        const validity = String((await x.mailboxOpen(box, { readOnly: true })).uidValidity)
        const sure = some.filter((r) => r.boxValidity === validity && r.boxUid > 0)
        const has = new Set(sure.length > 0 ? await searchUids(x, { uid: range(sure.map((r) => r.boxUid)) }) : [])
        // 「已删除」重建过的话，旧编号说明不了什么，要按信本身去找
        const now = new Map<Row, number>()
        for (const r of some) now.set(r, sure.includes(r) ? (has.has(r.boxUid) ? r.boxUid : 0) : await find(x, r, 1))
        store.together(() => { for (const [r, uid] of now) put(uid ? { ...r, state: 'in', boxValidity: validity, boxUid: uid } : { ...r, state: 'back' }) })
        const not = [...now.values()].filter((uid) => uid > 0).length
        log.info('trash.settled', { account: account.id, was: 'restoring', moved: some.length - not, not, rebuilt: some.length - sure.length })
      }
    })
    d.onChange()
  }

  /** 一次给得太多，一封都不动，说清楚。悄悄只做前面 500 封的话，调的人会以为全做了。 */
  const tooMany = (ids: Id[]) => { if (new Set(ids).size > MOST) throw new MailError('bad-input', 'TOO_MANY_IDS', `一次最多 ${MOST} 封，这次给了 ${new Set(ids).size}`) }

  /** 移到「已删除」，返回移了几封。 */
  const trash = async (ids: Id[]): Promise<number> => {
    tooMany(ids)
    const asked = [...new Set(ids)].map((id) => store.mail(id)).filter((m): m is MailRow => m !== null)
    if (asked.length === 0) throw new MailError('not-found', 'MAIL', '没有这封信')
    // 「已发送」里同一封有两份、界面只显示一份的：一起移，不然删完又冒出另一份
    const all = new Map(asked.map((m) => [m.id, m]))
    for (const m of asked) if (m.out === 1 && m.msgid) for (const o of store.all<MailRow>('SELECT * FROM mail WHERE account=? AND msgid=? AND out=1', m.account, m.msgid)) all.set(o.id, o)
    let done = 0
    for (const some of Map.groupBy([...all.values()], (m) => `${m.account}\n${m.folder}\n${m.validity}`).values()) {
      const { account, folder, validity } = some[0]!
      const started = Date.now()
      try {
        const n = await during(account, () => trashSome(mine(account), folder, validity, some))
        done += n
        log.info('trash.moved', { account, use: some[0]!.use, count: n, mails: some.slice(0, 20).map((m) => m.id), ms: Date.now() - started })
      } catch (e) {
        log.error('trash.failed', { account, use: some[0]!.use, count: some.length, ms: Date.now() - started, error: describeError(e) })
        throw e
      } finally {
        d.onChange()
      }
    }
    return done
  }

  return {
    trash,
    /**
     * 整组一起删，多少封都行，一批一批移。count 是人看到的封数：对不上说明刚来了新信，一封都不删，请人看过再说。
     * 半路没成的，回答已经移了哪些、为什么停。
     */
    async group(conversation: Id, seen?: number): Promise<{ ids: Id[]; rest: Fail | null }> {
      const ids = store.all<{ id: string }>('SELECT id FROM mail WHERE conv=? AND dup=0 ORDER BY at', conversation).map((m) => m.id)
      if (ids.length === 0) throw new MailError('not-found', 'CONVERSATION', '没有这个对话')
      if (seen !== undefined && seen !== ids.length) throw new MailError('bad-input', 'GROUP_CHANGED', '这组信刚变过')
      const landed = (some: Id[]) => some.filter((id) => row(id)?.state === 'in')
      for (let i = 0; i < ids.length; i += MOST) {
        try { await trash(ids.slice(i, i + MOST)) } catch (e) {
          const ok = landed(ids)
          if (ok.length === 0) throw e
          log.warn('trash.group_cut', { conversation, moved: ok.length, of: ids.length, error: describeError(e) })
          return { ids: ok, rest: toFail(e, 'imap') }
        }
      }
      return { ids: landed(ids), rest: null }
    },
    moved: (ids: Id[]) => ids.filter((id) => row(id)?.state === 'in'),
    count: () => store.get<{ n: number }>(`SELECT count(*) n FROM trash WHERE state='in' AND main=id`)!.n,
    /** 移回原来的文件夹，返回移了几封。 */
    async restore(ids: Id[]): Promise<number> {
      tooMany(ids)
      const rows = [...new Set(ids)].flatMap((id) => store.all<Row>(`SELECT * FROM trash WHERE main=? AND state IN ('in','restoring')`, id))
      if (rows.length === 0) throw new MailError('not-found', 'TRASH_GONE', '没有可以移回的信')
      let done = 0
      for (const some of Map.groupBy(rows, (r) => `${r.account}\n${r.box}\n${r.folder}`).values()) {
        const { account, use } = some[0]!
        const started = Date.now()
        try {
          const n = await during(account, () => restoreSome(mine(account), some))
          done += n
          log.info('trash.restored', { account, use, count: n, mails: some.slice(0, 20).map((r) => r.id), ms: Date.now() - started })
          if (n > 0) d.onBack(account)
        } catch (e) {
          log.error('trash.restore_failed', { account, use, count: some.length, ms: Date.now() - started, error: describeError(e) })
          throw e
        } finally {
          d.onChange()
        }
      }
      return done
    },
    list({ account, after }: { account?: Id; after?: string }): { items: Trashed[]; next: string | null } {
      const [at, id] = after?.split('|') ?? []
      const v: (string | number)[] = []
      const where = [`state='in'`, 'main=id']
      if (account) { where.push('account=?'); v.push(account) }
      if (at && id) { where.push('(done<? OR (done=? AND id<?))'); v.push(Number(at), Number(at), id) }
      const rows = store.all<Row>(`SELECT * FROM trash WHERE ${where.join(' AND ')} ORDER BY done DESC, id DESC LIMIT ${PAGE + 1}`, ...v)
      const last = rows[PAGE - 1]
      return {
        items: rows.slice(0, PAGE).map((r) => ({ id: r.id, account: r.account, box: r.use === 'sent' ? 'sent' : 'inbox', from: { name: r.fromName, addr: r.fromAddr }, to: people(r.tos), subject: r.subject, snippet: r.snippet, at: r.at, trashedAt: r.done })),
        next: rows.length > PAGE && last ? `${last.done}|${last.id}` : null
      }
    },
    /** 收完一次信以后调。 */
    settle(id: string): void {
      const account = d.account(id)
      if (account) settle(account).catch((e: unknown) => log.warn('trash.settle_failed', { account: id, then: '下次收完信再对', error: describeError(e) }))
    }
  }
}
