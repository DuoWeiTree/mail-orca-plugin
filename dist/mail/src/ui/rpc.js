// 面板给后台的请求统一从这里排队：Orca 每 10 秒只让发 120 条，每条不超过 64 KiB。人点的先走，传附件的让路。照共享空间插件的 src/panel/rpc.ts。
/** @import { Calls, CallName } from '../protocol.ts' */
const WINDOW = 10_000, LIMIT = 118
/** 传附件最多用这么多，剩下的留给浏览和点击。 */
const BULK_LIMIT = 100
/** 一条请求最多这么多字节（Orca 的上限是 65536，留一点给外面那层）。 */
export const ASK_MAX = 64_000
/** @typedef {{ name: string; input: unknown; bulk: boolean; timeoutMs: number; ok: (v: any) => void; no: (e: unknown) => void }} Job */
/** @param {(name: string, input: unknown, options: { timeoutMs: number }) => Promise<unknown>} send @param {(what: string) => void} log */
export function createRequests(send, log) {
  /** @type {Job[]} */
  const queue = []
  /** 最近 10 秒里每条发出的时间。 @type {number[]} */
  let sent = []
  let blockedUntil = 0
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  /** @param {Job} job */
  const run = async (job) => {
    try { job.ok(await send(job.name, job.input, { timeoutMs: job.timeoutMs })) } catch (e) {
      const x = /** @type {{ code?: string; retryAfterMs?: number }} */ (e)
      if (x?.code !== 'rate_limited') return job.no(e)
      // 被挡下的后台没有收到，原样再发不会重复。放回队伍最前面，次序不乱。
      const wait = x.retryAfterMs ?? 1_000
      log(`请求太密，等 ${wait} 毫秒再发 ${job.name}`); blockedUntil = Math.max(blockedUntil, Date.now() + wait); queue.unshift(job); pump()
    }
  }
  const pump = () => {
    clearTimeout(timer); const now = Date.now(); sent = sent.filter((t) => now - t < WINDOW)
    while (queue.length > 0 && now >= blockedUntil) {
      const at = Math.max(0, queue.findIndex((j) => !j.bulk))
      if (sent.length >= (queue[at]?.bulk ? BULK_LIMIT : LIMIT)) break
      sent.push(now); const [job] = queue.splice(at, 1); if (job) void run(job)
    }
    if (queue.length === 0) return
    const free = sent.length >= (queue.some((j) => !j.bulk) ? LIMIT : BULK_LIMIT) ? (sent[0] ?? now) + WINDOW : now
    timer = setTimeout(pump, Math.max(1, Math.max(free, blockedUntil) - now + 1))
  }
  /** @template {CallName} N @param {N} name @param {Calls[N][0]} [input] @param {{ bulk?: boolean; timeoutMs?: number }} [options] @returns {Promise<Calls[N][1] | { fail: import('../protocol.ts').Fail }>} */
  return (name, input, options = {}) => new Promise((ok, no) => { queue.push({ name, input, bulk: options.bulk ?? false, timeoutMs: options.timeoutMs ?? 60_000, ok, no }); pump() })
}
