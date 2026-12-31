// 哪些新信要交给 bot：记住从哪一封开始算、每封判成什么、还没交的攒着。全在本机库里，中途杀掉进程也不漏。
import { MailError } from '../fail.ts'
import type { Blocked, BlockedWhy, Settings } from '../../protocol.ts'
import type { Log } from '../log.ts'
import { wroteTo } from '../mail/people.ts'
import type { MailRow, Store } from '../store.ts'
import { reason } from '../../ui/lang.js'
import { canAllow, judge, plain, type Verdict } from './filter.ts'

/** blocked 没交；waiting 攒着；sending 正在交；sent 交到了。 */
export type GateRow = {
  mail: string; account: string; msgid: string; name: string; addr: string; subject: string; at: number
  state: 'blocked' | 'waiting' | 'sending' | 'sent'; why: BlockedWhy | ''; detail: string
  /** 什么时候开始攒的。 */
  since: number
  /** 人点了「交给 bot」：不再过滤，也不等。 */
  passed: number
  /** 这个人来得太多，压过一阵。 */
  held: number
  /** 上次交到一半断了，说不准交到没有。 */
  again: number
  batch: string | null
  /** 去掉加号后缀的地址，算「同一个人」用。 */
  who: string
  /** 往来过。 */
  known: number
}
type WatchRow = { account: string; validity: string | null; uid: number; since: number }
const PAGE = 50

