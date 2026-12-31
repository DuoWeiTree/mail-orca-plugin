// 第 2 步：五档间隔。
import assert from 'node:assert/strict'
import test from 'node:test'
import { lab, pause } from '../lib/kit.mjs'

const t = await lab()
let n = 0
const person = () => `u${++n}@example.test`

test('五档间隔', { concurrency: true }, async (s) => {
  await s.test('下次收信的时间按设置算；仅手动没有下次', async () => {
    const w = await t.worker()
    const a = await t.account(w, { addr: person() })
    for (const every of [5, 15, 30, 60, 0]) {
      const st = await w.call('settings.save', { every })
      assert.equal(st.settings.every, every)
      const { nextAt } = st.accounts.find((x) => x.id === a.id)
      if (every === 0) assert.equal(nextAt, null)
      else assert.ok(Math.abs(nextAt - Date.now() - every * 60_000) < 1500, `${every} 分钟：${nextAt - Date.now()}`)
    }
    assert.equal((await w.call('settings.save', { every: 7 })).fail.code, 'SETTINGS')
  })
  // 把「一分钟」改成 100 毫秒，真的数它收了几次
  await Promise.all([[5, 500], [15, 1500], [30, 3000], [60, 6000], [0, null]].map(([every, ms]) => s.test(`${every} 分钟一次`, async () => {
    const w = await t.worker({ times: { minute: 100, gap: 1 } })
    await t.account(w, { addr: person() })
    await w.call('settings.save', { every })
    const from = Date.now()
    const span = ms === null ? 4000 : Math.max(4000, ms * 2.4)
    await pause(span)
    const at = w.logs.filter((l) => l.ev === 'check.done' && l.why === '定时' && Date.parse(l.t) > from + 50).map((l) => Date.parse(l.t))
    if (ms === null) return assert.equal(at.length, 0, '仅手动时不该自己收')
    const want = Math.floor(span / ms)
    assert.ok(at.length >= want - 1 && at.length <= want + 1, `${span} 毫秒里收了 ${at.length} 次，应该约 ${want} 次`)
    for (let i = 1; i < at.length; i++) assert.ok(Math.abs(at[i] - at[i - 1] - ms) < 350, `间隔 ${at[i] - at[i - 1]}`)
  })))
})
