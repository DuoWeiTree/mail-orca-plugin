// 攒批和交付。先记下「正在交」再交，交到了才划掉：中途断了就再交一次，宁可重复，不漏。
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Settings, State } from '../../protocol.ts'
import { describeError, errorCode, type Log } from '../log.ts'
import { wroteTo } from '../mail/people.ts'
import type { Reader } from '../mail/read.ts'
import { DAY } from '../mail/sync.ts'
import type { MailRow, Store } from '../store.ts'
import type { Bot } from '../system/bots.ts'
import { OrcaError } from '../system/orca.ts'
import type { Times } from '../times.ts'
import type { Desk } from './desk.ts'
import { codeVerdict } from './filter.ts'
import type { Gate, GateRow } from './gate.ts'
import { bodyOf, EACH, LIST_FROM, subjectOf, type Item } from './text.ts'

/** 每个 bot 每小时最多交几次，写死，不给改。 */
export const BOT_HOUR = 20
/** 其中没往来过的人合起来最多用几次，剩下的留给往来过的人。发信地址随便就能换一个，光按人限挡不住。 */
export const STRANGER_HOUR = 15
/** 一次最多带几封，再多的下一次交。攒着的再多也只读这么多进内存。 */
const MOST = 150
type Problem = State['handoff']['problem']
type BatchRow = { id: string; bot: string; at: number; state: string; request: string; answered: number; count: number }

