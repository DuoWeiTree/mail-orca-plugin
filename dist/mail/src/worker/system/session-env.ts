// Linux 上 Orca 不把屏幕编号传给插件后台，要向系统问；问不到就空着，由打开的命令自己报错。
import { describeError, type Log } from '../log.ts'
import type { Run } from './run.ts'

const NAMES = ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_CURRENT_DESKTOP', 'XDG_RUNTIME_DIR']
export async function sessionEnv(env: Record<string, string | undefined>, run: Run, log?: Log): Promise<string[]> {
  if (env.DISPLAY || env.WAYLAND_DISPLAY) return []
  try {
    const r = await run('systemctl', ['--user', 'show-environment'], { timeoutMs: 5_000 })
    const got = r.code === 0 ? r.stdout.split('\n').filter((l) => NAMES.includes(l.split('=')[0]!)) : []
    if (!got.some((l) => /DISPLAY=/.test(l))) log?.warn('screen.unknown', { code: r.code, stderr: r.stderr.slice(0, 200) })
    return got
  } catch (e) {
    log?.warn('screen.unknown', { error: describeError(e) })
    return []
  }
}
