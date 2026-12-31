// Orca 底部状态栏的小图标。有它在，Orca 会让后台一直运行，定时收信才有用。
import type { State } from '../protocol.ts'
import { t } from '../ui/lang.js'

export type StatusItem = { id: 'status'; text: string; tone: 'neutral' | 'accent' | 'warning' | 'danger'; tooltip: string }
const item = (text: string, tone: StatusItem['tone'], tip: string): StatusItem => ({ id: 'status', text, tone, tooltip: t('bar', { s: tip }).slice(0, 256) })

export function statusItem(s: State, trouble: { failed: number; unsure: number; sending: number }): StatusItem {
  if (s.pending.length > 0) return item(t('bar.confirm'), 'warning', s.pending.length > 1 ? t('bar.confirmN', { n: s.pending.length }) : t('bar.confirm1'))
  if (s.accounts.length === 0 && s.broken.length === 0) return item('', 'neutral', t('bar.none'))
  const bad = s.accounts.filter((a) => a.phase === 'failed'), n = s.handoff.waiting
  if (bad.length > 0) return item(t('bar.todo'), 'danger', t('bar.failed', { name: bad[0]!.name }))
  if (s.broken.some((b) => b.what === 'config')) return item(t('bar.todo'), 'danger', t('bar.config'))
  if (s.broken.length > 0) return item(t('bar.todo'), 'warning', t('bar.store'))
  if (s.handoff.problem === 'bot-gone') return item(t('bar.todo'), 'danger', t('bar.botGone'))
  if (s.hushing) return item(t('bar.hushing'), 'accent', t('bar.hushing.tip'))
  if (s.eventCheck) return item(t('bar.held'), 'warning', t(s.eventCheck === 'checking' ? 'bar.checking' : 'bar.unchecked'))
  if (trouble.unsure > 0) return item(t('bar.todo'), 'warning', t('bar.unsure'))
  if (trouble.failed > 0) return item(t('bar.unsent'), 'warning', t('bar.unsent.tip', { n: trouble.failed }))
  if (trouble.sending > 0) return item(t('bar.sending'), 'accent', t('bar.sending.tip'))
  if (s.accounts.some((a) => a.phase === 'reconnecting')) return item(t('bar.again'), 'warning', t('bar.again.tip'))
  if (s.handoff.problem === 'cli') return item(t('bar.cli'), 'warning', t('bar.cli.tip', { n }))
  if (s.handoff.problem === 'bot-paused') return item(t('bar.paused'), 'warning', t('bar.paused.tip', { n }))
  if (s.handoff.problem === 'unread') return item(t('bar.unread'), 'warning', t('bar.unread.tip'))
  const unread = s.accounts.reduce((sum, a) => sum + a.unread, 0), codes = s.settings.mode === 'event' ? s.blockedCodes : 0
  if (unread === 0) return item('', 'neutral', codes > 0 ? t('bar.emptyCodes', { codes }) : t('bar.empty'))
  return item(t('bar.new', { n: unread > 999 ? '999+' : unread }), 'neutral', codes > 0 ? t('bar.newCodes', { n: unread, codes }) : t('bar.new', { n: unread }))
}
