// 在系统的文件管理器里打开一个文件夹，在默认浏览器里打开一个网址。
import { spawn } from 'node:child_process'
import type { SystemDeps } from './downloads.ts'
import { sessionEnv } from './session-env.ts'

export async function openFolder(dir: string, d: SystemDeps): Promise<void> {
  const { platform, env, run } = d
  if (platform === 'win32') { await run(`${env.SystemRoot ?? 'C:\\Windows'}\\explorer.exe`, [dir], { timeoutMs: 10_000 }); return } // 它成功时退出码也是 1
  const r = platform === 'darwin' ? await run('open', [dir], { timeoutMs: 10_000 }) : await run('env', [...await sessionEnv(env, run, d.log), 'xdg-open', dir], { timeoutMs: 10_000 })
  if (r.code !== 0) throw Object.assign(new Error(`打不开文件夹：${r.stderr.slice(0, 200)}`), { code: `EXIT_${r.code}` })
}

/** 打开命令多久没结束就当打开了：浏览器本来没开时，有的命令要等浏览器关了才结束。 */
const OPEN_WAIT = 4_000
/** 用默认浏览器打开网址。网址里有一次性的钥匙，所以这里一个字都不记。 */
export async function openUrl(url: string, d: SystemDeps): Promise<void> {
  const { platform, env, run, log } = d
  const [cmd, args] = platform === 'win32' ? [`${env.SystemRoot ?? 'C:\\Windows'}\\System32\\rundll32.exe`, ['url.dll,FileProtocolHandler', url]]
    : platform === 'darwin' ? ['open', [url]]
    : ['env', [...await sessionEnv(env, run, log), 'xdg-open', url]]
  // 不接它的输出，也不在等不及时结束它：它可能就是浏览器自己
  await new Promise<void>((ok, no) => {
    const child = spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true, windowsHide: true })
    const timer = setTimeout(() => { child.unref(); ok() }, OPEN_WAIT)
    child.once('error', (e) => { clearTimeout(timer); no(Object.assign(new Error('打不开浏览器'), { code: (e as { code?: string }).code ?? 'SPAWN' })) }) // 原来的错误里带着整条命令，也就带着钥匙
    child.once('exit', (code, signal) => { clearTimeout(timer); if (code === 0) ok(); else no(Object.assign(new Error(`打开浏览器的命令没成，退出码 ${code ?? signal}`), { code: `EXIT_${code ?? signal}` })) })
  })
}
