// Orca 的加密存储，每次最多等一会儿：它一直不回的话，后面排着队的设置都跟着等，人连静默都切不回去。
import { describeError, errorCode, type Log } from './log.ts'

/** 超时的那个错误上带着 late：那次请求还没完，回话可能晚到，写的东西也就可能晚一步才写进去。 */
export type Late = { late?: Promise<unknown> }

export const VAULT_TIMEOUT = 'VAULT_TIMEOUT'
/** 出错只在这里记谁、多久、为什么；接着怎么办由用它的地方记。key 是编号，不是密码。 */
export const limitVault = (log: Log, waitMs: number) => async <T>(what: 'protection' | 'get' | 'set' | 'delete', key: string | null, run: () => Promise<T>): Promise<T> => {
  const started = Date.now()
  const about = () => ({ to: 'Orca 加密存储', what, key, ms: Date.now() - started })
  let timer: ReturnType<typeof setTimeout> | undefined
  let late = false
  const answer = run()
  answer.then(() => { if (late) log.warn('vault.late', { ...about(), then: '早就不等了，这次回话不算' }) }, (e: unknown) => { if (late) log.warn('vault.late', { ...about(), code: errorCode(e), error: describeError(e) }) })
  try {
    return await Promise.race([answer, new Promise<never>((_, no) => { timer = setTimeout(() => { late = true; no(Object.assign(new Error('Orca 的加密存储一直没有回话'), { code: VAULT_TIMEOUT, late: answer } satisfies Late & { code: string })) }, waitMs) })])
  } catch (e) {
    log.error('vault.failed', { ...about(), because: late ? '等到超时' : '它回了错', code: errorCode(e), error: describeError(e) })
    throw e
  } finally {
    clearTimeout(timer)
  }
}