export type Post = ReturnType<typeof createPost>
export function createPost(d: {
  log: Log; times: Times; store: Store; gate: Gate; desk: Desk; reader: Pick<Reader, 'ensure' | 'show'>; dir: string
  settings: () => Settings; /** 副驾驶只是暂时停着：攒着的留着，不算切回静默。 */ paused: () => boolean; /** 收到信的邮箱的地址。 */ address: (account: string) => string; bots: () => Promise<Bot[]>
  /** 这一刻 AI 技能装没装。没装就不叫 bot 用它存草稿。 */
  skill: () => boolean
  /** bot 被删了：退回静默收信。这期间人已经换了 bot 就不退，返回 false。 */
  fallBack: (gone: string) => Promise<boolean>
  onChange: () => void
}) {
  const { log, times, store, gate } = d
  let timer: ReturnType<typeof setTimeout> | undefined
  let running: Promise<void> | null = null
  let again = false
  let stopped = false
  let problem: Problem = store.note('problem') === 'bot-gone' ? 'bot-gone' : null
  /** 没交成以后，到这个时候才再试。 */
  let notBefore = 0
  let tries = 0
  let missingSince: number | null = null
  let askedAt = 0

  const say = (next: Problem) => {
    if (problem === next) return
    log[next ? 'warn' : 'info']('handoff.problem', { was: problem, now: next })
    problem = next
    store.putNote('problem', next === 'bot-gone' ? next : null)
    d.onChange()
  }
  const step = (list: readonly number[], n: number) => list[Math.min(n, list.length - 1)]!
  /** 最近一小时里交过的次数够不够上限；够了就返回什么时候能再交。 */
  const freeAt = (sql: string, key: string, max: number): number => (store.all<{ at: number }>(sql, key, Date.now() - times.hour)[max - 1]?.at ?? -times.hour) + times.hour
  const BY_BOT = `SELECT at FROM batch WHERE bot=? AND at>? AND state='sent' ORDER BY at DESC`
  /** 整批都是没往来过的人的，才算用掉他们的份额。 */
  const BY_STRANGERS = `SELECT at FROM batch b WHERE bot=? AND at>? AND state='sent' AND NOT EXISTS (SELECT 1 FROM gate g WHERE g.batch=b.id AND (g.known=1 OR g.passed=1)) ORDER BY at DESC`
  /** 还有信等着、但这一小时已经交够次数的人，和各自什么时候能再交。 */
  const crowded = (max: number) => store.all<{ who: string; at: number }>(
    `SELECT who, at FROM (SELECT who, at, row_number() OVER (PARTITION BY who ORDER BY at DESC) k FROM (SELECT DISTINCT g.who, b.id, b.at FROM gate g JOIN batch b ON b.id=g.batch WHERE b.state='sent' AND b.at>?))
     WHERE k=? AND who IN (SELECT who FROM gate WHERE state='waiting' AND passed=0)`, Date.now() - times.hour, max).map((r) => ({ who: r.who, at: r.at + times.hour }))

  /** 现在该交哪些；都不到时候就返回下次什么时候看。只用库来数和排，攒了几千封也不全读出来。 */
  const due = (s: Settings): { rows: GateRow[]; next: number } => {
    const now = Date.now()
    const all = store.get<{ n: number; passed: number }>(`SELECT count(*) n, coalesce(sum(passed),0) passed FROM gate WHERE state='waiting'`)!
    if ((s.mode === 'event' ? all.n : all.passed) === 0 || !s.bot) return { rows: [], next: Infinity }
    if (notBefore > now) return { rows: [], next: notBefore }
    const busy = freeAt(BY_BOT, s.bot.id, BOT_HOUR)
    if (busy > now) { log.info('handoff.bot_limit', { bot: s.bot.id, waiting: all.n, untilMs: busy - now }); return { rows: [], next: busy } }
    let next = Infinity
    const over = s.mode === 'event' ? crowded(s.batch.perSenderHour).filter((c) => c.at > now) : []
    for (const c of over) {
      next = Math.min(next, c.at)
      const held = store.run(`UPDATE gate SET held=1 WHERE state='waiting' AND passed=0 AND held=0 AND who=?`, c.who)
      if (held > 0) log.info('handoff.sender_limit', { count: held, untilMs: c.at - now })
    }
    const strangers = freeAt(BY_STRANGERS, s.bot.id, STRANGER_HOUR)
    if (strangers > now && s.mode === 'event') {
      next = Math.min(next, strangers)
      const held = store.run(`UPDATE gate SET held=1 WHERE state='waiting' AND passed=0 AND known=0 AND held=0`)
      if (held > 0) log.info('handoff.stranger_limit', { count: held, untilMs: strangers - now, then: '没往来过的人这一小时的份额用完了，剩下的次数留给往来过的人' })
    }
    const may = `state='waiting' AND (passed=1 OR (?=1 AND who NOT IN (SELECT value FROM json_each(?)) AND (known=1 OR ?=1)))`
    const v = [s.mode === 'event' ? 1 : 0, JSON.stringify(over.map((c) => c.who)), strangers > now ? 0 : 1]
    const ready = store.get<{ n: number; passed: number; since: number | null }>(`SELECT count(*) n, coalesce(sum(passed),0) passed, min(since) since FROM gate WHERE ${may}`, ...v)!
    if (ready.n === 0) return { rows: [], next }
    const at = ready.passed > 0 || ready.n >= s.batch.max ? now : ready.since! + s.batch.waitMinutes * times.minute
    if (at > now) return { rows: [], next: Math.min(next, at) }
    // 人点了要交的在前，往来过的人在前，然后每个人轮流来一封：谁发得多也挤不掉别人
    const rows = store.all<GateRow>(`SELECT * FROM (SELECT *, row_number() OVER (PARTITION BY who ORDER BY since, at, mail) turn FROM gate WHERE ${may}) ORDER BY passed DESC, known DESC, turn, since, at, mail LIMIT ${MOST}`, ...v)
    return { rows, next: now }
  }
  const later = (why: Problem, wait: number, about: Record<string, unknown>) => {
    notBefore = Date.now() + wait
    log.warn('handoff.later', { because: why, retryMs: wait, waiting: gate.counts().waiting, ...about })
    say(why)
  }

  /** bot 还在不在、停没停。不能交就排好下次什么时候再看，返回 null。 */
  const findBot = async (want: { id: string; name: string }): Promise<Bot | null> => {
    let all: Bot[]
    try {
      all = await d.bots()
    } catch (e) {
      later('cli', step(times.handRetry, tries++), { step: '列 bot', code: errorCode(e), tries, error: describeError(e) })
      return null
    }
    const bot = all.find((b) => b.id === want.id)
    if (bot) {
      if (missingSince !== null) log.info('handoff.bot_back', { bot: want.id, missingMs: Date.now() - missingSince })
      missingSince = null
      if (!bot.paused) return bot
      later('bot-paused', times.paused, { bot: want.id })
      return null
    }
    missingSince ??= Date.now()
    const missing = Date.now() - missingSince
    if (missing < times.gone) {
      notBefore = Date.now() + times.missing
      log.warn('handoff.bot_missing', { bot: want.id, missingMs: missing, then: '再找找，免得误判' })
      return null
    }
    log.error('handoff.bot_gone', { bot: want.id, missingMs: missing, waiting: gate.counts().waiting, then: '退回静默，攒着的留着，等人重新选 bot' })
    missingSince = null
    say('bot-gone')
    if (!(await d.fallBack(want.id))) { say(null); again = true } // 找的工夫里人换了 bot：照新的来
    return null
  }

  const prepare = async (rows: GateRow[]): Promise<{ row: GateRow; item: Item }[]> => {
    const mails = new Map(rows.map((r) => [r.mail, store.mail(r.mail)]))
    const lost = rows.filter((r) => !mails.get(r.mail))
    if (lost.length > 0) { log.info('handoff.mail_gone', { count: lost.length, because: '还没交，信就不在本机了：在别处删掉了，或者库满了被清掉' }); for (const r of lost) store.run('DELETE FROM gate WHERE mail=?', r.mail) }
    const here = rows.map((r) => ({ row: r, m: mails.get(r.mail) })).filter((x): x is { row: GateRow; m: MailRow } => !!x.m)
    // 封数太多和太早的只列出来，用不着正文，也就不去取、不占内存
    const bare = here.length >= LIST_FROM
    const old = (m: MailRow) => Date.now() - m.at > DAY
    const fails = new Map((await Promise.all([...Map.groupBy(here.map((x) => x.m).filter((m) => !bare && !old(m)), (m) => m.account).values()].map((some) => d.reader.ensure([...some])))).flatMap((f) => [...f]))
    const out: { row: GateRow; item: Item }[] = []
    for (const { row, m } of here) {
      const mail = d.reader.show(m, store.body(m.id), fails.get(m.id) ?? null, EACH * 4)
      // 信头里看不出的验证码，交之前再对正文查一遍。人点了要交的不拦
      const code = row.passed ? null : codeVerdict([mail.text, m.snippet], 'Body', m, d.settings().filter.allow)
      if (code) { gate.block([row.mail], code); log.info('handoff.code_found', { mail: row.mail, detail: code.detail }); continue }
      const tie = gate.known(m) ? 'known' : m.verified === 'no' && wroteTo(store, m.account, m.fromAddr) ? 'posed' : store.get('SELECT 1 FROM mail WHERE fromAddr=? AND id<>? AND (at<? OR (at=? AND id<?)) LIMIT 1', m.fromAddr, m.id, m.at, m.at, m.id) ? 'before' : 'first'
      out.push({ row, item: { mail, box: d.address(m.account), tie, old: old(m), again: row.again === 1, bare, ...(row.held ? { held: row.who } : {}) } })
    }
    return out
  }

  const deliver = async (rows: GateRow[], want: { id: string; name: string }): Promise<void> => {
    const bot = await findBot(want)
    if (!bot || stopped) return
    const ready = await prepare(rows)
    // 取正文时人可能切回了静默、换了 bot、或者移走了邮箱：重新看一遍再说
    const s = d.settings()
    const still = new Set(ready.filter((x) => store.get(`SELECT 1 FROM gate WHERE mail=? AND state='waiting'`, x.row.mail)).map((x) => x.row.mail))
    if (stopped || s.bot?.id !== bot.id || ready.some((x) => !still.has(x.row.mail) || (s.mode !== 'event' && !x.row.passed))) { log.info('handoff.changed', { then: '重新算一遍' }); again = true; return }
    if (ready.length === 0) { again = true; return }
    const id = `b_${randomBytes(5).toString('hex')}`
    const file = path.join(d.dir, `${id}.txt`)
    const started = Date.now()
    // 写不下的不算交到，留着，下一次再交
    const skill = d.skill()
    const { text, listed: ids } = bodyOf(ready.map((x) => x.item), skill)
    const items = ready.map((x) => x.item).filter((i) => ids.includes(i.mail.id))
    const back = (state: string, unsure: boolean) => store.together(() => {
      store.run('UPDATE batch SET state=? WHERE id=?', state, id)
      for (const m of ids) store.run(`UPDATE gate SET state='waiting', batch=NULL, again=max(again,?) WHERE mail=?`, unsure ? 1 : 0, m)
    })
    store.together(() => {
      store.run('INSERT INTO batch VALUES(?,?,?,?,?,0,?)', id, bot.id, started, 'sending', '', ids.length)
      for (const m of ids) store.run(`UPDATE gate SET state='sending', batch=? WHERE mail=?`, id, m)
    })
    log.info('handoff.sending', { batch: id, bot: bot.id, count: ids.length, left: ready.length - ids.length, mails: ids.slice(0, 50), chars: text.length, skill: skill ? '装了，请 bot 存草稿' : '没装，只请 bot 整理要点' })
    try {
      fs.mkdirSync(d.dir, { recursive: true, mode: 0o700 })
      fs.writeFileSync(file, text, { mode: 0o600 })
      const request = await d.desk.send(bot, subjectOf(items), file)
      if (stopped) return // 库可能已经关了；下次启动会当「说不准」再交一次
      store.together(() => {
        store.run(`UPDATE batch SET state='sent', request=?, at=? WHERE id=?`, request, Date.now(), id)
        for (const m of ids) store.run(`UPDATE gate SET state='sent' WHERE mail=?`, m)
      })
      log.info('handoff.sent', { batch: id, bot: bot.id, count: ids.length, request, ms: Date.now() - started, tries: tries + 1 })
      tries = 0
      askedAt = 0
      say(null)
    } catch (e) {
      if (stopped) return
      const unsure = !(e instanceof OrcaError) || e.unsure
      back('failed', unsure)
      if (d.settings().mode !== 'event' && !d.paused() && problem !== 'bot-gone') gate.drop('没交成，这时已经切回静默')
      if (e instanceof OrcaError && (e.code === 'bot_paused' || /\bis paused\b/.test(e.said))) return later('bot-paused', times.paused, { batch: id, bot: bot.id })
      later('cli', step(times.handRetry, tries++), { step: '交给 bot', batch: id, code: errorCode(e), unsure, tries, ms: Date.now() - started, error: describeError(e) })
    } finally {
      fs.rmSync(file, { force: true })
    }
  }

  const lastSent = () => store.get<BatchRow>(`SELECT * FROM batch WHERE state='sent' ORDER BY at DESC LIMIT 1`)
  /** 最近交的那一次，过了 15 分钟 bot 还没看就提醒。只提醒，不重发。 */
  const checkSeen = async (): Promise<number> => {
    const b = lastSent()
    if (!b || b.answered || Date.now() - b.at > DAY || problem === 'bot-gone') return Infinity
    const next = Math.max(b.at, askedAt) + times.answer
    if (next > Date.now()) return next
    askedAt = Date.now()
    try {
      const seen = await d.desk.seen({ id: b.bot }, b.request)
      if (stopped) return Infinity
      if (seen !== false) {
        store.run('UPDATE batch SET answered=1 WHERE id=?', b.id)
        log[seen ? 'info' : 'warn'](seen ? 'handoff.seen' : 'handoff.seen_unknown', { batch: b.id, bot: b.bot, waitedMs: Date.now() - b.at, ...(seen === null && { because: '那个聊天里查不到这一封，可能聊天关了', then: '不提醒，也不再查' }) })
        if (problem === 'unread') say(null)
        return Infinity
      }
      log.warn('handoff.unread', { batch: b.id, bot: b.bot, waitedMs: Date.now() - b.at, then: '提醒人，不自动重发' })
      if (problem === null) say('unread')
    } catch (e) {
      log.warn('handoff.seen_failed', { batch: b.id, code: errorCode(e), error: describeError(e) })
    }
    return askedAt + times.answer
  }

  const round = async () => {
    let next = Infinity
    do {
      again = false
      const s = d.settings()
      const now = due(s)
      next = now.next
      if (now.rows.length > 0 && s.bot) { await deliver(now.rows, s.bot); d.onChange(); again = true }
    } while (again && !stopped)
    if (stopped) return
    next = Math.min(next, await checkSeen())
    if (stopped || next === Infinity) return
    clearTimeout(timer)
    timer = setTimeout(kick, Math.min(Math.max(next - Date.now(), 20), 3_600_000))
  }
  function kick(): void {
    if (stopped) return
    clearTimeout(timer)
    if (running) { again = true; return }
    running = round().catch((e: unknown) => {
      log.error('handoff.crashed', { error: describeError(e) })
      if (!stopped) timer = setTimeout(kick, step(times.handRetry, 0))
    }).finally(() => { running = null })
  }

  return {
    /** 启动时：上次停在「正在交」的，说不准交到没有，再交一次。 */
    start() {
      fs.rmSync(d.dir, { recursive: true, force: true })
      const n = store.together(() => {
        store.run(`UPDATE batch SET state='failed' WHERE state='sending'`)
        return store.run(`UPDATE gate SET state='waiting', batch=NULL, again=1 WHERE state='sending'`)
      })
      if (n > 0) log.warn('handoff.recovered', { count: n, because: '上次交到一半就停了，说不准交到没有', then: '再交一次' })
      kick()
    },
    kick,
    /** 人换了设置：马上再试，不等上次排的时间。 */
    retry() { notBefore = 0; tries = 0; missingSince = null; if (problem !== 'unread') say(null); kick() },
    state: (): State['handoff'] => ({ waiting: gate.counts().waiting, lastAt: lastSent()?.at ?? null, problem }),
    stop() { stopped = true; clearTimeout(timer) }
  }
}
