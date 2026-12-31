// AI 用的命令。没有发送、删除、标已读、改设置、看密码：不是有命令但拒绝，而是这里根本拿不到那些功能。
import type { Account, Fail, Mail, Transfer } from '../../protocol.ts'
import { joined, t } from '../../ui/lang.js'
import { failText } from '../../ui/words.js'
import { MailError, toFail } from '../fail.ts'
import { describeError, type Log } from '../log.ts'
import type { Drafts } from '../mail/drafts.ts'
import type { Reader } from '../mail/read.ts'
import { bytes, framed, newMark, titled, titleOf, when, who } from '../quote.ts'
import { filesOf, people, type MailRow, type Store } from '../store.ts'
import type { Answer } from './server.ts'

/** AI 能不能下载附件。主人说不给，就改成 false：命令、用法和技能说明里的那一行（见 SKILL.md）一起没有。 */
export const AI_CAN_SAVE = true

export type AgentDeps = {
  log: Log; store: Store
  /** 只给看信和存草稿要用的那几个。 */
  reader: Pick<Reader, 'conversation' | 'full' | 'get'>
  drafts: Pick<Drafts, 'fromAi'>
  accounts: () => Account[]
  check: (account: string) => Promise<void>
  search: (account: string, q: string) => Promise<string[]>
  save: (mail: string, part: string) => Transfer
  saved: (id: string, ms: number) => Promise<Transfer | null>
}
const READ = 4000
const EACH = 1500
const CHECK_WAIT = 60_000
const SAVE_WAIT = 75_000
const usage = () => [t('cli.usage'), ...['accounts', t('cli.list'), t('cli.search'), t('cli.read'), t('cli.thread'), t('cli.check'), t('cli.draftReply'), t('cli.draftNew'), ...(AI_CAN_SAVE ? [t('cli.save')] : [])].map((s) => `  ${s}`), t('cli.cannot')].join('\n')

class Usage extends Error {}
type Flags = { rest: string[]; one: Record<string, string>; many: Record<string, string[]>; on: Set<string> }
/** 认识的才收，写错了就给用法。 */
function parse(args: string[], values: string[], switches: string[] = []): Flags {
  const f: Flags = { rest: [], one: {}, many: {}, on: new Set() }
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (!a.startsWith('--')) { f.rest.push(a); continue }
    const name = a.slice(2)
    if (switches.includes(name)) { f.on.add(name); continue }
    const value = args[++i]
    if (!values.includes(name) || value === undefined) throw new Usage()
    f.one[name] = value
    ;(f.many[name] ??= []).push(...value.split(/[,，;；]/).map((s) => s.trim()).filter(Boolean))
  }
  return f
}
const whole = (s: string | undefined, usual: number, max: number) => { if (s === undefined) return usual; const n = Number(s); if (!Number.isInteger(n) || n < 1) throw new Usage(); return Math.min(n, max) }
const like = (s: string) => `%${s.replace(/[\\%_]/g, '\\$&')}%`

