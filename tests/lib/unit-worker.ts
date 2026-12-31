// 单元测试的入口：当成一个插件后台被拉起来，所以跑在和正式插件一模一样的环境里。
import type { OrcaWorkerApi } from 'orca/worker'
import { cases } from './mini.ts'
export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('run', async (input: unknown) => {
    cases.length = 0
    await import(`../unit/${String(input)}`)
    const out: { name: string; error: string | null }[] = []
    for (const c of [...cases]) {
      try { await c.run(); out.push({ name: c.name, error: null }) } catch (e) { out.push({ name: c.name, error: e instanceof Error ? e.stack ?? e.message : String(e) }) }
    }
    return out
  })
}
