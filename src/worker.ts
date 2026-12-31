// 后台进程的入口：只做接线，具体的事都在 src/worker/ 里。
import dns from 'node:dns'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { AccountInput, Answer, CallName, Calls, Fail, Place, Settings, State } from './protocol.ts'
import { createCommands } from './worker/agent/commands.ts'
import { serveAgent } from './worker/agent/server.ts'
import { createSkill, SKILL } from './worker/agent/skill-link.ts'
import { createConfig, MAX_WATCHED, mergeSettings, normalize, rebound, sameAddr, texts } from './worker/config.ts'
import { MailError, toFail } from './worker/fail.ts'
import { createPending } from './worker/pending.ts'
import { createRest, giveBack } from './worker/memory.ts'
import { createDesk } from './worker/handoff/desk.ts'
import { createGate } from './worker/handoff/gate.ts'
import { createPost } from './worker/handoff/post.ts'
import { createLog, describeError, errorCode } from './worker/log.ts'
import { createChecker, type Checker } from './worker/mail/checker.ts'
import { canPush, createConnect, type Who } from './worker/mail/connect.ts'
import { createDrafts } from './worker/mail/drafts.ts'
import { createFiles } from './worker/mail/files.ts'
import { createOutbox } from './worker/mail/outbox.ts'
import { createReader } from './worker/mail/read.ts'
import { searchServer } from './worker/mail/search.ts'
import { createSessions } from './worker/mail/sessions.ts'
import { tidyStore } from './worker/mail/sync.ts'
import { createTrash } from './worker/mail/trash.ts'
import { usesOf } from './worker/mail/folders.ts'
import { createLanguage, systemLocale } from './worker/language.ts'
import { createWatcher } from './worker/mail/watcher.ts'
import { DOMESTIC, guess } from './worker/providers.ts'
import { lang, t } from './ui/lang.js'
import { statusItem, type StatusItem } from './worker/status-bar.ts'
import { brokenFiles, openStore } from './worker/store.ts'
import { listBots } from './worker/system/bots.ts'
import { findDownloads } from './worker/system/downloads.ts'
import { openFolder, openUrl } from './worker/system/open.ts'
import { askOrca } from './worker/system/orca.ts'
import { pick, sweepPicks } from './worker/system/picker.ts'
import { createRouter, readSystemProxy } from './worker/system/proxy.ts'
import { failed as commandFailed, run } from './worker/system/run.ts'
import { readTimes } from './worker/times.ts'
import { limitVault } from './worker/vault.ts'
import { accountAsks, accountChanges, describeChanges, settingAsks, settingChanges } from './worker/web/rules.ts'
import { createWeb, type From } from './worker/web/server.ts'

const TELL_EVERY = 100
const PROXY_TTL = 60_000

let stop: (() => Promise<void>) | null = null