export function createCommands(d: AgentDeps): (args: string[], signal: AbortSignal) => Promise<Answer> {
  const { store, reader, log } = d
  const done = (text: string): Answer => ({ is: 'done', text })
  const named = (word: string | undefined): Account[] => {
    const all = d.accounts()
    if (word === undefined) return all
    const hit = all.filter((a) => a.id === word || a.name === word || a.addr.toLowerCase() === word.toLowerCase())
    if (hit.length !== 1) throw new MailError('not-found', 'NO_MAILBOX', all.length > 0 ? t('cli.noAccount', { word, names: joined(all.map((a) => a.name)) }) : t('cli.noAccounts', { word }))
    return hit
  }
  const line = (m: MailRow, names: Map<string, string>) => {
    const n = filesOf(m.files).length
    return `${m.id} ${t(m.out ? 'cli.sent' : m.unread ? 'cli.unread' : 'cli.seen')} ${when(m.at)} ${names.get(m.account) ?? ''} ${m.out ? t('cli.to', { s: joined(people(m.tos).slice(0, 3).map(who)) }) : who({ name: m.fromName, addr: m.fromAddr })} 「${titleOf(m.subject, 200)}」${n > 0 ? ` ${t('cli.files', { n })}` : ''}`
  }
  const lines = (rows: MailRow[], none: string) => { const names = new Map(d.accounts().map((a) => [a.id, a.name])); return rows.length > 0 ? `${rows.map((m) => line(m, names)).join('\n')}\n${t('cli.others')}` : none }
  /** 上次收信到现在多久，免得 AI 把旧的当成最新的。 */
  const fresh = (some: Account[]) => { const bad = some.filter((a) => a.phase === 'failed'); return bad.length > 0 ? `\n${t('cli.stale', { list: bad.map((a) => t('cli.staleOne', { name: a.name, why: a.fail ? failText(a.fail) : '' })).join(t('semi')) })}` : '' }

  const lacks = (a: Account) => (a.missing > 0 ? t('cli.lacks', { n: a.missing }) : '')

  const card = (m: Mail, text: string, mark: string, end: string) => [
    `${m.id} ${t(m.out ? 'cli.mine' : 'cli.got')} ${when(m.at)}`,
    t(m.out ? 'let.from' : ({ yes: 'cli.fromYes', no: 'cli.fromNo', unknown: 'cli.fromUnknown' } as const)[m.verified], { s: who(m.from) }),
    ...(m.replyTo ? [t('cli.replyTo', { s: who(m.replyTo) })] : []),
    t(m.cc.length > 0 ? 'cli.toCc' : 'cli.toLine', { s: joined(m.to.map(who)) || t('cli.noTo'), cc: joined(m.cc.map(who)) }),
    t('let.subject', { s: titled(m.subject, 300) }),
    ...(m.files.length > 0 ? [t('let.attached', { s: m.files.map((f, i) => `${i + 1}. ${titled(f.name, 120, t('let.fileNoName'))}${bytes(f.size)}`).join(t('semi')) })] : []),
    ...(m.fail ? [t('cli.fail', { why: failText(m.fail) })] : []), ...(m.hidden ? [t('cli.hidden')] : []), ...(m.quoted ? [t('cli.quoted')] : []),
    framed(text || t('noText'), mark, end)
  ].join('\n')

  const all: Record<string, (args: string[]) => Promise<Answer>> = {
    async accounts(args) {
      if (args.length > 0) throw new Usage()
      const list = d.accounts()
      if (list.length === 0) return done(t('cli.none'))
      return done(list.map((a) => t('cli.account', { id: a.id, name: a.name, addr: a.addr, state: a.phase === 'failed' ? t('cli.bad', { why: a.fail ? failText(a.fail) : '' }) : t(a.phase === 'reconnecting' ? 'cli.again' : 'cli.fine'), n: a.unread, at: a.lastAt === null ? t('cli.never') : when(a.lastAt) }) + lacks(a)).join('\n'))
    },
    async list(args) {
      const f = parse(args, ['account', 'from', 'since', 'limit'], ['unread'])
      if (f.rest.length > 0) throw new Usage()
      const some = named(f.one.account)
      const where = [`use='inbox'`, 'dup=0', `account IN (${some.map(() => '?').join(',')})`]
      const v: (string | number)[] = some.map((a) => a.id)
      if (f.one.from) { where.push(`(fromName LIKE ? ESCAPE '\\' OR fromAddr LIKE ? ESCAPE '\\')`); v.push(like(f.one.from), like(f.one.from)) }
      if (f.on.has('unread')) where.push('unread=1')
      if (f.one.since) {
        const days = /^(\d{1,3})d$/.exec(f.one.since)
        const at = days ? Date.now() - Number(days[1]) * 86_400_000 : /^\d{4}-\d\d-\d\d$/.test(f.one.since) ? new Date(`${f.one.since}T00:00:00`).getTime() : NaN
        if (Number.isNaN(at)) throw new Usage()
        where.push('at>=?')
        v.push(at)
      }
      return done(lines(store.all<MailRow>(`SELECT * FROM mail WHERE ${where.join(' AND ')} ORDER BY at DESC LIMIT ?`, ...v, whole(f.one.limit, 20, 50)), t('cli.nothing')) + fresh(some))
    },
    async search(args) {
      const f = parse(args, ['account'], ['server'])
      const word = f.rest.join(' ').trim()
      if (!word) throw new Usage()
      const some = named(f.one.account)
      if (f.on.has('server')) {
        const ids: string[] = []
        const bad: string[] = []
        for (const a of some) try { ids.push(...await d.search(a.id, word)) } catch (e) { log.error('agent.search_failed', { account: a.id, error: describeError(e) }); bad.push(t('cli.nameWhy', { name: a.name, why: failText(toFail(e, 'imap')) })) }
        const rows = ids.map((id) => store.mail(id)).filter((m): m is MailRow => m !== null && m.dup === 0).sort((a, b) => b.at - a.at).slice(0, 50)
        if (rows.length === 0 && bad.length > 0) return { is: 'failed', text: t('cli.searchBad', { list: bad.join(t('semi')) }) }
        return done(lines(rows, t('cli.searchNone')) + (bad.length > 0 ? `\n${t('cli.searchSome', { list: bad.join(t('semi')) })}` : ''))
      }
      const v: (string | number)[] = some.map((a) => a.id)
      const each = word.split(/\s+/).slice(0, 5).map((w) => { v.push(...Array(8).fill(like(w))); return `(${['m.subject', 'm.snippet', 'm.fromName', 'm.fromAddr', 'm.tos', 'm.ccs', 'm.files', `coalesce(b.text,'')`].map((c) => `${c} LIKE ? ESCAPE '\\'`).join(' OR ')})` })
      const rows = store.all<MailRow>(`SELECT m.* FROM mail m LEFT JOIN body b ON b.mail=m.id WHERE m.dup=0 AND m.account IN (${some.map(() => '?').join(',')}) AND ${each.join(' AND ')} ORDER BY m.at DESC LIMIT 30`, ...v)
      return done(lines(rows, t('cli.local')))
    },
    async read(args) {
      const f = parse(args, ['more'])
      if (f.rest.length !== 1) throw new Usage()
      const from = f.one.more === undefined ? 0 : whole(f.one.more, 1, Number.MAX_SAFE_INTEGER)
      const m = await reader.full(f.rest[0]!)
      const text = m.text.slice(from, from + READ).toWellFormed()
      const end = from + text.length
      const rest = end < m.text.length ? t(m.more ? 'cli.restMore' : 'cli.rest', { from: from + 1, end, all: m.text.length, id: m.id }) : m.more ? t('cli.tooLong') : ''
      return done(`${t('cli.warn')}\n${card(m, text, newMark(), rest)}`)
    },
    async thread(args) {
      const f = parse(args, ['limit'])
      if (f.rest.length !== 1) throw new Usage()
      const { items, next } = await reader.conversation(reader.get(f.rest[0]!).conv, undefined, whole(f.one.limit, 10, 20))
      const mark = newMark()
      return done([t('cli.warn'), ...(next ? [t('cli.latest', { n: items.length })] : []), ...items.map((m) => { const text = m.text.slice(0, EACH).toWellFormed(); return card(m, text, mark, text.length < m.text.length || m.more ? t('cli.opening', { id: m.id }) : '') })].join('\n\n'))
    },
    async check(args) {
      const f = parse(args, ['account'])
      if (f.rest.length > 0) throw new Usage()
      const some = named(f.one.account)
      if (some.length === 0) return { is: 'failed', text: t('cli.none') }
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = await Promise.race([Promise.all(some.map((a) => d.check(a.id))).then(() => false), new Promise<boolean>((ok) => { timer = setTimeout(() => ok(true), CHECK_WAIT) })])
      clearTimeout(timer)
      const now = named(f.one.account)
      const text = now.map((a) => (a.phase === 'failed' ? t('cli.checkBad', { name: a.name, why: a.fail ? failText(a.fail) : '' }) : a.phase === 'idle' || a.phase === 'watching' ? t('cli.checkOk', { name: a.name, n: a.unread, lacks: lacks(a) }) : t('cli.checking', { name: a.name }))).join('\n')
      return late ? { is: 'running', text } : { is: now.every((a) => a.phase === 'failed') ? 'failed' : 'done', text }
    },
    async draft(args) {
      // 脚本把文件里的正文放在最后一个 --text 里
      const f = parse(args, ['by', 'account', 'reply', 'to', 'cc', 'subject', 'text'], ['all'])
      if (f.rest.length > 0 || f.one.text === undefined || (f.one.reply === undefined) === (f.many.to === undefined) || (f.one.reply === undefined && !f.one.subject)) throw new Usage()
      const account = f.one.reply ? undefined : named(f.one.account)
      if (account && account.length !== 1) throw new MailError('bad-input', 'WHICH', t('cli.which', { names: joined(account.map((a) => a.name)) }))
      const r = d.drafts.fromAi({ by: f.one.by ?? 'AI', ...(account ? { account: account[0]!.id } : {}), ...(f.one.reply ? { reply: f.one.reply } : {}), all: f.on.has('all'), to: f.many.to ?? [], cc: f.many.cc ?? [], ...(f.one.subject ? { subject: f.one.subject } : {}), text: f.one.text })
      return done(t('cli.drafted', { id: r.id, to: joined([...r.to, ...r.cc]) }) + (r.strangers.length > 0 ? `\n${t('cli.strangers', { s: joined(r.strangers) })}` : ''))
    },
    ...(AI_CAN_SAVE ? {
      async save(args: string[]): Promise<Answer> {
        if (args.length !== 2) throw new Usage()
        const m = reader.get(args[0]!)
        const file = filesOf(m.files)[whole(args[1], 1, 1000) - 1]
        if (!file) throw new MailError('bad-input', 'PART', '没有这个附件')
        const got = await d.saved(d.save(m.id, file.part).id, SAVE_WAIT)
        if (!got || got.status === 'failed' || got.status === 'cancelled') return { is: 'failed', text: t('cli.saveBad', { why: got?.fail ? failText(got.fail) : t('cli.stopped') }) }
        return got.status === 'done' ? done(`${got.path}\n${got.short > 0 ? `${t('cli.short', { size: bytes(got.short) })}\n` : ''}${t('cli.saved')}`) : { is: 'running', text: t('cli.saving', { got: bytes(got.got), size: bytes(got.size) }) }
      }
    } : {})
  }

  const spoken = (e: unknown): string => {
    // 自己写给 AI 看的说明比分类的那句更具体
    if (e instanceof MailError && ['NO_MAILBOX', 'WHICH'].includes(e.code)) return e.message
    if (e instanceof MailError && e.code === 'ACCOUNT') return t('cli.accountGone') // 刚被删掉
    const fail: Fail = toFail(e, 'imap')
    return failText(fail)
  }
  return async ([cmd = '', ...args]) => {
    const started = Date.now()
    let answer: Answer
    let is = 'usage'
    try {
      answer = Object.hasOwn(all, cmd) ? await all[cmd]!(args) : { is: 'failed', text: usage() }
      if (Object.hasOwn(all, cmd)) is = answer.is
    } catch (e) {
      if (e instanceof Usage) answer = { is: 'usage', text: usage() }
      else {
        is = 'failed'
        log.error('agent.command_failed', { cmd, error: describeError(e) })
        answer = { is: 'failed', text: spoken(e) }
      }
    }
    if (is === 'usage') answer = { is: 'usage', text: usage() }
    // 每条命令都留一行：做了什么、多久、怎么样。参数里可能有主题和正文，只记命令和开关的名字。
    log[is === 'done' || is === 'running' ? 'info' : 'warn']('agent.command', { cmd: cmd.slice(0, 40), flags: args.filter((a) => /^--[a-z]+$/.test(a)), id: args.find((a) => /^m_[0-9a-f]{10}$/.test(a)), is, ms: Date.now() - started })
    return answer
  }
}
