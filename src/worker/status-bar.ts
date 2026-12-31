// Orca 底部状态栏的小图标。有它在，Orca 会让后台一直运行，定时收信才有用。
import type { State } from '../protocol.ts'

export type StatusItem = { id: 'status'; text: string; tone: 'neutral' | 'accent' | 'warning' | 'danger'; tooltip: string }
const item = (text: string, tone: StatusItem['tone'], tip: string): StatusItem => ({ id: 'status', text, tone, tooltip: `邮件：${tip}`.slice(0, 256) })

export function statusItem(s: State, trouble: { failed: number; unsure: number; sending: number }): StatusItem {
  if (s.pending.length > 0) return item('要确认', 'warning', `${s.pending.length > 1 ? `有 ${s.pending.length} 件事` : '有一件事'}等你在面板上点一下，点这里打开`)
  if (s.accounts.length === 0 && s.broken.length === 0) return item('', 'neutral', '还没有添加邮箱')
  const bad = s.accounts.filter((a) => a.phase === 'failed')
  if (bad.length > 0) return item('要处理', 'danger', `「${bad[0]!.name}」收不了信，打开面板看原因`)
  if (s.broken.some((b) => b.what === 'config')) return item('要处理', 'danger', '设置文件坏了，已经换成新的，要重新添加邮箱。旧的还留着')
  if (s.broken.length > 0) return item('要处理', 'warning', '本机的邮件库坏了，已经换成新的。信会重新取，没发出的草稿可能丢了')
  if (s.handoff.problem === 'bot-gone') return item('要处理', 'danger', '原来的 bot 不在了，已改回静默收信。请重新选 bot')
  if (s.hushing) return item('切换中', 'accent', '正在切到静默，新信已经不交给 bot 了')
  if (s.eventCheck) return item('触发停着', 'warning', s.eventCheck === 'checking' ? '事件触发暂时停着，在等核对，新信先不交给 bot' : '事件触发停着，没核对上。重开 Orca 再试，或者重新开启')
  if (trouble.unsure > 0) return item('要处理', 'warning', '有信不确定有没有发出，打开面板看一下')
  if (trouble.failed > 0) return item('没发出', 'warning', `有 ${trouble.failed} 封信没发出去`)
  if (trouble.sending > 0) return item('发送中', 'accent', '正在发信')
  if (s.accounts.some((a) => a.phase === 'reconnecting')) return item('重连中', 'warning', '连不上，正在自动重试')
  if (s.handoff.problem === 'cli') return item('没交成', 'warning', `有 ${s.handoff.waiting} 封信没交给 bot，会自动再试`)
  if (s.handoff.problem === 'bot-paused') return item('bot 停着', 'warning', `攒了 ${s.handoff.waiting} 封信，等 bot 恢复再交`)
  if (s.handoff.problem === 'unread') return item('bot 没看信', 'warning', '信交给 bot 15 分钟了，它还没看')
  const unread = s.accounts.reduce((n, a) => n + a.unread, 0)
  const codes = s.settings.mode === 'event' && s.blockedCodes > 0 ? `。${s.blockedCodes} 封像验证码，没交给 bot` : ''
  return unread > 0 ? item(`${unread > 999 ? '999+' : unread} 封未读`, 'neutral', `${unread} 封未读${codes}`) : item('', 'neutral', `没有未读${codes}`)
}
