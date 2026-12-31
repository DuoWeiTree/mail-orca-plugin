// 事件触发：每个参加的邮箱一直挂着一个连接，新信到了服务器会说。用的就是收信那条连接，收信时自动让开，收完接着挂。
import { describeError, errorCode, type Log } from '../log.ts'
import type { Store } from '../store.ts'
import type { Times } from '../times.ts'
import type { Checker } from './checker.ts'
import { canPush } from './connect.ts'
import type { Imap } from './lib.ts'
import type { Sessions } from './sessions.ts'

type Mine = {
  phase: 'starting' | 'watching' | 'reconnecting'
  off: boolean
  nextAt: number | null
  /** 正挂着的时候，用它叫停，让出连接。 */
  poke: ((why: End) => void) | null
  /** 断开以后等着重连时，用它马上叫醒。 */
  hurry: (() => void) | null
  /** 电脑刚醒：断开后不用等，马上连。 */
  atOnce: boolean
  /** 连着几次是自己看到新信、服务器没通知。 */
  misses: number
  /** 不再指望它通知，改成定时看。 */
  deaf: boolean
}
/** missed：服务器没通知，自己看到的。 */
type End = 'new' | 'missed' | 'look' | 'poke' | 'dropped'
/** 连着漏几次就改成定时看。 */
const DEAF_AFTER = 2

const WHY = { new: '来了新信', missed: '自己看到新信', look: '有变化' }

