// 要人在 Orca 的邮件面板上点一次才做的事。哪些事要点，见 web/rules.ts：默认都要。
// 设置网页的钥匙会经过浏览器，同一台电脑上别的程序有可能抢到；面板只有人点得到，所以最后一步放在面板上。
// 只留在内存里，后台一重启就作废。要换成的密码也只在这里的内存里，给界面看的那份没有它。
import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Ended, Id, Pending } from '../protocol.ts'
import type { Key } from '../ui/lang.js'
import { MailError } from './fail.ts'
import { describeError, errorCode, type Log } from './log.ts'

type Kept = Pending & { /** 哪个网页提的；面板提的是 null。 */ by: string | null; run: () => Promise<unknown>; busy: boolean }
const plain = ({ by: _by, run: _run, busy: _busy, ...p }: Kept): Pending => p
const pick = (from: object, like: object) => Object.fromEntries(Object.keys(like).map((k) => [k, (from as Record<string, unknown>)[k]]))
const keyOf = (p: Pick<Pending, 'kind' | 'account' | 'addr'>) => `${p.kind}:${p.account ?? p.addr.toLowerCase()}`
/** 最多同时等这么多件；同一个网页一分钟最多提这么多次。再多，卡片一直在换，人连「取消」都点不到。 */
export const MOST = 5
export const A_MINUTE = 6
/** 每个网页留最近这么多张卡的结果，最多留这么多个网页的。网页两秒来问一次，用不着留更多。 */
const RESULTS = 10
const PAGES = 16

