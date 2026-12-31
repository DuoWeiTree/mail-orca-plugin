// 运行 Orca 自己的命令。每次都记：哪条命令、多久、怎么失败的。
import fs from 'node:fs'
import path from 'node:path'
import { MailError } from '../fail.ts'
import { describeError, errorCode, type Log } from '../log.ts'
import type { Run } from './run.ts'

export type OrcaDeps = { env: Record<string, string | undefined>; platform: string; run: Run; log: Log }
/** Linux 上不找「orca」：那常常是系统自带的读屏软件。 */
export function findOrca(env: Record<string, string | undefined>, platform: string): string | null {
  const names = platform === 'win32' ? ['orca.exe', 'orca.cmd'] : platform === 'darwin' ? ['orca-ide', 'orca'] : ['orca-ide']
  const dirs = [env.ORCA_USER_DATA_PATH && path.join(env.ORCA_USER_DATA_PATH, 'linux-orca-cli-shim'), ...(env.PATH ?? '').split(path.delimiter)].filter((x): x is string => !!x)
  return dirs.flatMap((dir) => names.map((n) => path.join(dir, n))).find((f) => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile() } catch { return false } }) ?? null // 一处处找，找不到由下面统一说
}

/** unsure：说不准做了没有，比如等到超时。 */
export class OrcaError extends MailError {
  readonly unsure: boolean
  readonly said: string
  constructor(code: string, message: string, unsure: boolean, said: string, cause?: unknown) {
    super('local', code, message, cause)
    this.unsure = unsure
    this.said = said
  }
}
type Rec = Record<string, unknown>
/**
 * Orca 明确说不行、什么都没做的：东西不在、写法不对、bot 停着、不许这么交。别的失败（它自己出错、超时、断了、回答看不懂）一律当「说不准」。
 * 看过 1.4.328 的程序：bot 停着、不许交这类，是先查后记；记到一半出错会整个撤回。
 */
const NOTHING_DONE = new Set(['invalid_argument', 'invalid_params', 'invalid_request', 'unknown_command', 'method_not_found', 'bot_paused', 'bot_self', 'bots_disabled', 'bot_ask_waiting', 'bot_chat_not_found', 'bot_not_found', 'terminal_handle_stale', 'terminal_not_found', 'terminal_gone', 'no_active_sender_terminal', 'selector_not_found'])

export async function askOrca(d: OrcaDeps, args: string[], what: string, timeoutMs: number): Promise<Rec> {
  const started = Date.now()
  const about = () => ({ what, command: args.slice(0, 2).join(' '), ms: Date.now() - started })
  const fail = (e: OrcaError, more: Rec = {}): never => { d.log.warn('orca.failed', { ...about(), code: e.code, unsure: e.unsure, ...more, error: describeError(e) }); throw e }
  const cli = findOrca(d.env, d.platform)
  if (!cli) return fail(new OrcaError('NO_CLI', '找不到 Orca 的命令', false, ''))
  // 不带外面终端的身份，免得用错发信人
  const env = Object.fromEntries(Object.entries(d.env).filter(([k]) => k !== 'ELECTRON_RUN_AS_NODE' && !/^ORCA_(TERMINAL|PANE|TAB|WORKTREE|SESSION|AGENT)/.test(k)))
  let r
  try {
    r = await d.run(cli, [...args, '--environment', 'local', '--json'], { timeoutMs, env, log: d.log })
  } catch (e) {
    return fail(new OrcaError(errorCode(e) ?? 'UNKNOWN', `${what}没有做成`, errorCode(e) === 'MAIL_COMMAND_TIMEOUT', '', e))
  }
  let answer: { ok?: boolean; result?: Rec; error?: { code?: string; message?: string; data?: { effectsApplied?: unknown } } }
  try {
    answer = JSON.parse(r.stdout) as typeof answer
  } catch (e) {
    return fail(new OrcaError(`CLI_EXIT_${r.code}`, `Orca 的回答看不懂`, true, r.stderr.slice(0, 300), e), { exit: r.code, stderr: r.stderr.slice(0, 300) })
  }
  if (r.code !== 0 || !answer.ok || !answer.result) {
    const code = answer.error?.code ?? `CLI_EXIT_${r.code}`
    const said = (answer.error?.message ?? '').slice(0, 300)
    return fail(new OrcaError(code, `${what}没有做成`, !(answer.error?.data?.effectsApplied === false || NOTHING_DONE.has(code) || /\bis paused\b/.test(said)), said), { exit: r.code, said })
  }
  d.log.info('orca.done', about())
  return answer.result
}