export type Watcher = ReturnType<typeof createWatcher>
export function createWatcher(d: { log: Log; times: Times; store: Store; sessions: Sessions; checker: () => Checker; wanted: () => string[]; /** 收信服务器的地址，只写进日志。 */ host: (id: string) => string; onChange: () => void }) {
  const { log, times, store, sessions } = d
  const all = new Map<string, Mine>()
  let stopped = false

  /**
   * 挂着，直到有新信、要让开、断了，或者到时间该看一次。
   * 服务器说会通知的，也隔一会儿自己看一眼：有的服务器嘴上说会、其实不说【实测】。只看不信，看到没通知的新信就记警告，连着几次就不再指望它。
   */
  const hold = async (id: string, x: Imap, m: Mine): Promise<{ end: End; error?: unknown }> => {
    const had = store.folderFor(id, 'inbox')
    /** 重新打开一次收件箱：只有这样才一定问得到现在的样子，有的服务器不断开重开就一直说旧的。 */
    const glance = async () => {
      const box = await x.mailboxOpen(had?.path ?? 'INBOX', { readOnly: true })
      return !had || String(box.uidValidity) !== had.validity || (box.uidNext > 0 && box.uidNext - 1 > had.last)
    }
    // 收完到挂上之间也可能来信，先比一下
    if (await glance()) return { end: 'new' }
    const says = canPush(x)
    const push = says && !m.deaf
    const from = Date.now()
    let error: unknown
    let finish: (e: End) => void = () => {}
    const ended = new Promise<End>((ok) => { finish = ok })
    let settling: ReturnType<typeof setTimeout> | undefined
    const soon = (end: End) => { settling ??= setTimeout(() => finish(end), times.settle) } // 连着来几封时一起取
    const heard = { 新信: 0, 标记变了: 0, 信被删: 0 }
    const on = {
      exists: (e: { count: number; prevCount: number }) => { if (e.count > e.prevCount) heard.新信 += e.count - e.prevCount; soon('new') },
      flags: () => { heard.标记变了++; soon('look') },
      expunge: () => { heard.信被删++; soon('look') },
      close: () => finish('dropped')
    }
    const listen = (yes: boolean) => { for (const [ev, run] of Object.entries(on)) yes ? x.on(ev, run) : x.off(ev, run) }
    listen(true)
    m.poke = finish
    if (m.phase !== 'watching') log.info('watch.on', { account: id, host: d.host(id), says, push, how: push ? `等服务器通知，另外每 ${times.poll} 毫秒自己看一眼` : `${says ? '说会通知但靠不住' : '不支持即时通知'}，每 ${times.poll} 毫秒看一次` })
    m.phase = 'watching'
    m.nextAt = push ? null : from + times.poll
    d.onChange()
    let looks = 0
    let since = from // 上一次确认没有新信是什么时候
    let early = 0 // 还没到时间，服务器或库就不让等了的次数
    try {
      for (;;) {
        const due = since + times.poll
        log.info('watch.wait', { account: id, looks, heldMs: Date.now() - from, ...(early > 0 && { early }) })
        early = 0
        let end: End | null = null
        while (!end && Date.now() < due) {
          const began = Date.now()
          let timer: ReturnType<typeof setTimeout> | undefined
          const idle = x.idle().then(() => null, (e: unknown) => { error = e; return null })
          end = await Promise.race([ended, idle, new Promise<null>((ok) => { timer = setTimeout(() => ok(null), due - began) })])
          clearTimeout(timer)
          if (end || !x.usable || Date.now() >= due) break
          early++
          if (Date.now() - began < 1_000) end = await Promise.race([ended, new Promise<null>((ok) => setTimeout(() => ok(null), 1_000))]) // 有的服务器一挂就让人走，不要转个不停
        }
        if (end) return { end, error }
        if (!x.usable) return { end: 'dropped', error }
        if (!push) return { end: 'look' }
        looks++
        // 重新打开时服务器会把数目再报一遍，那不算通知
        listen(false)
        const fresh = await glance()
        if (settling) return { end: await ended, error } // 正好这时通知到了
        if (fresh) { await blame(id, x, m, had?.last ?? 0, Date.now() - since); return { end: 'missed' } }
        if (!x.usable) return { end: 'dropped', error }
        listen(true)
        since = Date.now()
      }
    } catch (e) {
      return { end: 'dropped', error: error ?? e }
    } finally {
      m.poke = null
      clearTimeout(settling)
      listen(false)
      if (heard.新信 + heard.标记变了 + heard.信被删 > 0) log.info('watch.heard', { account: id, ...heard, waitedMs: Date.now() - from })
      if (heard.新信 > 0) m.misses = 0
    }
  }
  /** 自己看到了服务器没通知的新信：记下晚了多久。晚得很少的，多半是通知正在路上，不算它的错。 */
  const blame = async (id: string, x: Imap, m: Mine, last: number, most: number) => {
    let lateMs = most
    let exact = false
    try {
      for await (const f of x.fetch(`${last + 1}:*`, { uid: true, internalDate: true }, { uid: true })) {
        const at = f.uid > last && f.internalDate ? Date.now() - new Date(f.internalDate).getTime() : NaN
        if (at >= -2_000 && at <= most + 2_000) { lateMs = exact ? Math.max(lateMs, at) : Math.max(at, 0); exact = true } // 服务器的钟不准时，用上次看的时间算最多晚多久
      }
    } catch (e) {
      log.warn('watch.late_unknown', { account: id, code: errorCode(e), error: describeError(e), then: '按上次看的时间算' })
    }
    const about = { account: id, host: d.host(id), lateMs: Math.round(lateMs), exact }
    if (exact && lateMs < times.grace) return log.info('watch.just_came', { ...about, then: '刚到的，通知可能还在路上，不算漏' })
    m.misses++
    log.warn('watch.missed', { ...about, misses: m.misses, because: '服务器说会通知，这封新信没有通知，是自己看到的' })
    if (m.misses < DEAF_AFTER) return
    m.deaf = true
    log.warn('watch.deaf', { account: id, host: d.host(id), misses: m.misses, then: `不再指望它通知，改成定时看，每 ${times.poll} 毫秒一次；重开 Orca 或重新开启事件触发再试` })
  }

  const watch = async (id: string, m: Mine) => {
    const checker = d.checker()
    let why: string | null = '开始盯着'
    let downAt: number | null = null
    let short = 0
    while (!m.off && !stopped) {
      if (why) await checker.check(id, why)
      else await checker.settled(id)
      if (m.off || stopped) return
      const { phase, fail } = checker.live(id)
      if (phase === 'failed') return log.error('watch.halted', { account: id, kind: fail?.kind, code: fail?.code, then: '不自动再试，等人处理' })
      if (downAt !== null) { log.info('watch.back', { account: id, downMs: Date.now() - downAt }); downAt = null }
      const from = Date.now()
      const r = await sessions.run(id, 'sync', '盯收件箱', (x) => hold(id, x, m)).catch((e: unknown) => ({ end: 'dropped' as const, error: e }))
      m.nextAt = null
      if (m.off || stopped) return
      if (r.end !== 'dropped') { why = r.end === 'poke' ? null : WHY[r.end]; continue }
      downAt = Date.now()
      // 刚连上就断的，越等越久；挂了一阵才断的，从头算
      short = downAt - from > times.silence ? 0 : short + 1
      const wait = m.atOnce ? 0 : Math.round(times.reconnect[Math.min(Math.max(short - 1, 0), times.reconnect.length - 1)]! * (1 + Math.random() * 0.2))
      m.atOnce = false
      m.phase = 'reconnecting'
      log.warn('watch.dropped', { account: id, host: d.host(id), heldMs: downAt - from, retryMs: wait, code: errorCode(r.error), error: r.error === undefined ? '服务器关了连接，没说原因' : describeError(r.error) })
      d.onChange()
      await new Promise<void>((ok) => { const t = setTimeout(ok, wait); m.hurry = () => { clearTimeout(t); ok() } })
      m.hurry = null
      why = '断线后补取'
    }
  }
  const off = (id: string, m: Mine) => { m.off = true; all.delete(id); m.poke?.('poke'); m.hurry?.(); d.checker().wake(id); log.info('watch.off', { account: id }) }

  const refresh = () => {
    if (stopped) return
    const want = d.wanted()
    for (const [id, m] of all) if (!want.includes(id)) { off(id, m); sessions.drop(id) } // 立刻断开
    for (const id of want) {
      if (all.has(id)) continue
      const m: Mine = { phase: 'starting', off: false, nextAt: null, poke: null, hurry: null, atOnce: false, misses: 0, deaf: false }
      all.set(id, m)
      watch(id, m).catch((e: unknown) => log.error('watch.crashed', { account: id, error: describeError(e) })).finally(() => { if (all.get(id) === m) all.delete(id); d.onChange() })
    }
  }
  return {
    refresh,
    has: (id: string) => all.has(id),
    state: (id: string): Pick<Mine, 'phase' | 'nextAt' | 'deaf'> | null => all.get(id) ?? null,
    /** 收信要用这条连接，先让开。 */
    poke: (id: string) => { all.get(id)?.poke?.('poke') },
    /** 电脑刚醒：旧连接多半已经死了，全部丢掉，马上重连补取。 */
    renew() { for (const [id, m] of all) { m.atOnce = m.poke !== null; sessions.drop(id); m.hurry?.(); d.checker().wake(id) } },
    stop() { stopped = true; for (const m of all.values()) { m.off = true; m.poke?.('poke'); m.hurry?.() } }
  }
}