export default function activate(orca: OrcaWorkerApi): void {
  const home = process.env.MAIL_ORCA_HOME || os.homedir()
  const dataDir = process.env.MAIL_ORCA_HOME || path.join(home, '.mail-orca')
  const log = createLog({ dir: path.join(dataDir, 'logs'), echo: (line) => orca.log(line) })
  const manifest = path.resolve(import.meta.dirname, '../orca-plugin.json')
  let version = ''
  try {
    version = String((JSON.parse(fs.readFileSync(manifest, 'utf8')) as { version?: unknown }).version ?? '')
    if (!version) log.error('version.unreadable', { file: manifest, because: '里面没有 version', then: '界面写 v?' })
  } catch (e) { log.error('version.unreadable', { file: manifest, code: errorCode(e), error: describeError(e), then: '界面写 v?，别的照常' }) }
  log.info('worker.start', { version, pid: process.pid, node: process.versions.node, bun: process.versions.bun, platform: `${os.platform()} ${os.release()}`, granted: orca.grantedCapabilities })
  const times = readTimes(process.env)
  if (process.env.MAIL_ORCA_TIMES) log.warn('times.changed', { by: 'MAIL_ORCA_TIMES' })
  const system = { platform: process.platform, env: process.env, run, log }
  let stopped = false

  // ---------- 本机存的 ----------
  const { secrets } = orca
  const store = openStore({ dir: dataDir, log })
  let broken = brokenFiles(dataDir)
  /** 交完一批、下完一个大附件、发完一封以后，把用完的内存还回去。 */
  const rest = createRest(() => { if (!stopped) giveBack(store) }, times.rest)
  const vault = limitVault(log, times.vault)
  const config = createConfig({
    dir: dataDir, log, vouchRetry: times.vouchRetry, onChecked: () => { void inTurn('副驾驶核对过了', resume).catch((e: unknown) => log.error('event.resume_failed', { error: describeError(e) })) },
    secrets: {
      protection: () => vault('protection', null, async () => (await orca.host.call('secrets.protection')).status),
      get: (k) => vault('get', k, async () => (await secrets.get(k)) ?? null),
      set: (k, v) => vault('set', k, async () => { await secrets.set(k, v) }),
      delete: (k) => vault('delete', k, async () => { await secrets.delete(k) })
    }
  })

  /** 设置读完以前，面板和 AI 的请求都等一等：不然会答「还没有邮箱」。 */
  let settingsRead: () => void = () => {}
  const ready = new Promise<void>((ok) => { settingsRead = ok })

  // ---------- 有变化就告诉界面 ----------
  let rev = Date.now()
  let telling: ReturnType<typeof setTimeout> | undefined
  let shown = ''
  /** 状态栏那一项上临时要说的话。 */
  let hint: StatusItem | null = null
  let hintTimer: ReturnType<typeof setTimeout> | undefined
  const changed = () => {
    if (stopped) return
    rev = Math.max(rev + 1, Date.now())
    telling ??= setTimeout(() => {
      telling = undefined
      if (stopped) return
      try {
        orca.panels.post('changed', { rev })
        const count = store.get<{ failed: number; unsure: number; sending: number }>(`SELECT coalesce(sum(phase IN ('failed','partly')),0) failed, coalesce(sum(phase='unsure'),0) unsure, coalesce(sum(phase='sending'),0) sending FROM draft`)!
        const item = hint ?? statusItem(state(), count)
        if (JSON.stringify(item) === shown) return
        shown = JSON.stringify(item)
        orca.host.call('statusBar.update', item).catch((e: unknown) => log.warn('status_bar.failed', { error: describeError(e) }))
      } catch (e) {
        log.error('tell.failed', { error: describeError(e) })
      }
    }, TELL_EVERY)
  }

  /** 界面、状态栏、写给 bot 的信用哪种话。 */
  const language = createLanguage({ log, choice: () => config.settings().language, upgraded: config.upgraded, note: store.note, putNote: store.putNote, system: () => systemLocale(system), onChange: () => changed() })

  /** 给 AI 用的技能。人点过「安装」才往技能文件夹里放。 */
  const skill = createSkill({ source: path.resolve(import.meta.dirname, '../skills', SKILL), home, choice: path.join(dataDir, 'ai-skill.json'), record: path.join(dataDir, 'agent', 'skill.json'), log })

  /** 等人在面板上点一次才做的事。 */
  const pending = createPending({ log, keep: times.confirm, onChange: changed })

  // ---------- 连服务器 ----------
  let proxy: { at: number; settings: ReturnType<typeof readSystemProxy> } | null = null
  const router = createRouter({
    lookup: async (host) => (await dns.promises.lookup(host, { all: true })).map((a) => a.address),
    proxy: () => {
      if (!proxy || Date.now() - proxy.at > PROXY_TTL) {
        const settings = readSystemProxy({ platform: process.platform, env: process.env, run: async (cmd, args) => { const r = await run(cmd, args, { timeoutMs: 5_000, log }); if (r.code !== 0) throw commandFailed(cmd, r); return r.stdout } })
        proxy = { at: Date.now(), settings }
        settings.then((s) => log[s.note ? 'warn' : 'info']('proxy.settings', { from: s.from, https: s.https ? new URL(s.https).host : null, note: s.note }), (e: unknown) => log.error('proxy.failed', { error: describeError(e) }))
      }
      return proxy.settings
    }
  })
  const connect = createConnect({ log, times, version: version || 'unknown', route: async (host) => (DOMESTIC.test(host) ? { proxy: null, why: '国内的邮箱，不走代理' } : router.route(new URL(`https://${host}`))) })
  const sessions = createSessions({ log, times, connect, who: (id) => config.account(id), password: (id) => config.password(id) })
  const checker: Checker = createChecker({ log, times, store, sessions, accounts: config.accounts, every: () => config.settings().every, onChange: changed,
    watched: (id) => watcher.has(id), makeWay: (id) => watcher.poke(id),
    onSynced: (id) => { if (gate.sift(id) > 0) post.kick(); watcher.refresh(); trash.settle(id); rest.soon() }
  })
  const reader = createReader({ log, store, sessions })
  const trash = createTrash({ log, store, sessions, account: config.account, onChange: changed, onBack: (id) => { void checker.check(id, '移回了删掉的信') } })
  // ---------- 副驾驶、交给 bot ----------
  /** 人刚点了切静默、还在排队的有几个。前面的事可能在等加密存储，等的工夫里不能还在交信。 */
  let hushing = 0
  const running = (): Settings => { const s = config.settings(); return hushing > 0 ? { ...s, mode: 'silent' } : s }
  const gate = createGate({ log, store, settings: running, accounts: config.accounts })
  const taking = () => { const s = running(); return s.mode === 'event' ? s.eventAccounts.filter((id) => config.account(id)) : [] }
  const watcher = createWatcher({ log, times, store, sessions, checker: () => checker, wanted: taking, host: (id) => config.account(id)?.imap.host ?? '', onChange: changed })
  const desk = createDesk({ orca: system, store })
  const closeDesk = (bot: Settings['bot']) => { if (bot) void desk.close(bot).catch((e: unknown) => log.warn('desk.close_failed', { bot: bot.id, error: describeError(e) })) }
  /**
   * 会改设置或账号的事都排成一队：读现状、判断要不要人确认、写，三步做完，下一件才开始读。
   * 不排的话，人切回静默的同时，网页说一句「还是副驾驶」，比的是切之前的样子，看着没有变，也就不问人，却把人刚切的顶回去了。
   * 队里不放慢的事（试连接、问 Orca 有哪些 bot），不然人点一下要等很久。已经在队里的不能再排一次，会等自己。
   */
  let turn: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(what: string, run: () => T | Promise<T>): Promise<T> => {
    const asked = Date.now()
    const done = turn.then(async () => {
      const began = Date.now()
      try { return await run() } finally { if (Date.now() - asked > 3000) log.warn('turn.slow', { what, waitedMs: began - asked, ms: Date.now() - began }) }
    })
    turn = done.catch(() => undefined) // 出的错由提的人去报，后面的照常做
    return done
  }
  const post = createPost({
    log, times, store, gate, desk, reader, dir: path.join(dataDir, 'handoff'), settings: running, paused: () => config.eventCheck() !== null, address: (id) => config.account(id)?.addr ?? '', bots: async () => (await listBots(system)).bots, skill: skill.ready,
    // 只断开，不清「看到哪了」：选好新 bot 以后，这段时间的信接着交
    fallBack: (gone) => inTurn('bot 不在了', async () => {
      const { mode, bot } = config.settings()
      if (bot?.id !== gone) { log.info('handoff.not_fallen_back', { gone, mode, bot: bot?.id ?? null, why: '这期间人已经换过了' }); return false }
      await config.saveSettings({ mode: 'silent' })
      pending.drop((p) => p.kind === 'event', 'drop.botGone')
      watcher.refresh()
      checker.plan()
      changed()
      return true
    }),
    onChange: () => { changed(); rest.soon() }
  })

  const downloads = async () => { const found = await findDownloads({ ...system, home }); log.info('downloads.found', { via: found.via }); return found.dir }
  const files = createFiles({ log, times, store, sessions, downloads, onChange: changed, onDone: rest.soon })
  const drafts = createDrafts({ log, store, dir: path.join(dataDir, 'drafts'), accounts: config.accounts, onChange: changed })
  const outbox = createOutbox({ log, times, store, dir: path.join(dataDir, 'outbox'), drafts, files, sessions, connect, account: config.account, password: (id) => config.password(id), onCopied: (id) => { rest.soon(); void checker.check(id, '发出了一封') }, onChange: changed })

  /** 副驾驶里的邮箱，挂着时显示「盯着」，断着时显示「重连中」。 */
  const watching = (id: string) => {
    const w = watcher.state(id)
    const { phase } = checker.live(id)
    return !w || phase === 'failed' ? {} : { nextAt: w.nextAt, ...(w.deaf && { push: false }), ...(w.phase !== 'starting' && phase === 'idle' ? { phase: w.phase } : {}) }
  }
  const accounts = (): State['accounts'] => {
    const unread = new Map(store.all<{ account: string; n: number }>(`SELECT account, count(*) n FROM mail WHERE use='inbox' AND unread=1 GROUP BY account`).map((r) => [r.account, r.n]))
    const missing = new Map(store.all<{ account: string; n: number }>('SELECT account, count(*) n FROM missing GROUP BY account').map((r) => [r.account, r.n]))
    return config.accounts().map((a) => ({ ...a, ...checker.live(a.id), ...watching(a.id), passwordInMemoryOnly: config.memoryOnly(a.id), unread: unread.get(a.id) ?? 0, missing: missing.get(a.id) ?? 0 }))
  }
  const isState = (r: unknown): r is State => typeof r === 'object' && r !== null && 'pending' in r && 'rev' in r
  function state(): State {
    const c = drafts.count()
    const n = gate.counts()
    return { rev, version, lang: lang(), skill: { ...skill.view(), hint: skill.chosen() === null }, accounts: accounts(), settings: running(), eventCheck: config.eventCheck(), hushing: hushing > 0 && (config.settings().mode === 'event' || config.eventCheck() !== null), handoff: post.state(), drafts: c.n - c.out, aiDrafts: c.ai, outbox: c.out, blocked: n.blocked, blockedCodes: n.codes, pending: pending.list(), trashed: trash.count(), broken }
  }

  // ---------- 账号 ----------
  /** 收信和发信各试一次，两边都要通。 */
  const test = async (who: Who, password: string): Promise<{ imap: 'ok' | Fail; smtp: 'ok' | Fail; push: boolean; sent: boolean }> => {
    let push = false
    let sent = true
    const imap = connect.imap(who, password, '测试').then(async (x) => {
      push = canPush(x)
      sent = usesOf(await x.list()).has('sent')
      await x.logout()
      return 'ok' as const
    }).catch((e: unknown) => toFail(e, 'imap'))
    const smtp = connect.smtp(who, password, '测试').then((x) => { x.on('error', (e) => log.warn('smtp.quit_failed', { error: describeError(e) })); x.quit(); return 'ok' as const }).catch((e: unknown) => toFail(e, 'smtp'))
    return { imap: await imap, smtp: await smtp, push, sent }
  }
  const filled = async (input: AccountInput) => {
    const { account, password } = normalize(input)
    if (password) log.hide(password, [account.login || account.addr, account.addr])
    if (input.id && !config.account(input.id)) throw new MailError('not-found', 'ACCOUNT', '没有这个邮箱')
    if (config.accounts().some((a) => a.id !== input.id && sameAddr(a.addr, account.addr))) throw new MailError('bad-input', 'TAKEN', '这个邮箱已经加过了')
    const old = input.id ? config.account(input.id) : null
    if (!password && old && rebound(old, account)) throw new MailError('no-password', 'HOST_CHANGED', '服务器、端口、地址或登录名换了，要重新填密码')
    const use = password || (input.id ? await config.password(input.id) : null)
    if (!use) throw new MailError('no-password', 'NO_PASSWORD', '没有填密码')
    return { account, password, use, old, who: { ...account, id: input.id ?? '新邮箱' } }
  }

  // ---------- 界面的请求 ----------
  /** 每个请求都从这里过：等设置读完、出错变成 fail、记日志。面板和本机网页共用。 */
  const answers = new Map<string, (input: unknown, from: From | null) => Promise<unknown>>()
  /** from 是哪个网页来的；面板来的是 null。 */
  const define = <N extends CallName>(name: N, job: (input: Calls[N][0], from: From | null) => Answer<Calls[N][1]> | Promise<Answer<Calls[N][1]>>, side: Fail['side'] = null) => {
    answers.set(name, async (input, from) => {
      const started = Date.now()
      try {
        await ready
        return await job(input as Calls[N][0], from)
      } catch (e) {
        const fail = toFail(e, side)
        log[['bad-input', 'not-found', 'no-bot', 'not-yet', 'no-password'].includes(fail.kind) ? 'warn' : 'error']('call.failed', { name, kind: fail.kind, code: fail.code, ms: Date.now() - started, error: describeError(e) })
        return { fail }
      }
    })
  }
  /** 面板能调的。 */
  const handle: typeof define = (name, job, side) => { define(name, job, side); orca.panels.handle(name as string & {}, (input: unknown) => answers.get(name)!(input, null)) }

  handle('state', state)
  handle('account.guess', ({ addr }) => guess(addr, { log }))
  handle('account.test', async (input) => {
    const { who, use } = await filled(input)
    const { imap, smtp, push } = await test(who, use)
    return { imap, smtp, push }
  })
  handle('account.save', async (input, from) => {
    const { account, password, use, old, who } = await filled(input)
    // 先试过再换；没通过就什么都不动
    const r = await test(who, use)
    const bad = r.imap !== 'ok' ? r.imap : r.smtp !== 'ok' ? r.smtp : null
    if (bad) return { fail: bad }
    return inTurn('存邮箱', async () => {
      // 试一次要好几秒，这期间口令可能作废了：有人抢用过钥匙，两边都不算数
      if (from && !from.valid()) { log.error('account.save_revoked', { by: from.by, account: input.id ?? null, then: '试的时候口令作废了，不保存' }); throw new MailError('bad-input', 'REVOKED', '口令已经作废') }
      // 要不要确认是拿 old 比的，它得还是现在的样子
      if (old && JSON.stringify(config.account(old.id)) !== JSON.stringify(old)) { log.warn('account.save_stale', { account: old.id, by: from?.by ?? null, then: '试的时候账号又改过，不存' }); throw new MailError('bad-input', 'ACCOUNT_CHANGED', '这个邮箱刚改过') }
      const by = from?.by ?? null
      const keep = async () => {
        const id = await config.saveAccount(old, account, password)
        log.info('account.saved', { account: id, by, provider: account.provider, isNew: !input.id, push: r.push, sentFolder: r.sent })
        sessions.release(id)
        sessions.drop(id)
        checker.learned(id, r.push)
        checker.changed(id)
        changed()
      }
      // 从哪个账号收发，人的信就交给谁，所以默认都要人在面板上点过才算。确认前收发都还用旧的
      const changes = old ? accountChanges(old, account) : []
      const asks = accountAsks(changes)
      if (!old) pending.ask({ kind: 'add', account: null, name: account.name, addr: account.addr, login: account.login, imap: account.imap, smtp: account.smtp }, by, keep)
      else if (asks.length > 0) pending.ask({ kind: 'change', account: old.id, name: old.name, addr: old.addr, changes: describeChanges(old, account, changes) }, by, keep)
      else {
        await keep()
        log.info('account.saved_at_once', { account: old.id, by, changes, password: password !== '', why: '只改了不用确认的几样' })
        pending.drop((p) => p.kind === 'change' && p.account === old.id, 'drop.changed')
      }
      return state()
    })
  })
  const sendingFrom = (id?: string) => { if (drafts.list().some((x) => (!id || x.account === id) && x.send?.phase === 'sending')) throw new MailError('bad-input', 'SENDING', '正在发信') }
  const removeAccount = async (id: string) => {
    sendingFrom(id)
    const mine = drafts.list().filter((x) => x.account === id)
    const { mode, bot } = config.settings()
    await config.removeAccount(id)
    store.retire([id])
    if (mode === 'event' && config.settings().mode === 'silent') { log.info('event.no_accounts', { then: '最后一个参加的邮箱删掉了，改成静默' }); gate.arm([]); closeDesk(bot); checker.plan() }
    pending.drop((p) => p.account === id || p.kind === 'event', 'drop.removed') // 副驾驶那张卡上写着有哪些邮箱，也就不准了
    watcher.refresh()
    sessions.release(id)
    sessions.drop(id)
    await checker.removed(id) // 正在收的那一次停下以后再清，不然它后面写的会留下
    for (const x of mine) fs.rmSync(drafts.folder(x.id), { recursive: true, force: true })
    store.dropAccount(id)
    store.shrink()
    log.info('account.removed', { account: id })
    changed()
  }
  handle('account.remove', ({ id }, from) => inTurn('提出删邮箱', () => {
    const a = config.account(id)
    if (!a) throw new MailError('not-found', 'ACCOUNT', '没有这个邮箱')
    sendingFrom(id)
    pending.ask({ kind: 'remove', account: id, name: a.name, addr: a.addr }, from?.by ?? null, () => removeAccount(id))
    return state()
  }))
  handle('account.folders', async ({ id }) => {
    const list = await sessions.run(id, 'view', '列文件夹', (x) => x.list())
    const uses = new Map([...usesOf(list, config.account(id)?.sentFolder)].map(([use, at]) => [at, use]))
    return { folders: list.filter((f) => !f.flags.has('\\Noselect')).map((f) => ({ path: f.path, use: uses.get(f.path) ?? null })) }
  }, 'imap')
  let begun = false
  /** 启动时没核对成，后来有结果了。核对上的接着盯，停着的时候来的信也接着交；没有的话只是让界面换个说法。 */
  const resume = () => {
    if (stopped || !begun) return // 还没开始干活的，开始时会照最新的设置来
    if (config.settings().mode === 'event') {
      gate.arm(taking())
      log.info('event.on', { bot: config.settings().bot?.id ?? null, accounts: taking(), why: '核对上了' })
      watcher.refresh()
      checker.plan()
      post.kick()
    }
    changed()
  }
  const saveSettings = async (next: Partial<Settings>) => {
    const before = config.settings()
    await config.saveSettings(next)
    const now = config.settings()
    if (now.language !== before.language) language.settle('人改了设置')
    if (now.mode === 'event') {
      gate.arm(taking())
      gate.drop('这个邮箱不再参加', before.eventAccounts.filter((id) => !now.eventAccounts.includes(id)))
    } else if (next.mode === 'silent' || before.mode === 'event') { // 名单去空了也算
      gate.arm([])
      gate.drop('切回静默')
      closeDesk(before.bot)
    }
    watcher.refresh()
    if (next.every !== undefined || now.mode !== before.mode) checker.plan()
    if (next.mode === 'silent' || now.mode !== before.mode || (now.mode === 'event' && (next.mode !== undefined || next.bot !== undefined))) post.retry()
    else post.kick()
    log.info('settings.saved', { language: now.language, mode: now.mode, every: now.every, bot: now.bot?.id ?? null, watched: taking().length, batch: now.batch, stranger: now.filter.stranger })
    changed()
  }
  handle('settings.save', async (input, from) => {
    if (!input || typeof input !== 'object' || Array.isArray(input) || (input.eventAccounts !== undefined && !texts(input.eventAccounts))) throw new MailError('bad-input', 'SETTINGS', '设置的写法不对')
    const { confirmed: _, ...given } = input // confirmed 不听调用的人说，只在人点过面板以后由下面写
    const next = { ...given, ...(given.eventAccounts && { eventAccounts: [...new Set(given.eventAccounts)] }) }
    const by = from?.by ?? null
    /** 真有哪些 bot。问 Orca 要一两秒，在队外面问；问的工夫里设置可能又变了，所以回来从头比过。 */
    let bots: Awaited<ReturnType<typeof listBots>>['bots'] | null = null
    const once = async (): Promise<State | 'ask-bots'> => {
      if (from && !from.valid()) throw new MailError('bad-input', 'REVOKED', '口令已经作废')
      const before = config.settings()
      const all = { ...before, ...next }
      if (all.mode === 'event' && !all.bot) throw new MailError('no-bot', 'NO_BOT', '副驾驶要先选 bot')
      if ((next.eventAccounts?.length ?? 0) > MAX_WATCHED) throw new MailError('bad-input', 'TOO_MANY', `最多 ${MAX_WATCHED} 个邮箱参加副驾驶`)
      if (next.eventAccounts?.some((id) => !config.account(id))) throw new MailError('not-found', 'ACCOUNT', '没有这个邮箱')
      if (all.mode === 'event' && before.mode !== 'event' && !all.eventAccounts.some((id) => config.account(id))) throw new MailError('bad-input', 'SETTINGS', '要至少选一个邮箱')
      const after = mergeSettings(before, next)
      const changes = settingChanges(before, after)
      const asks = settingAsks(changes)
      const { mode, bot: _bot, eventAccounts, ...rest } = next
      // 面板上点「副驾驶」重新打开，那一下就是人点的，不再问一遍。bot 和邮箱得还是上次确认过的
      if (asks.length === 0 || (from === null && before.confirmed && asks.every((k) => k === 'mode.event'))) {
        // 名单改回了现在的样子，等着点的那张也就不要了
        if (eventAccounts || mode === 'silent' || changes.some((k) => /^(mode|eventAccounts)\./.test(k))) pending.drop((p) => p.kind === 'event', 'drop.mode')
        await saveSettings({ ...rest, ...(mode && { mode }), ...(eventAccounts && { eventAccounts }) }) // bot 没换；网页报的名字不要
        log.info('settings.saved_at_once', { by, changes })
        return state()
      }
      const known = asks.filter((k) => ['mode.event', 'bot', 'eventAccounts.add'].includes(k))
      if (known.length < asks.length) { log.error('settings.unsorted', { by, asks, then: '这几样还没有对应的确认卡，不存' }); throw new MailError('bad-input', 'SETTINGS', '这一项还不能从网页改') }
      if (after.mode !== 'event') throw new MailError('bad-input', 'SETTINGS', '静默时不用选 bot 和邮箱，开副驾驶时一起选')
      // 名字要写真的：网页报什么名字都不听，查不到的编号也不收
      if (!bots) return 'ask-bots'
      const found = bots.find((b) => b.id === after.bot!.id)
      if (!found) throw new MailError('no-bot', 'NO_BOT', '没有这个 bot')
      const some = after.eventAccounts.flatMap((id) => config.account(id) ?? [])
      const bot = { id: found.id, name: found.name }
      // 去掉的不用等人点：两边同时各去掉一个，后到的那份名单里还写着对方刚去掉的，看着像又加又去，只等确认的话去掉的那个就没去掉
      const kept = before.eventAccounts.filter((id) => after.eventAccounts.includes(id))
      const fewer = before.mode === 'event' && kept.length < before.eventAccounts.length
      // 一个都没留下：现在就没有信要交了，先回到静默，不然人点「不加」以后会停在「开着但没有邮箱」
      const none = fewer && kept.length === 0
      if (fewer) log.info('settings.saved_at_once', { by, changes: ['eventAccounts.remove', ...(none ? ['mode.silent'] : [])], why: '去掉的先去掉，加上的等人点' })
      if (fewer || Object.keys(rest).length > 0) await saveSettings({ ...rest, ...(fewer && { eventAccounts: kept }), ...(none && { mode: 'silent' as const }) }) // 别的设置照常存
      pending.ask({ kind: 'event', account: null, name: '', addr: '', bot, accounts: some.map((a) => ({ id: a.id, addr: a.addr })), was: before.mode === 'event' && !none ? { bot: before.bot ?? { id: '', name: '' }, accounts: fewer ? kept : before.eventAccounts } : null }, by,
        () => saveSettings({ mode: 'event', bot, eventAccounts: some.map((a) => a.id).filter((id) => config.account(id)), confirmed: true }))
      return state()
    }
    // 切静默只会更安全：先停下不交，再去排队写
    const hush = next.mode === 'silent' && (!from || from.valid())
    if (hush) { hushing++; log.info('event.hushed', { by, was: config.settings().mode, then: '马上不交信了，设置排队写' }); watcher.refresh(); changed() }
    const hushedAt = Date.now()
    try {
      const first = await inTurn('改设置', once)
      if (first === 'ask-bots') { bots = (await listBots(system)).bots; await inTurn('改设置', once) } // 问过了就不会再要问
      else if (!hush) return first
    } finally {
      if (hush) {
        hushing--
        log.info('event.hush_done', { by, mode: config.settings().mode, ms: Date.now() - hushedAt })
        changed() // 界面上的「正在切到静默」要收掉
        if (config.settings().mode === 'event') { log.warn('event.unhushed', { by, then: '静默没存成，或者后面又开了，接着交' }); watcher.refresh(); post.kick(); changed() }
      }
    }
    return state() // 到这里才答：早一步的那份里还写着「正在切到静默」
  })
  // 只有面板能答：不在本机网页的放行表里，技能和命令行也没有
  handle('pending.answer', ({ id, yes }) => inTurn('人点了确认卡', async () => { await pending.answer(id, yes === true); return state() }))
  handle('bots', () => listBots(system))
  handle('check', ({ account }) => {
    const some = account ? [account] : config.accounts().map((a) => a.id)
    if (account && !config.account(account)) throw new MailError('not-found', 'ACCOUNT', '没有这个邮箱')
    for (const id of some) { sessions.release(id); void checker.check(id, '人点的') }
    return { started: some.length > 0 }
  })

  handle('conversations', (input) => reader.conversations(input))
  handle('conversation', ({ id, before }) => reader.conversation(id, before), 'imap')
  handle('mail.full', ({ id }) => reader.full(id), 'imap')
  define('mail.html', async ({ id }) => { const r = await reader.html(id); rest.soon(); return r }, 'imap') // 只给「看原样」那一页，面板没有
  handle('mail.seen', async ({ ids, seen }) => { const done = await reader.seen(ids, seen); if (done > 0) changed(); return { done } }, 'imap')
  handle('mail.trash', async (input) => {
    if ('conversation' in input) { const r = await trash.group(input.conversation, input.count); return { done: r.ids.length, ...r } }
    const done = await trash.trash(input.ids)
    return { done, ids: trash.moved(input.ids), rest: null }
  }, 'imap')
  handle('mail.restore', async ({ ids }) => ({ done: await trash.restore(ids) }), 'imap')
  handle('trash', (input) => trash.list(input ?? {}))
  const onServer = async (account: string, q: string): Promise<string[]> => {
    const a = config.account(account)
    if (!a) throw new MailError('not-found', 'ACCOUNT', '没有这个邮箱')
    return searchServer(a, q, { log, store, sessions })
  }
  handle('search.server', async ({ account, q }) => { const only = await onServer(account, q); return { items: only.length > 0 ? reader.conversations({ box: 'inbox', only }).items : [] } }, 'imap')

  handle('file.save', ({ mail, part }) => ({ id: files.save(mail, part).id }))
  handle('file.open', async ({ id }) => {
    const t = files.list().find((x) => x.id === id)
    if (!t?.path || !fs.existsSync(t.path)) throw new MailError('not-found', 'FILE', '文件已经不在了')
    await openFolder(path.dirname(t.path), system) // 只打开文件夹，不替人打开文件
    return { opened: true }
  })
  handle('file.cancel', ({ id }) => ({ ok: files.cancel(id) }))
  handle('transfers', () => ({ items: files.list() }))

  // ---------- 写信 ----------
  handle('drafts', () => ({ ...drafts.page(), sent: outbox.recent(), picking: picking?.draft ?? null }))
  handle('draft.start', async (input) => {
    if (input.kind === 'forward' && input.mail) { const fails = await reader.ensure([reader.get(input.mail)]); const [bad] = fails.values(); if (bad) return { fail: bad } }
    return drafts.start(input, (m) => { const b = store.body(m.id); return b && [b.text, b.quoted].filter(Boolean).join('\n\n') })
  }, 'imap')
  handle('draft.save', (input) => drafts.save(input))
  handle('draft.text', (input) => ({ got: drafts.text(input) }))
  handle('draft.seen', ({ id, rev }) => ({ ok: drafts.seen(id, rev) }))
  handle('draft.drop', ({ id }) => ({ ok: drafts.drop(id) }))
  handle('draft.file', (input) => ({ got: drafts.chunk(input) }))
  const pickDir = path.join(dataDir, 'picker')
  sweepPicks(pickDir, log)
  /** 选文件的窗口正为哪份草稿开着。这期间不发：人多半是要把选的文件一起发出去。 */
  let picking: { draft: string; halt: AbortController } | null = null
  handle('draft.pick', ({ id, stop }) => {
    if (stop) { if (picking?.draft === id) { log.info('pick.stopped', { draft: id }); picking.halt.abort(); picking = null; changed() } return { opened: false } }
    drafts.get(id)
    picking?.halt.abort()
    const mine = new AbortController()
    picking = { draft: id, halt: mine }
    changed()
    const started = Date.now()
    log.info('pick.start', { draft: id })
    void (async () => {
      try {
        const paths = await pick(false, { ...system, dir: pickDir, signal: mine.signal })
        log.info('pick.done', { draft: id, count: paths?.length ?? null, ms: Date.now() - started })
        if (paths?.length && !mine.signal.aborted) await drafts.attach(id, paths)
      } catch (e) {
        if (!mine.signal.aborted) { log.error('pick.failed', { draft: id, code: errorCode(e), ms: Date.now() - started, error: describeError(e) }); orca.panels.post('pick.failed', { draft: id, fail: toFail(e, null) }) }
      } finally {
        if (picking?.halt === mine) picking = null
        changed()
      }
    })()
    return { opened: true }
  })
  handle('send', ({ draft, rev, again }) => {
    if (picking?.draft === draft) throw new MailError('bad-input', 'PICKING', '选文件的窗口还开着')
    return outbox.send(draft, rev, again === true)
  }, 'smtp')

  // ---------- 被过滤的 ----------
  handle('blocked', (input) => gate.list(input))
  handle('blocked.peek', ({ mail }) => {
    if (!gate.isBlocked(mail)) throw new MailError('not-found', 'MAIL', '这封不在被过滤的里面')
    return reader.full(mail)
  }, 'imap')
  handle('blocked.pass', ({ mail, always }) => inTurn('放行', async () => {
    const { bot, filter } = config.settings()
    if (!bot) throw new MailError('no-bot', 'NO_BOT', '还没有选 bot')
    const addr = gate.pass(mail)
    if (always === true && addr && !filter.allow.includes(addr)) await config.saveSettings({ filter: { ...filter, allow: [...filter.allow, addr] } })
    post.kick()
    changed()
    return { ok: true }
  }))

  // ---------- 本机网页 ----------
  const web = createWeb({ log, times, ui: path.resolve(import.meta.dirname, 'ui'), run: async (name, input, from) => { const r = await answers.get(name)!(input, from); return isState(r) ? { ...r, ...pending.listFor(from.by) } : r },
    // 钥匙被用了两次，分不清哪个是人：先登进来的那个提的，也不等人点了
    onReused: (by) => pending.drop((p) => p.by === by, 'drop.key') })
  handle('web.open', async ({ page, mail, why }) => {
    if (!['accounts', 'filter', 'blocked', 'mailbox'].includes(page)) throw new MailError('bad-input', 'PAGE', '没有这个网页')
    const url = page === 'mailbox' ? await web.link('mail', { mail: reader.get(mail ?? '').id }) : await web.link('settings', { page, ...(why === 'code' && { why }) })
    const started = Date.now()
    try {
      await openUrl(url, system)
      log.info('web.opened', { page, ms: Date.now() - started })
      return { opened: true, url: null }
    } catch (e) {
      log.error('web.open_failed', { page, code: errorCode(e), ms: Date.now() - started, then: '把网址给面板，让人自己复制', error: describeError(e) })
      return { opened: false, url }
    }
  })

  // ---------- 面板自己的 ----------
  handle('panel.load', () => {
    const raw = store.note('place')
    let place: Place | null = null
    try { place = raw ? (JSON.parse(raw) as Place) : null } catch (e) { log.warn('panel.place_broken', { error: describeError(e), then: '从列表开始' }) }
    return { place, seen: drafts.allSeen() }
  })
  handle('panel.place', (place) => {
    const text = JSON.stringify(place)
    if (!place || typeof place !== 'object' || text.length > 4000) throw new MailError('bad-input', 'PLACE', '太长了')
    if (text !== store.note('place')) store.putNote('place', text)
    return { ok: true }
  })
  let uiMinute = 0
  let uiErrors = 0
  handle('ui.error', ({ where, what, code }) => {
    const now = Math.floor(Date.now() / 60_000)
    if (now !== uiMinute) { uiMinute = now; uiErrors = 0 }
    if (++uiErrors <= 30) log.error('ui.error', { where: String(where).slice(0, 20), code: code === undefined ? undefined : String(code).slice(0, 60), what: String(what).slice(0, 1500), ...(uiErrors === 30 ? { then: '这一分钟太多了，后面的不记' } : {}) })
    return { ok: true }
  })
  handle('ui.locale', ({ locale, from }) => { language.heard(locale, from === 'browser' ? 'browser' : 'orca'); return { ok: true } })
  /** 面板和网页打开时，或者后台换了一版时，报一次自己那份文件是哪一版。 */
  let versionMinute = 0
  let versionTimes = 0
  handle('ui.version', ({ where, version: page }) => {
    const now = Math.floor(Date.now() / 60_000)
    if (now !== versionMinute) { versionMinute = now; versionTimes = 0 }
    const x = { where: String(where).slice(0, 20), page: String(page).slice(0, 40), worker: version || null }
    if (++versionTimes <= 20) {
      if (x.page === version) log.info('ui.version', x)
      else log.warn('version.mismatch', { ...x, then: '界面上写出两边的版本，请人重新载入' })
    }
    return { ok: true }
  })
  /** 状态栏那一项、命令面板里的「打开面板」。插件自己没有这个本事，要请 Orca 的命令来开。 */
  orca.commands.register('open', async () => {
    try {
      // 从不同地方装的，插件的全名不一样，所以先问 Orca
      const { plugins } = await askOrca(system, ['plugin', 'list'], '查插件的全名', 15_000)
      const mine = (Array.isArray(plugins) ? plugins as { pluginKey?: unknown; status?: unknown }[] : []).filter((p) => /(^|[./])mail$/.test(String(p.pluginKey)))
      const key = (mine.find((p) => p.status === 'running') ?? mine[0])?.pluginKey
      if (!key) { log.error('panel.open_failed', { because: '插件列表里没有它' }); return t('open.icon') }
      await askOrca(system, ['plugin', 'open', String(key), '--panel', 'mail'], '打开面板', 15_000)
      return statusItem(state(), { failed: 0, unsure: 0, sending: 0 }).tooltip
    } catch (e) {
      const said = String((e as { said?: string }).said ?? '')
      // 1.4.327 的错误码是笼统的 invalid_argument，只能认它那句话
      const alone = /no_workspace|open workspace/i.test(said + errorCode(e))
      log.error('panel.open_failed', { code: errorCode(e), said, error: describeError(e) })
      // 从状态栏点的，这句回答 Orca 不显示，所以在那一项上写一会儿
      clearTimeout(hintTimer)
      hint = { id: 'status', text: t(alone ? 'bar.shutAlone' : 'bar.shut'), tone: 'warning', tooltip: t('bar', { s: t(alone ? 'open.alone' : 'open.icon') }) }
      hintTimer = setTimeout(() => { hint = null; changed() }, times.hint)
      changed()
      return t(alone ? 'open.aloneMore' : 'open.icon')
    }
  })
  handle('skill.set', ({ install }) => {
    if (typeof install !== 'boolean') throw new MailError('bad-input', 'SETTINGS', '要写装还是不装')
    skill.set(install)
    changed()
    return state()
  })
  handle('skill.hint-off', () => { skill.decline(); changed(); return state() })
  const wipe = async () => {
    sendingFrom()
    const gone = config.accounts().map((a) => a.id)
    const { bot } = config.settings()
    closeDesk(bot) // 不等：Orca 不回话时，别的设置都排在后面
    await config.wipe()
    store.retire(gone)
    pending.drop(() => true, 'drop.wiped')
    watcher.refresh()
    files.forget()
    for (const id of gone) sessions.drop(id)
    await Promise.all(gone.map((id) => checker.removed(id))) // 等正在收的停下再清
    store.wipe()
    language.wiped()
    broken = brokenFiles(dataDir)
    for (const dir of ['drafts', 'outbox', 'picker', 'handoff', 'logs']) fs.rmSync(path.join(dataDir, dir), { recursive: true, force: true })
    post.retry()
    log.info('wiped', { accounts: gone.length })
    changed()
  }
  handle('wipe', ({ confirm }, from) => inTurn('提出清除', () => {
    if (confirm !== true) throw new MailError('bad-input', 'CONFIRM', '没有确认')
    sendingFrom()
    pending.ask({ kind: 'wipe', account: null, name: '', addr: '' }, from?.by ?? null, wipe)
    return state()
  }))

  // ---------- 给 AI 用的命令和技能 ----------
  const stopAgent = serveAgent({
    dir: path.join(dataDir, 'agent'), log,
    run: ((run) => async (args, signal) => { await ready; return run(args, signal) })(createCommands({
      log, store, reader, drafts: { fromAi: drafts.fromAi }, accounts, check: (id) => checker.check(id, 'AI 要的'), search: onServer,
      save: (mail, part) => files.had(mail, part) ?? files.save(mail, part), saved: files.wait
    }))
  })
  skill.start()

  // ---------- 开始 ----------
  const started = Date.now()
  config.load().then(language.start).finally(settingsRead).then(() => {
    if (stopped) return
    begun = true
    broken = brokenFiles(dataDir)
    files.sweep()
    outbox.start()
    if (config.settings().mode === 'event') {
      gate.arm(taking())
      log.info('event.on', { bot: config.settings().bot?.id ?? null, accounts: taking() })
    }
    watcher.refresh()
    post.start()
    checker.plan(true)
    tidyStore({ store, log })
    changed()
  }).catch((e: unknown) => log.error('worker.start_failed', { error: describeError(e) }))
  const tidying = setInterval(() => {
    tidyStore({ store, log })
    log.info('worker.alive', { uptimeS: Math.round((Date.now() - started) / 1000), rssMB: Math.round(process.memoryUsage.rss() / 1048576) })
  }, times.tidy)

  // 电脑睡着时时钟照走、定时器不走。看到时钟跳了一大截，就当刚醒
  let looked = Date.now()
  const clock = setInterval(() => {
    const gapMs = Date.now() - looked
    looked = Date.now()
    if (gapMs < times.asleep) return
    log.warn('clock.jumped', { gapMs, then: '当电脑刚醒：丢掉旧连接，重连补取' })
    proxy = null
    watcher.renew()
    checker.plan(true)
    post.kick()
  }, times.clock)

  stop = async () => {
    skill.stop() // 放最前面：Orca 最多等 2 秒，后面的出错也不能耽误它
    stopped = true
    const answered = stopAgent()
    clearInterval(tidying)
    clearInterval(clock)
    clearTimeout(telling)
    picking?.halt.abort()
    rest.stop()
    clearTimeout(hintTimer)
    void web.stop('插件停下')
    pending.stop()
    watcher.stop()
    config.stop()
    post.stop()
    checker.stop()
    files.stop()
    outbox.stop()
    sessions.stop()
    log.info('worker.stop', { uptimeS: Math.round((Date.now() - started) / 1000) })
    await answered
    await new Promise((ok) => setTimeout(ok, 50)) // 让正在做的几件事先看到「停了」，再关库
    store.close()
  }
}

export async function deactivate(): Promise<void> {
  const last = stop
  stop = null
  await last?.()
}
