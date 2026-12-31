// 什么时候收信：人点、或者隔一段时间。连不上隔一会儿再试；密码不对就停下来等人，免得把邮箱锁住。
import type { Account, Every, SavedAccount } from '../../protocol.ts'
import { toFail, worthRetry } from '../fail.ts'
import { describeError, type Log } from '../log.ts'
import type { Store } from '../store.ts'
import type { Times } from '../times.ts'
import { canPush } from './connect.ts'
import { usesOf } from './folders.ts'
import type { Sessions } from './sessions.ts'
import { syncFolder } from './sync.ts'

export type Live = Pick<Account, 'phase' | 'fail' | 'lastAt' | 'nextAt' | 'push' | 'sentMissing'>
type Mine = Live & { running: Promise<void> | null; /** 从什么时候开始连不上的。 */ downSince: number | null; tries: number; halted: boolean; stale: boolean; /** 等着再试时，用它马上叫醒。 */ wake: (() => void) | null }

export type Checker = ReturnType<typeof createChecker>
export function createChecker(d: { log: Log; times: Times; store: Store; sessions: Sessions; accounts: () => SavedAccount[]; every: () => Every; onChange: () => void
  /** 这个邮箱在不在事件触发里：在的话断了会一直重连。 */
  watched: (id: string) => boolean
  /** 要用收信那条连接了，正挂着的先让开。 */
  makeWay: (id: string) => void
  /** 收完了一次。 */
  onSynced: (id: string) => void
}) {
  const { log, times, store, sessions } = d
  const all = new Map<string, Mine>()
  const of = (id: string): Mine => { let m = all.get(id); if (!m) all.set(id, (m = { phase: 'idle', fail: null, lastAt: null, nextAt: null, push: null, sentMissing: false, running: null, downSince: null, tries: 0, halted: false, stale: false, wake: null })); return m }
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let round = false
  const naps = new Set<() => void>()
  const nap = (ms: number, m?: Mine) => new Promise<void>((ok) => { const t = setTimeout(done, ms); function done() { clearTimeout(t); naps.delete(done); if (m) m.wake = null; ok() } naps.add(done); if (m) m.wake = done })
  /** 平时试两次就等下一次收信；事件触发的一直试下去，越等越久。 */
  const waitFor = (id: string, n: number) => (d.watched(id) ? Math.round(times.reconnect[Math.min(n, times.reconnect.length - 1)]! * (1 + Math.random() * 0.2)) : times.retry[n])

  /** 收一次：收件箱和已发送。 */
  const once = (account: SavedAccount) => sessions.run(account.id, 'sync', '收信', async (x) => {
    const m = of(account.id)
    m.push = canPush(x)
    const uses = usesOf(await x.list(), account.sentFolder)
    const sent = uses.get('sent')
    if (!sent && !m.sentMissing) log.warn('folder.no_sent', { account: account.id, then: '先只收收件箱，等人选一个' })
    m.sentMissing = !sent
    for (const use of ['inbox', 'sent'] as const) {
      const at = uses.get(use)
      if (!at) continue
      const other = store.folderFor(account.id, use)
      if (other && other.path !== at) { log.info('folder.changed', { account: account.id, use }); store.dropFolder(account.id, other.path) }
      const r = await syncFolder(x, account, at, use, { store, log })
      if (r.fresh.length + r.changed + r.gone > 0) d.onChange()
    }
  })
  const work = async (id: string, why: string) => {
    const m = of(id)
    const started = Date.now()
    m.phase = 'checking'
    d.onChange()
    for (let n = 0; ; n++) {
      const account = d.accounts().find((a) => a.id === id)
      if (!account || stopped) return
      m.stale = false
      try {
        d.makeWay(id)
        await once(account)
        if (m.stale) { n = -1; continue } // 收到一半账号改了：用新的再来
        if (m.downSince !== null) log.info('check.recovered', { account: id, tries: m.tries + 1, downMs: Date.now() - m.downSince })
        Object.assign(m, { phase: 'idle', fail: null, lastAt: Date.now(), downSince: null, tries: 0, halted: false })
        log.info('check.done', { account: id, why, ms: Date.now() - started })
        try { d.onSynced(id) } catch (e) { log.error('check.after_failed', { account: id, error: describeError(e) }) }
        return
      } catch (e) {
        if (stopped || !d.accounts().some((a) => a.id === id)) return
        if (m.stale) { n = -1; continue }
        const fail = toFail(e, 'imap')
        const wait = worthRetry(fail) ? waitFor(id, n) : undefined
        m.fail = fail
        m.tries++
        m.downSince ??= Date.now()
        m.halted = !worthRetry(fail)
        log[wait === undefined ? 'error' : 'warn']('check.failed', { account: id, why, tries: m.tries, kind: fail.kind, code: fail.code, then: wait !== undefined ? `${wait} 毫秒后再试` : m.halted ? '不自动再试，等人处理' : '等下一次收信', error: describeError(e) })
        m.phase = wait === undefined ? 'failed' : 'reconnecting'
        d.onChange()
        if (wait === undefined) return
        await nap(wait, m)
      }
    }
  }
  const check = (id: string, why: string): Promise<void> => {
    const m = of(id)
    if (m.running) { log.info('check.skipped', { account: id, why, because: m.wake ? '正等着重连，改成马上连' : '上一次还没收完' }); m.wake?.(); return m.running }
    m.running = work(id, why).catch((e: unknown) => log.error('check.crashed', { account: id, error: describeError(e) })).finally(() => { m.running = null; d.onChange() })
    return m.running
  }
  const plan = (soon = false) => {
    clearTimeout(timer)
    const every = d.every()
    const at = every === 0 || stopped ? null : Date.now() + (soon ? 0 : every * times.minute)
    for (const a of d.accounts()) of(a.id).nextAt = of(a.id).halted ? null : at
    if (at !== null) timer = setTimeout(() => { plan(); void tick() }, at - Date.now())
  }
  const tick = async () => {
    if (round) return log.warn('check.round_skipped', { because: '上一轮还没收完' })
    round = true
    try {
      for (const a of d.accounts()) {
        const m = of(a.id)
        if (stopped) return
        if (m.halted) { log.info('check.halted', { account: a.id, kind: m.fail?.kind }); continue }
        if (d.watched(a.id)) { if (!m.running) void check(a.id, '定时'); continue } // 断着的时候会一直重连，不能让别的邮箱跟着等
        await check(a.id, '定时')
        await nap(times.gap)
      }
    } catch (e) {
      log.error('check.round_failed', { error: describeError(e) })
    } finally {
      round = false
    }
  }
  return {
    live: (id: string): Live => { const { phase, fail, lastAt, nextAt, push, sentMissing, halted } = of(id); return { phase, fail, lastAt, nextAt: halted ? null : nextAt, push, sentMissing } },
    check,
    /** 等正在收的那一次收完。 */
    settled: (id: string): Promise<void> => of(id).running ?? Promise.resolve(),
    wake: (id: string) => { all.get(id)?.wake?.() },
    /** 测试连接时顺便知道的。 */
    learned: (id: string, push: boolean) => { of(id).push = push },
    /** 账号加了、改了。 */
    changed(id: string) { const m = of(id); m.halted = false; m.fail = null; m.stale = m.running !== null; if (!m.running) m.phase = 'idle'; m.wake?.(); plan(); void check(id, '账号变了') },
    /** 账号删掉了：等正在收的那一次停下，外面才好清库。最多等 5 秒，再晚的写不进库（见 store.retire）。 */
    async removed(id: string): Promise<void> {
      const m = all.get(id)
      all.delete(id)
      plan()
      if (!m?.running) return
      const started = Date.now()
      m.wake?.()
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = await Promise.race([m.running.then(() => false), new Promise<boolean>((ok) => { timer = setTimeout(() => ok(true), times.leave) })])
      clearTimeout(timer)
      log[late ? 'warn' : 'info']('check.stopped', { account: id, ms: Date.now() - started, ...(late && { then: '还没停下，先清库；它后面取到的写不进来' }) })
    },
    /** soon：刚启动，马上收一次。仅手动时不收。 */
    plan,
    stop() { stopped = true; clearTimeout(timer); for (const wake of [...naps]) wake() }
  }
}