export type Waiting = ReturnType<typeof createPending>
export function createPending({ log, keep, onChange }: { log: Log; /** 多久没人点就作废，毫秒。 */ keep: number; onChange: () => void }) {
  /** 同一个邮箱的同一种事只留最后一次提的，不会攒出好几份。 */
  const all = new Map<string, Kept>()
  let timer: ReturnType<typeof setTimeout> | undefined
  /** 每个网页最近一分钟什么时候提过；拒了几次。 */
  const lately = new Map<string, { at: number[]; refused: number }>()
  /** 每个网页提过的卡后来怎么样了。只给提它的那个网页看；面板提的不用记，点的人就在面板上。 */
  const ended = new Map<string, Ended[]>()
  const end = (p: Kept, how: Ended['how'], why = '') => {
    if (!p.by) return
    const mine = [...(ended.get(p.by) ?? []), { id: p.id, how, why }].slice(-RESULTS)
    ended.delete(p.by) // 放到最后，先挤掉很久没动静的
    ended.set(p.by, mine)
    for (const by of ended.keys()) { if (ended.size <= PAGES) break; ended.delete(by) }
  }
  const mayAsk = (what: Omit<Pending, 'id' | 'until'>, by: string | null) => {
    const full = !all.has(keyOf(what)) && all.size >= MOST
    const now = Date.now()
    for (const [k, v] of lately) if (now - (v.at.at(-1) ?? 0) > 60_000) { if (v.refused > 1) log.warn('pending.refused_more', { by: k, count: v.refused - 1 }); lately.delete(k) }
    const mine = lately.get(by ?? '') ?? { at: [], refused: 0 }
    mine.at = mine.at.filter((x) => now - x < 60_000)
    if (by) lately.set(by, mine)
    const many = by !== null && mine.at.length >= A_MINUTE // 面板上提的不限：是人点的
    if (!full && !many) { mine.at.push(now); return }
    if (mine.refused++ === 0 || !by) log.warn('pending.refused', { kind: what.kind, account: what.account, by, because: full ? `已经有 ${MOST} 件在等` : `一分钟提了 ${A_MINUTE} 次`, then: '不收，面板上的卡片不变' })
    throw full ? new MailError('bad-input', 'ASK_FULL', '等着确认的太多了') : new MailError('bad-input', 'ASK_MANY', '提得太快')
  }

  const plan = () => {
    clearTimeout(timer)
    if (all.size > 0) timer = setTimeout(expire, Math.max(20, Math.min(...[...all.values()].map((p) => p.until)) - Date.now() + 5))
  }
  function expire() {
    let gone = 0
    // 正在做的不算过期
    for (const [k, p] of all) if (!p.busy && p.until <= Date.now()) { all.delete(k); gone++; end(p, 'expired'); log.warn('pending.expired', { id: p.id, kind: p.kind, account: p.account, by: p.by, then: '没有人点，作废，什么都没改' }) }
    plan()
    if (gone > 0) onChange()
  }
  const drop = (which: (p: Kept) => boolean, /** 哪一句的名字，网页上会显示。 */ why: Key | '人点了不做', how: 'dropped' | 'refused' = 'dropped') => {
    let gone = 0
    for (const [k, p] of all) if (!p.busy && which(p)) { all.delete(k); gone++; end(p, how, how === 'dropped' ? why : ''); log.info('pending.dropped', { id: p.id, kind: p.kind, account: p.account, by: p.by, how, why }) }
    if (gone > 0) { plan(); onChange() }
  }

  return {
    /** 先记下，等人点。 */
    ask(what: Omit<Pending, 'id' | 'until'>, by: string | null, run: () => Promise<unknown>): void {
      const key = keyOf(what)
      const old = all.get(key)
      if (old?.busy) throw new MailError('bad-input', 'ASK_BUSY', '上一次的正在做')
      // 副驾驶那张没有密码，内容一样就是同一件事：留着原来的卡片，不换、不算次数
      if (old && what.kind === 'event' && old.by === by && isDeepStrictEqual(what, pick(old, what))) { log.info('pending.same', { id: old.id, kind: old.kind, by }); return }
      mayAsk(what, by)
      const p: Kept = { ...what, id: `p_${randomBytes(6).toString('hex')}`, until: Date.now() + keep, by, run, busy: false }
      if (old) end(old, 'replaced')
      all.set(key, p)
      log.info('pending.asked', { id: p.id, kind: p.kind, account: p.account, by, replaces: old?.id ?? null, addr: p.addr || undefined,
        changes: p.changes?.map((c) => `${c.what} ${c.from} → ${c.to}`), ...(p.imap && p.smtp && { login: p.login, imap: `${p.imap.host}:${p.imap.port}`, smtp: `${p.smtp.host}:${p.smtp.port}` }), bot: p.bot?.id, accounts: p.accounts?.map((a) => a.id), keepS: Math.round(keep / 1000) })
      plan()
      onChange()
    },
    /** 人在面板上点了。id 要和卡片上的对得上：点的那一刻要是换成了别的内容，就不做。 */
    async answer(id: Id, yes: boolean): Promise<void> {
      const p = [...all.values()].find((x) => x.id === id)
      if (!p || p.until <= Date.now()) { expire(); throw new MailError('bad-input', 'ASK_GONE', '这一条已经过期，或者又变过了') }
      if (p.busy) throw new MailError('bad-input', 'ASK_BUSY', '正在做')
      if (!yes) { drop((x) => x === p, '人点了不做', 'refused'); return }
      p.busy = true
      const started = Date.now()
      try {
        await p.run()
        log.info('pending.done', { id, kind: p.kind, account: p.account, by: p.by, ms: Date.now() - started })
        all.delete(keyOf(p))
        end(p, 'done')
      } catch (e) {
        log.error('pending.failed', { id, kind: p.kind, account: p.account, code: errorCode(e), ms: Date.now() - started, error: describeError(e), then: '卡片留着，可以再点' })
        throw e
      } finally {
        p.busy = false
        plan()
        onChange()
      }
    },
    drop: (which: (p: Kept) => boolean, why: Key) => drop(which, why),
    list: (): Pending[] => [...all.values()].map(plain),
    /** 给一个网页看的：只有它自己提的那几张和结果。别处提的只说有几件，不说是什么，免得网页催人去点别的程序提的事。 */
    listFor(by: string): { pending: Pending[]; elsewhere: number; ended: Ended[] } {
      const mine = [...all.values()].filter((p) => p.by === by)
      return { pending: mine.map(plain), elsewhere: all.size - mine.length, ended: ended.get(by) ?? [] }
    },
    stop() { clearTimeout(timer); all.clear(); ended.clear() }
  }
}
