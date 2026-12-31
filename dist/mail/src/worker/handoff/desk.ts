// 把信交给 bot。
// 用「移交」（handoff），寄信人写插件自己：这样 Orca 不会叫 bot 回话，它在自己的聊天里告诉主人就完了【1.4.327 实测】。
// 0.1.0 用的是「提问」，寄信人是一个叫「邮件」的终端：Orca 会给 bot 一条回信命令，它照做了又说「通知不到」，因为那个终端里没有 agent。
import { describeError } from '../log.ts'
import type { Bot } from '../system/bots.ts'
import { askOrca, OrcaError, type OrcaDeps } from '../system/orca.ts'
import type { Store } from '../store.ts'

const FROM = 'plugin:local.mail'
/** 0.1.0 开的那个终端的标题。 */
const TITLE = '邮件'
type Rec = Record<string, unknown>
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const rec = (v: unknown): Rec => (typeof v === 'object' && v !== null ? v as Rec : {})

export type Desk = ReturnType<typeof createDesk>
export function createDesk(d: { orca: OrcaDeps; store: Store }) {
  const { orca, store } = d
  const { log } = orca
  const deskOf = (bot: Pick<Bot, 'id'>) => `desk:${bot.id}`
  const chatOf = (bot: Pick<Bot, 'id'>) => `chat:${bot.id}`
  /** 0.1.0 留下的那个「邮件」终端，现在用不着了，关掉。只关标题对得上的，免得误关别人的。 */
  const close = async (bot: Pick<Bot, 'id'>): Promise<void> => {
    const at = store.note(deskOf(bot))
    if (!at) return
    store.putNote(deskOf(bot), null)
    try {
      const { title } = rec((await askOrca(orca, ['terminal', 'show', '--terminal', at], '看旧的「邮件」终端', 15_000)).terminal)
      if (title !== TITLE) return log.info('desk.not_ours', { bot: bot.id, then: '标题变了，不关' })
      await askOrca(orca, ['terminal', 'close', '--terminal', at, '--tab'], '关旧的「邮件」终端', 15_000)
    } catch (e) {
      if (!(e instanceof OrcaError)) throw e // 原因 askOrca 已经记了；留着一个空标签页没有害处
    }
  }
  return {
    /** 交给 bot，返回这次的编号。邮件都进同一个聊天，不和主人平时的聊天混在一起。 */
    async send(bot: Bot, subject: string, bodyFile: string): Promise<string> {
      if (store.note(deskOf(bot))) void close(bot).catch((e: unknown) => log.warn('desk.close_failed', { bot: bot.id, error: describeError(e) }))
      const once = async (chat: string) => {
        const m = rec((await askOrca(orca, ['orchestration', 'send', '--to', `bot:${bot.id}`, '--from', FROM, '--chat', chat, '--type', 'handoff', '--subject', subject, '--body-file', bodyFile, '--full'], '交给 bot', 30_000)).message)
        const id = str(m.id)
        if (!id) throw new OrcaError('NO_RECEIPT', '回执里没有编号', true, Object.keys(m).join('、'))
        const at = str(m.to_handle).replace(/^orca_session_id:/, '')
        if (at && at !== 'new' && !at.startsWith('bot:')) store.putNote(chatOf(bot), at)
        return id
      }
      const chat = store.note(chatOf(bot))
      try {
        return await once(chat ?? 'new')
      } catch (e) {
        if (!chat || !(e instanceof OrcaError) || !(e.code === 'bot_chat_not_found' || /has ended: its chat was closed|has no chat/.test(e.said))) throw e
        log.info('desk.chat_gone', { bot: bot.id, code: e.code, then: '开一个新聊天再交' })
        store.putNote(chatOf(bot), null)
        return once('new')
      }
    },
    /** 这一封 bot 看过没有。Orca 自己记着读没读，不用 bot 回话。查不到这一封是 null。 */
    async seen(bot: Pick<Bot, 'id'>, request: string): Promise<boolean | null> {
      const chat = store.note(chatOf(bot))
      if (!chat) return null
      const { messages } = await askOrca(orca, ['orchestration', 'inbox', '--terminal', `orca_session_id:${chat}`, '--full', '--limit', '100'], '看 bot 读了没有', 20_000)
      const m = (Array.isArray(messages) ? messages as Rec[] : []).find((x) => str(x.id) === request)
      return m ? m.read === 1 || m.read === true : null
    },
    close
  }
}