export type Gate = ReturnType<typeof createGate>
export function createGate(d: { log: Log; store: Store; settings: () => Settings; accounts: () => { id: string; addr: string; login: string }[] }) {
  const { log, store } = d

  /**
   * 主人用收到这封信的邮箱给 TA 发过信。信里写着「在回主人的哪一封」不算数：收到过主人任何一封信的人都抄得到那个编号。
   * 真在回主人的人，本来就在主人那封信的收件人里，这一条已经认得。
   */
  /** 核实结果明说「没通过」的，多半是冒用熟人的地址，按陌生人办。「不知道」照旧，不少邮箱根本不写核实结果。 */
  const known = (m: Pick<MailRow, 'account' | 'fromAddr' | 'verified'>): boolean => m.verified !== 'no' && wroteTo(store, m.account, m.fromAddr)

  const put = (m: MailRow, state: GateRow['state'], v: Verdict | null, passed: number, tied = known(m)) => store.run(
    'INSERT OR REPLACE INTO gate(mail,account,msgid,name,addr,subject,at,state,why,detail,since,passed,held,again,batch,who,known) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,0,NULL,?,?)',
    m.id, m.account, m.msgid, m.fromName, m.fromAddr, m.subject, m.at, state, v?.why ?? '', v?.detail ?? '', Date.now(), passed, plain(m.fromAddr), tied ? 1 : 0
  )
  const block = (ids: string[], v: Verdict) => { for (const id of ids) store.run(`UPDATE gate SET state='blocked', why=?, detail=?, batch=NULL WHERE mail=?`, v.why, v.detail, id) }

  /** 以前没取到、现在补到了的，不用再记。 */
  const found = (account: string) => store.run('DELETE FROM missing WHERE account=? AND EXISTS (SELECT 1 FROM mail m WHERE m.account=missing.account AND m.folder=missing.folder AND m.validity=missing.validity AND m.uid=missing.uid)', account)

  return {
    known,
    block,
    armed: (account: string) => store.get('SELECT 1 FROM watch WHERE account=?', account) !== null,
    /** 从现在起，这些邮箱的新信要看一遍；不在里面的不再看。已经在看的接着看，不重新算起。 */
    arm(accounts: string[]) {
      store.together(() => {
        for (const { account } of store.all<WatchRow>('SELECT * FROM watch')) if (!accounts.includes(account)) store.run('DELETE FROM watch WHERE account=?', account)
        for (const a of accounts) if (store.run('INSERT OR IGNORE INTO watch VALUES(?,NULL,0,?)', a, Date.now()) > 0) { store.run('UPDATE missing SET late=0 WHERE account=?', a); log.info('gate.armed', { account: a, from: '从现在起的新信' }) } // 以前就没取到的，补到了也不算新信
      })
    },
    /** 不交了：攒着的标成「切回静默，没交」，信都还在收件箱。accounts 空着就是全部。 */
    drop(why: string, accounts?: string[]) {
      const rows = store.all<{ mail: string; account: string }>(`SELECT mail, account FROM gate WHERE state='waiting'`).filter((r) => !accounts || accounts.includes(r.account))
      store.together(() => block(rows.map((r) => r.mail), { why: 'switched', detail: reason('why.switched') }))
      if (rows.length > 0) log.info('gate.dropped', { count: rows.length, because: why })
    },
    /**
     * 收完一次以后，把没看过的新信都判一遍。判完的结果和「看到哪了」一起存：要么都存上，要么都没存，下次重来。
     * 返回要交的有几封。
     */
    sift(account: string): number {
      const w = store.get<WatchRow>('SELECT * FROM watch WHERE account=?', account)
      const box = store.folderFor(account, 'inbox')
      if (!w || !box?.ready) { found(account); return 0 }
      const mine = d.accounts()
      const me = mine.map((a) => a.addr)
      const self = mine.find((a) => a.id === account)
      return store.together(() => {
        let from = w.uid
        if (w.validity !== box.validity) {
          // 头一次，或者服务器把编号全换了：编号没法比，按时间算起
          from = store.get<{ n: number | null }>(`SELECT max(uid) n FROM mail WHERE account=? AND folder=? AND at<?`, account, box.path, Math.floor(w.since / 1000) * 1000)?.n ?? 0 // 服务器记的时间只到秒
          log.info('gate.start', { account, first: w.validity === null, fromUid: from })
        }
        const rows = store.all<MailRow>('SELECT m.* FROM mail m WHERE account=? AND folder=? AND (uid>? OR uid IN (SELECT uid FROM missing x WHERE x.account=m.account AND x.folder=m.folder AND x.validity=m.validity AND x.late=1)) AND NOT EXISTS (SELECT 1 FROM gate g WHERE g.mail=m.id) ORDER BY uid', account, box.path, from)
        const count: Record<string, number> = {}
        for (const m of rows) {
          if (m.msgid && store.get('SELECT 1 FROM gate WHERE account=? AND msgid=? AND mail<>? LIMIT 1', account, m.msgid, m.id) && w.validity !== box.validity) { count.seen = (count.seen ?? 0) + 1; continue }
          // 人删了又移回来的，不是新信，不再交一次。删的时候还没来得及交的照常判
          if (store.get('SELECT 1 FROM trash WHERE account=? AND waited=0 AND msgid=? AND fromAddr=? AND size=? AND at=? LIMIT 1', account, m.msgid, m.fromAddr, m.size, m.at)) { count.restored = (count.restored ?? 0) + 1; continue }
          const tied = known(m)
          const v = judge(m, { me, mine: self ? [self.addr, self.login] : [], known: tied, filter: d.settings().filter })
          put(m, v ? 'blocked' : 'waiting', v, 0, tied)
          count[v?.why ?? 'pass'] = (count[v?.why ?? 'pass'] ?? 0) + 1
        }
        store.run('UPDATE watch SET validity=?, uid=?, since=? WHERE account=?', box.validity, Math.max(from, rows.at(-1)?.uid ?? 0), Date.now(), account)
        found(account)
        if (rows.length > 0) log.info('gate.sifted', { account, count: rows.length, ...count })
        return count.pass ?? 0
      })
    },
    waiting: () => store.all<GateRow>(`SELECT * FROM gate WHERE state='waiting' ORDER BY since, at, mail`),
    counts() {
      const c = store.get<{ blocked: number; codes: number; waiting: number }>(`SELECT coalesce(sum(state='blocked'),0) blocked, coalesce(sum(state='blocked' AND why='code'),0) codes, coalesce(sum(state IN ('waiting','sending')),0) waiting FROM gate`)!
      return c
    },
    list({ why, after }: { why?: BlockedWhy | BlockedWhy[]; after?: string }): { items: Blocked[]; counts: Partial<Record<BlockedWhy, number>>; next: string | null } {
      const [at, mail] = after?.split('|') ?? []
      const v: (string | number)[] = []
      const where = [`state='blocked'`]
      const some = [why ?? []].flat()
      if (some.length > 0) { where.push(`why IN (${some.map(() => '?').join(',')})`); v.push(...some) }
      if (at && mail) { where.push('(at<? OR (at=? AND mail<?))'); v.push(Number(at), Number(at), mail) }
      const rows = store.all<GateRow>(`SELECT * FROM gate WHERE ${where.join(' AND ')} ORDER BY at DESC, mail DESC LIMIT ?`, ...v, PAGE + 1)
      const last = rows[PAGE - 1]
      return {
        items: rows.slice(0, PAGE).map((r) => ({ mail: r.mail, from: { name: r.name, addr: r.addr }, subject: r.subject, at: r.at, account: r.account, why: r.why as BlockedWhy, detail: r.detail, always: canAllow(r) })),
        counts: Object.fromEntries(store.all<{ why: string; n: number }>(`SELECT why, count(*) n FROM gate WHERE state='blocked' GROUP BY why`).map((r) => [r.why, r.n])),
        next: rows.length > PAGE && last ? `${last.at}|${last.mail}` : null
      }
    },
    /** 这封确实在「被过滤的」里。本机网页只许看这里面的信。 */
    isBlocked: (id: string) => store.get(`SELECT 1 FROM gate WHERE mail=? AND state='blocked'`, id) !== null,
    /** 人要放行的那一封，返回寄信人的地址。 */
    pass(id: string): string {
      const g = store.get<GateRow>('SELECT * FROM gate WHERE mail=?', id)
      const m = store.mail(id)
      if (!g || !m) throw new MailError('not-found', 'MAIL', '没有这封信')
      if (g.state === 'blocked') { put(m, 'waiting', null, 1); log.info('gate.passed', { mail: id, was: g.why }) }
      return m.fromAddr
    }
  }
}
