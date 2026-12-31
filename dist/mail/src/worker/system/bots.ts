// 问 Orca 本机有哪些 bot。只读。别的电脑上的不列，只给个数。
import { askOrca, OrcaError, type OrcaDeps } from './orca.ts'

export type Bot = { id: string; name: string; paused: boolean }
type Raw = { id?: unknown; name?: unknown; paused?: unknown; server?: unknown }
export async function listBots(d: OrcaDeps): Promise<{ bots: Bot[]; elsewhere: number }> {
  const { bots } = await askOrca(d, ['bot', 'list'], '列 bot', 15_000) as { bots?: Raw[] }
  if (!Array.isArray(bots)) throw new OrcaError('NO_BOTS', 'Orca 没有给出 bot 列表', false, '')
  const all = bots.filter((b): b is Raw & { id: string; name: string } => typeof b.id === 'string' && typeof b.name === 'string')
  return { bots: all.filter((b) => !b.server).map((b) => ({ id: b.id, name: b.name, paused: b.paused === true })), elsewhere: all.filter((b) => b.server).length }
}
