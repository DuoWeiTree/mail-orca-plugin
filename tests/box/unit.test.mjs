// 把 tests/unit 里的单元测试放进真的后台程序里跑。
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import test, { before } from 'node:test'
import { lab, ROOT } from '../lib/kit.mjs'

const t = await lab({ server: false })
let w
before(async () => { w = await t.worker({ main: 'tests/lib/unit-worker.ts' }) })
for (const f of readdirSync(path.join(ROOT, 'tests/unit')).sort()) test(f, async (s) => {
  const all = await w.call('run', f)
  assert.ok(all.length > 0, '一条都没有')
  for (const c of all) await s.test(c.name, () => { if (c.error) throw new Error(c.error.split('\n').slice(0, 12).join('\n')) })
})
