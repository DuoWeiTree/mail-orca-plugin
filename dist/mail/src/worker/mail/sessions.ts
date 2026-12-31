// 每个邮箱留一条热的连接，用完过一会儿就断。同一条路上的事一件一件做；收信和看信各走一条，看信不用等收信。
import { MailError, toFail } from '../fail.ts'
import { describeError, type Log } from '../log.ts'
import type { Times } from '../times.ts'
import type { Connect, Who } from './connect.ts'
import type { Imap } from './lib.ts'

export type Lane = 'sync' | 'view' | 'file' | 'copy'
export type Sessions = {
  run<T>(account: string, lane: Lane, what: string, job: (x: Imap) => Promise<T>): Promise<T>
  /** 密码不对以后停住了；人重填了密码、或人自己点了收信，再放开试一次。 */
  release(account: string): void
  /** 账号改了或删了：断开它所有的连接。 */
  drop(account: string): void
  stop(): void
}
type Slot = { x: Imap | null; tail: Promise<unknown>; timer: ReturnType<typeof setTimeout> | undefined }

export function createSessions(d: { log: Log; times: Times; connect: Connect; who: (account: string) => Who | null; password: (account: string) => Promise<string | null> }): Sessions {
  const { log, times } = d
  const slots = new Map<string, Slot>()
  /** 密码被拒过的邮箱，和服务器当时说的那一句。看信、搜信、AI 的命令都会来连，每次都登录的话邮箱会被锁住。 */
  const refused = new Map<string, string | undefined>()
  let stopped = false

  const cut = (slot: Slot) => { clearTimeout(slot.timer); if (slot.x) { slot.x.leaving = true; slot.x.close(); slot.x = null } }
  const leave = (slot: Slot) => {
    clearTimeout(slot.timer)
    const x = slot.x
    slot.x = null
    if (x?.usable) x.logout().catch((e: unknown) => { log.warn('imap.logout_failed', { error: describeError(e) }); x.close() })
  }
  const open = async (account: string, what: string) => {
    const who = d.who(account)
    if (!who) throw new MailError('not-found', 'ACCOUNT', '没有这个邮箱')
    if (refused.has(account)) { log.info('imap.not_tried', { account, what, because: '密码被拒过，等人重填或手动收信' }); throw Object.assign(new MailError('auth', 'HALTED', '密码不对，已经停下来等人处理'), { said: refused.get(account) }) }
    const password = await d.password(account)
    if (password === null) throw new MailError('no-password', 'NO_PASSWORD', '本机没有存密码')
    try {
      return await d.connect.imap(who, password, what)
    } catch (e) {
      const fail = toFail(e, 'imap')
      if (fail.kind === 'auth') { refused.set(account, fail.said); log.warn('imap.halted', { account, what, then: '密码被拒，不再自动登录' }) }
      throw e
    }
  }

  return {
    run(account, lane, what, job) {
      const key = `${account}:${lane}`
      const slot = slots.get(key) ?? { x: null, tail: Promise.resolve(), timer: undefined }
      slots.set(key, slot)
      const work = async () => {
        if (stopped) throw new MailError('local', 'STOPPED', '插件正在停下')
        clearTimeout(slot.timer)
        const warm = slot.x?.usable === true
        try {
          if (!warm) slot.x = await open(account, what)
          try {
            return await job(slot.x!)
          } catch (e) {
            // 留着的连接可能早就被服务器关了：换一条新的再来一次
            if (!warm || slot.x?.usable || toFail(e, 'imap').kind !== 'network') throw e
            log.warn('imap.reopen', { account, what, error: describeError(e) })
            slot.x = await open(account, what)
            const again = await job(slot.x)
            log.info('imap.reopen_ok', { account, what })
            return again
          }
        } finally {
          if (stopped || slots.get(key) !== slot) leave(slot)
          else slot.timer = setTimeout(() => leave(slot), times.warm)
        }
      }
      const result = slot.tail.then(work)
      slot.tail = result.catch(() => undefined) // 错误由调用的人处理，这里只是排队
      return result
    },
    release: (account) => { refused.delete(account) },
    drop(account) {
      for (const [key, slot] of slots) if (key.startsWith(`${account}:`)) { slots.delete(key); cut(slot) }
    },
    stop() {
      stopped = true
      for (const slot of slots.values()) cut(slot)
      slots.clear()
    }
  }
}
