// 到服务器上找更早的信。找到的信头也存进本机一天，这样点得开、归得进对话。
import type { SavedAccount } from '../../protocol.ts'
import type { Log } from '../log.ts'
import { idOf, type Store } from '../store.ts'
import { usesOf } from './folders.ts'
import type { Sessions } from './sessions.ts'
import { searchUids, takeHeaders } from './sync.ts'

const MOST = 50
export async function searchServer(account: SavedAccount, q: string, d: { log: Log; store: Store; sessions: Sessions }): Promise<string[]> {
  const started = Date.now()
  const word = q.trim().slice(0, 200)
  if (!word) return []
  return await d.sessions.run(account.id, 'view', '在服务器上找', async (x) => {
    const uses = usesOf(await x.list(), account.sentFolder)
    const found: string[] = []
    for (const use of ['inbox', 'sent'] as const) {
      const folder = uses.get(use)
      if (!folder) continue
      const box = await x.mailboxOpen(folder, { readOnly: true })
      const validity = String(box.uidValidity)
      if (box.exists === 0) continue
      const uids = (await searchUids(x, { or: [{ subject: word }, { from: word }, { to: word }, { body: word }] })).sort((a, b) => a - b).slice(-MOST)
      const ids = uids.map((uid) => ({ uid, id: idOf('m', account.id, folder, validity, uid) }))
      const known = d.store.folder(account.id, folder)
      if (known && known.validity !== validity) continue // 下次收信会整个重取
      await takeHeaders(x, account, { folder, use, validity }, ids.filter((m) => !d.store.mail(m.id)).map((m) => m.uid), d)
      found.push(...ids.map((m) => m.id))
    }
    d.log.info('search.server', { account: account.id, chars: word.length, found: found.length, ms: Date.now() - started })
    return found
  })
}
