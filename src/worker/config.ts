// 账号和收信设置存在 ~/.mail-orca/config.json。密码只进 Orca 的加密存储，文件里只记它的编号。
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { AccountInput, Door, Every, Provider, SavedAccount, Settings } from '../protocol.ts'
import { MailError } from './fail.ts'
import { describeError, errorCode, type Log } from './log.ts'
import { VAULT_TIMEOUT, type Late } from './vault.ts'
import { isChoice } from '../ui/lang.js'
import { PRESETS } from './providers.ts'

export type Secrets = {
  protection(): Promise<string>
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}
/** 密码和它是给哪个账号、哪两台服务器用的存在一起：设置文件被人改了其中一样，密码就不发。 */
type Sealed = { password: string; imap: string; smtp: string; login: string; addr: string }
const at = (d: Door) => `${d.host}:${d.port}`
type Bound = Pick<SavedAccount, 'imap' | 'smtp' | 'login' | 'addr'>
const boundTo = (a: Bound): Omit<Sealed, 'password'> => ({ imap: at(a.imap), smtp: at(a.smtp), login: a.login, addr: a.addr })
/** 主机、端口、登录名、地址里有一样变了：要重新填密码。 */
export const rebound = (a: Bound, b: Bound) => JSON.stringify(boundTo(a)) !== JSON.stringify(boundTo(b))
const seal = (password: string, a: Bound) => JSON.stringify({ password, ...boundTo(a) } satisfies Sealed)
function unseal(raw: string): Partial<Sealed> { try { return (JSON.parse(raw) as Partial<Sealed> | null) ?? {} } catch { return {} } } // 解不开的当成对不上，外面会记
/** 人点过「开」的是哪个 bot、哪几个邮箱，存在 Orca 的加密存储里：只改设置文件开不了副驾驶。 */
type Vouched = { on: boolean; bot: string; accounts: string[] }
const VOUCH = 'event-ok'
const usersOf = (a: { addr: string; login: string }) => [a.login || a.addr, a.addr]

type Kept = SavedAccount & { /** 密码的编号；null 是只在内存里。 */ secretRef: string | null }
type Stored = {
  version: 1
  accounts: Kept[]
  settings: Settings
  /** 该删的密码编号。先记下再动手，中途断电也能在下次启动时补删。 */
  cleanup: string[]
}
export const DEFAULTS: Settings = {
  language: 'auto',
  mode: 'silent', every: 15, bot: null, eventAccounts: [], confirmed: false,
  filter: { junk: true, bounce: true, list: true, ads: true, system: true, notToMe: true, stranger: false, allow: [], block: [] },
  batch: { max: 5, waitMinutes: 2, perSenderHour: 5 }
}

/** 每个参加副驾驶的邮箱要一直占着一个连接。 */
export const MAX_WATCHED = 6

const text = (x: unknown): x is string => typeof x === 'string'
const isDoor = (x: unknown): x is Door => {
  const d = x as Partial<Door> | null
  return !!d && text(d.host) && /^[^\s/@:]+$/.test(d.host) && Number.isInteger(d.port) && d.port! > 0 && d.port! < 65536 && d.port !== 25 && (d.tls === 'direct' || d.tls === 'starttls')
}
const whole = (x: unknown, min: number, max: number): x is number => Number.isInteger(x) && (x as number) >= min && (x as number) <= max
export const texts = (x: unknown): x is string[] => Array.isArray(x) && x.length <= 1000 && x.every((s) => text(s) && s.length <= 300)
const isProvider = (x: unknown): x is Provider => x === 'other' || (text(x) && Object.hasOwn(PRESETS, x))

/** 设置不对就抛错，不悄悄改成别的。 */
export function checkSettings(s: Settings): Settings {
  const ok = isChoice(s.language) && (s.mode === 'silent' || s.mode === 'event') && [0, 5, 15, 30, 60].includes(s.every) &&
    (s.bot === null || (text(s.bot?.id) && text(s.bot.name))) && texts(s.eventAccounts) && s.eventAccounts.length <= MAX_WATCHED && typeof s.confirmed === 'boolean' &&
    (['junk', 'bounce', 'list', 'ads', 'system', 'notToMe', 'stranger'] as const).every((k) => typeof s.filter?.[k] === 'boolean') && texts(s.filter.allow) && texts(s.filter.block) &&
    whole(s.batch?.max, 1, 20) && whole(s.batch.waitMinutes, 1, 30) && whole(s.batch.perSenderHour, 1, 20)
  if (!ok) throw new MailError('bad-input', 'SETTINGS', '设置的数值不对')
  return s
}
/** 一个邮箱都没有的副驾驶，就是静默：留着的话，看着像开着，其实什么都不交。 */
const orSilent = (s: Settings): Settings => (s.mode === 'event' && s.eventAccounts.length === 0 ? { ...s, mode: 'silent' } : s)
/** 只留认识的那几项，别的丢掉。 */
export const mergeSettings = (old: Settings, next: Partial<Settings>): Settings => checkSettings({
  language: next.language ?? old.language, mode: next.mode ?? old.mode, every: (next.every ?? old.every) as Every, bot: next.bot === undefined ? old.bot : next.bot && { id: next.bot.id, name: next.bot.name },
  eventAccounts: Array.isArray(next.eventAccounts) ? [...new Set(next.eventAccounts)] : next.eventAccounts ?? old.eventAccounts, confirmed: next.confirmed ?? old.confirmed, filter: { ...old.filter, ...next.filter }, batch: { ...old.batch, ...next.batch }
})

function parse(raw: string, log: Log): Stored {
  const x = JSON.parse(raw) as Partial<Stored> | null
  if (x?.version !== 1) throw new Error('版本不认识')
  if (!Array.isArray(x.accounts)) throw new Error('没有账号列表')
  for (const a of x.accounts) if (![a?.id, a?.name, a?.addr, a?.sender, a?.login, a?.sentFolder].every(text) || !isProvider(a.provider) || !isDoor(a.imap) || !isDoor(a.smtp)) throw new Error('账号信息不完整')
  for (const a of x.accounts) a.name = cleanLine(a.name, NAME_MAX) || cleanLine(a.addr, NAME_MAX)
  // 语言写得不认识，只退回这一项：为它把邮箱和收信方式都清掉不值得
  const said: unknown = x.settings?.language, odd = said !== undefined && !isChoice(said)
  if (odd) log.warn('config.odd_language', { got: (JSON.stringify(said) ?? '').slice(0, 40), then: '当成 auto，别的设置照旧' })
  return { version: 1, accounts: x.accounts, settings: mergeSettings(DEFAULTS, { ...x.settings, ...(odd ? { language: 'auto' as const } : {}) }), cleanup: Array.isArray(x.cleanup) ? x.cleanup.filter(text) : [] }
}

/** 密码：去掉粘贴时常带进来的空白和看不见的字符。 */
const tidy = (s: unknown) => String(s ?? '').replace(/[\u0000-\u001f\u200b-\u200f\u2060\ufeff]/g, '').trim()
/** 控制符、方向控制符、零宽字符、软连字符、变体符这些看不见的。 */
const HIDDEN = /[\p{C}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/u
/** 地址、登录名、主机：有看不见的字就不收，不悄悄去掉。去掉了，人看到的和实际用的就可能不是一个。 */
const strict = (s: unknown) => {
  const x = String(s ?? '').trim()
  if (HIDDEN.test(x)) throw new MailError('bad-input', 'HIDDEN', '里面有看不见的字符')
  return x
}
export const NAME_MAX = 30
const SENDER_MAX = 60
/** 显示用的名字：一行，不带看不见的字，太长就截。 */
export const cleanLine = (s: unknown, max: number) => [...String(s ?? '').replace(/\s+/g, ' ').replace(new RegExp(HIDDEN, 'gu'), '').trim()].slice(0, max).join('').trim()
/** 域名里有非英文字母的，换成 xn-- 开头的写法：连的是同一台，看着就和纯英文的不一样了。 */
export function asciiHost(host: string): string {
  if (/^[\x00-\x7f]*$/.test(host)) return host.toLowerCase()
  try { return new URL(`http://${host}`).hostname } catch { return '' } // 换不成的当成写错，外面会报
}
const asciiAddr = (addr: string) => { const i = addr.lastIndexOf('@'); return i < 0 ? addr : `${addr.slice(0, i)}@${asciiHost(addr.slice(i + 1))}` }
/** 两个地址是不是同一个：不分大小写，全角半角算一样。 */
export const sameAddr = (a: string, b: string) => a.normalize('NFKC').toLowerCase() === b.normalize('NFKC').toLowerCase()
export const isAddress = (s: string) => s.length <= 254 && /^[^\s@<>(),;:"\\\u0000-\u001f]+@[^\s@<>(),;:"\\\u0000-\u001f.]+(\.[^\s@<>(),;:"\\\u0000-\u001f.]+)+$/.test(s)

/** 把填的内容收拾干净，填错的抛 bad-input。 */
export function normalize(raw: AccountInput): { account: Omit<SavedAccount, 'id'>; password: string } {
  const door = (d: Door): Door => ({ host: asciiHost(strict(d?.host)), port: Number(d?.port), tls: d?.tls })
  const typed = strict(raw.addr)
  const addr = isAddress(typed) ? asciiAddr(typed) : ''
  const login = strict(raw.login)
  const imap = door(raw.imap)
  // Gmail 的核实结果写在别处，认法宽一些；不是它的服务器，说是 Gmail 也不算
  const provider = !isProvider(raw.provider) || (raw.provider === 'gmail' && imap.host !== PRESETS.gmail.imap.host) ? 'other' : raw.provider
  const account = { name: cleanLine(raw.name, NAME_MAX) || cleanLine(addr, NAME_MAX), addr, sender: cleanLine(raw.sender, SENDER_MAX), login: login === typed || login === addr ? '' : login, sentFolder: String(raw.sentFolder ?? ''), provider, imap, smtp: door(raw.smtp) }
  if (account.login.length > 254 || account.sentFolder.length > 500 || /[\p{Cc}]/u.test(account.sentFolder)) throw new MailError('bad-input', 'SETTINGS', '登录名或文件夹的名字不对')
  if (!isAddress(addr)) throw new MailError('bad-input', 'ADDR', '邮箱地址写得不对')
  if (!isDoor(account.imap) || !isDoor(account.smtp)) throw new MailError('bad-input', 'HOST', '服务器地址或端口写得不对')
  const password = tidy(raw.password)
  // Gmail 和 iCloud 把专用密码分组显示，复制时会带上空格
  return { account, password: provider === 'gmail' ? password.replaceAll(' ', '') : password }
}

export type Config = ReturnType<typeof createConfig>
export function createConfig({ dir, secrets, log, vouchRetry, onChecked }: {
  dir: string; secrets: Secrets; log: Log; /** 读不到「点过开启」的记录时，隔多久再读。 */ vouchRetry: readonly number[]
  /** 启动时没核对成的，后来有结果了：核对上了、对不上、或者不再试了。 */ onChecked: () => void
}) {
  const file = path.join(dir, 'config.json')
  /** 用过的密码留在内存里，不用每次连接都去问系统密码库。 */
  const known = new Map<string, string>()
  let now: Stored = { version: 1, accounts: [], settings: DEFAULTS, cleanup: [] }
  /** 读到的设置是 0.1.4 或更早写的（没有语言这一项），而且加过邮箱。 */
  let upgraded = false
  let queue: Promise<unknown> = Promise.resolve()
  /** 切静默时在后面慢慢记的那几笔。 */
  let recording: Promise<void> = Promise.resolve()
  /** 启动时没读到「人点过开启」的记录，还没核对。在这期间一律当静默；设置文件不动，核对上了就恢复。 */
  let hold: { tries: number; gaveUp: boolean; timer: ReturnType<typeof setTimeout> | undefined } | null = null
  /** 设置文件在、但读不了：这时写进去就把原来的账号盖掉了。 */
  let unread: unknown = null
  const alone = <T>(run: () => Promise<T>): Promise<T> => {
    const result = queue.then(run)
    queue = result.catch(() => undefined)
    return result
  }
  const write = async (value: Stored) => {
    try {
      if (unread) throw unread
      await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 })
      const temp = `${file}.${process.pid}.tmp`
      await fs.promises.writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o600, flush: true })
      await fs.promises.rename(temp, file)
      now = value
    } catch (e) {
      log.error('config.write_failed', { file, error: describeError(e) })
      throw new MailError('local', 'CONFIG', '设置写不进去', e)
    }
  }
  /** 删掉名单里的密码；没删掉的留在名单上，下次再删。 */
  const sweep = async () => {
    if (now.cleanup.length === 0) return
    const left: string[] = []
    let stuck = false
    for (const ref of now.cleanup) {
      if (stuck) { left.push(ref); continue } // 一个都等不到回话，剩下的不再一个个等
      try { await secrets.delete(ref); log.info('secret.deleted', { ref }) } catch (e) { left.push(ref); stuck = errorCode(e) === VAULT_TIMEOUT; log.error('secret.delete_failed', { ref, code: errorCode(e), error: describeError(e), then: '记在名单上，下次再删' }) }
    }
    await write({ ...now, cleanup: left }).catch(() => log.warn('config.cleanup_not_saved', { left: left.length }))
  }
  const plain = ({ secretRef: _, ...a }: Kept): SavedAccount => a

  const vouchFor = (s: Settings): Vouched => ({ on: s.mode === 'event', bot: s.bot?.id ?? '', accounts: s.eventAccounts })
  /** 现在按什么来。没核对过的不算数。 */
  const view = (): Settings => (hold ? { ...now.settings, mode: 'silent', confirmed: false } : now.settings)
  const release = () => { clearTimeout(hold?.timer); hold = null }

  /** 读「人点过开启」的记录。出错时等的谁、多久、为什么，vault.failed 已经记了。 */
  const readVouch = async (): Promise<Partial<Vouched> | 'no-vault' | 'unread'> => {
    let raw: string | null
    try {
      if ((await secrets.protection()) === 'unavailable') return 'no-vault'
      raw = await secrets.get(VOUCH)
    } catch (e) {
      log.warn('event.not_checked', { from: 'Orca 加密存储', code: errorCode(e), error: describeError(e), then: '没核对过，先按静默' })
      return 'unread'
    }
    try { return (JSON.parse(raw ?? 'null') as Partial<Vouched> | null) ?? {} } catch (e) { log.error('event.record_broken', { error: describeError(e), then: '当成没有记录' }); return {} }
  }
  /** 设置文件里写着开过副驾驶，但加密存储里没有对得上的记录：不是人在面板上点的，退回静默。 */
  const judge = async (had: Partial<Vouched> | 'no-vault') => {
    const s = now.settings
    if (had === 'no-vault') return log.warn('event.not_checked', { why: '这台电脑没有系统密码库', then: '照设置文件的来' })
    const same = s.bot !== null && had.bot === s.bot.id && s.eventAccounts.every((id) => had.accounts?.includes(id))
    // 上次切静默那一笔没来得及记，补上
    if (same && s.mode === 'silent' && had.on) { log.info('event.record_late', { then: '补记成静默' }); recording = recording.then(() => vouch({ ...s, mode: 'event' }, s)) }
    if (same && (s.mode !== 'event' || had.on === true)) return
    log.error('event.not_vouched', { bot: s.bot?.id ?? null, accounts: s.eventAccounts, recorded: had, then: '设置文件里写着开过，但没有人点过的记录，退回静默，要重新确认' })
    await toUnconfirmed()
  }
  const toUnconfirmed = async () => {
    const settings: Settings = { ...now.settings, mode: 'silent', confirmed: false }
    await write({ ...now, settings }).catch(() => { now = { ...now, settings } }) // 写不进去 write 记过了，这次运行也要是静默
  }
  const checkVouched = async () => {
    if (now.settings.mode !== 'event' && !now.settings.confirmed) return
    const had = await readVouch()
    if (had !== 'unread') return judge(had)
    hold = { tries: 1, gaveUp: false, timer: undefined }
    checkLater(hold)
  }
  const checkLater = (mine: NonNullable<typeof hold>) => {
    const wait = vouchRetry[mine.tries - 1]
    if (wait === undefined) {
      mine.gaveUp = true
      log.error('event.check_gave_up', { from: 'Orca 加密存储', tries: mine.tries, then: '不再试，一直按静默。重开 Orca 会再核对，人也可以重新开启' })
      return
    }
    log.warn('event.check_later', { from: 'Orca 加密存储', tries: mine.tries, left: vouchRetry.length - mine.tries + 1, retryMs: wait })
    mine.timer = setTimeout(() => void checkAgain(mine), wait)
  }
  /** 读的时候不占着队：读不到要等很久，人这时改设置不该跟着等。 */
  const checkAgain = async (mine: NonNullable<typeof hold>) => {
    const started = Date.now()
    const had = await readVouch()
    await alone(async () => {
      if (hold !== mine) return log.info('event.check_dropped', { why: '这期间收信方式改过了，或者插件停了' })
      mine.tries++
      if (had === 'unread') return checkLater(mine)
      release()
      await judge(had)
      log.info('event.checked', { tries: mine.tries, ms: Date.now() - started, mode: now.settings.mode })
    })
    onChecked()
  }

  /** 超时的那次写可能晚一步才写进去：等它到了，再照现在的设置记一遍，晚到的就作废了。 */
  const undoLate = (e: unknown) => {
    void (e as Late).late?.then(() => alone(async () => {
      const s = now.settings
      if (hold) return
      try {
        if (s.confirmed) await secrets.set(VOUCH, JSON.stringify(vouchFor(s)))
        else await secrets.delete(VOUCH)
        log.info('event.late_undone', { now: s.confirmed ? vouchFor(s) : null, why: '早先超时的那笔晚到了，照现在的设置重记' })
      } catch (x) {
        log.error('event.late_not_undone', { code: errorCode(x), error: describeError(x) })
        undoLate(x)
      }
    }), () => undefined) // 晚到的是出错：没写进去，不用管；vault.late 记过了
  }
  /** 没核对上就被人切成静默：原来那条记录也不作数了，以后要重新确认。 */
  const forget = async () => {
    try { await secrets.delete(VOUCH) } catch (e) { log.error('event.forget_failed', { code: errorCode(e), error: describeError(e), then: '设置文件里已经是没确认过' }); undoLate(e) }
  }
  const vouch = async (before: Settings, after: Settings) => {
    if (!after.confirmed || (before.confirmed && JSON.stringify(vouchFor(before)) === JSON.stringify(vouchFor(after)))) return
    try {
      await secrets.set(VOUCH, JSON.stringify(vouchFor(after)))
    } catch (e) {
      undoLate(e)
      // 等不到回话的，再问也是等
      const none = errorCode(e) !== VAULT_TIMEOUT && (await secrets.protection().catch(() => '')) === 'unavailable'
      log[none ? 'warn' : 'error']('event.vouch_failed', { error: describeError(e), then: none ? '没有系统密码库，只记在设置文件里' : after.mode === 'event' ? '记不下来，不开' : '照样切回静默' })
      if (!none && after.mode === 'event') throw new MailError('local', 'EVENT_RECORD', '人点过的记录存不进去', e)
    }
  }

  return {
    /** 启动时读一次。读不懂就留一份旧的，从空的开始，并且记错误。 */
    load: () => alone(async () => {
      let raw: string
      try {
        raw = await fs.promises.readFile(file, 'utf8')
      } catch (e) {
        if ((e as { code?: string }).code === 'ENOENT') log.info('config.none', { file })
        else { unread = e; log.error('config.unreadable', { file, error: describeError(e), then: '不动它，这次不能改设置' }) }
        return
      }
      try {
        now = parse(raw, log)
        upgraded = now.accounts.length > 0 && (JSON.parse(raw) as { settings?: Partial<Settings> }).settings?.language === undefined
      } catch (e) {
        const kept = path.join(dir, `config.broken-${Date.now()}.json`)
        log.error('config.broken', { file, kept, error: describeError(e) })
        await fs.promises.rename(file, kept).catch((x: unknown) => log.warn('config.keep_failed', { error: describeError(x) }))
        return
      }
      log.info('config.loaded', { accounts: now.accounts.map((a) => ({ id: a.id, provider: a.provider, imap: `${a.imap.host}:${a.imap.port}`, smtp: `${a.smtp.host}:${a.smtp.port}`, password: a.secretRef === null ? '只在内存里，要重填' : '加密存储' })), mode: now.settings.mode, every: now.settings.every })
      if (now.settings !== orSilent(now.settings)) { log.warn('event.no_accounts', { then: '名单是空的，改成静默' }); await write({ ...now, settings: orSilent(now.settings) }).catch(() => { now = { ...now, settings: orSilent(now.settings) } }) }
      await checkVouched()
      await sweep()
    }),
    accounts: () => now.accounts.map(plain),
    account: (id: string) => { const a = now.accounts.find((x) => x.id === id); return a ? plain(a) : null },
    memoryOnly: (id: string) => now.accounts.find((a) => a.id === id)?.secretRef === null,
    settings: view,
    upgraded: () => upgraded,
    /** 副驾驶停着、在等核对，还是不再试了；null 是没有这回事。 */
    eventCheck: () => (hold && now.settings.mode === 'event' ? (hold.gaveUp ? 'gave-up' as const : 'checking' as const) : null),
    stop: release,
    saveSettings: (next: Partial<Settings>) => alone(async () => {
      const after = orSilent(mergeSettings(now.settings, next))
      const before = view()
      // 还没核对过，改的又不是收信方式：照存，接着等核对
      if (hold && next.mode === undefined && after.mode === now.settings.mode) return write({ ...now, settings: after })
      if (after.mode === 'silent') {
        // 切静默先写文件，不等加密存储：文件里是静默，下次启动就是静默。vouch 自己会记出错，不会抛
        const unsure = hold !== null
        await write({ ...now, settings: unsure ? { ...after, confirmed: false } : after })
        release()
        recording = recording.then(() => (unsure ? forget() : vouch(before, after)))
        return
      }
      await recording // 前面切静默的那笔先记完，不然会把这次的盖掉
      try {
        await vouch(before, after) // 先记再写：写到一半断电，下次启动宁可是静默
      } catch (e) {
        // 没核对过时又开了一次、没开成：这笔可能晚到，不能拿它去核对原来的，所以不再等核对
        if (hold) { log.warn('event.check_dropped', { why: '人重新开启，没记成', then: '改成静默，要重新确认' }); release(); await toUnconfirmed() }
        throw e
      }
      await write({ ...now, settings: after })
      release()
    }),

    async password(id: string): Promise<string | null> {
      const had = known.get(id)
      if (had !== undefined) return had
      const mine = now.accounts.find((a) => a.id === id)
      const ref = mine?.secretRef
      if (!mine || !ref) return null
      try {
        const raw = await secrets.get(ref)
        if (raw === null) { log.warn('secret.missing', { account: id, ref }); return null }
        const { password: value, ...saved } = unseal(raw), mineNow = boundTo(mine)
        log.hide(value ?? raw, usersOf(mine))
        if (!value || (Object.keys(mineNow) as (keyof typeof mineNow)[]).some((k) => saved[k] !== mineNow[k])) {
          log.error('secret.host_mismatch', { account: id, now: mineNow, saved, then: '设置里的服务器、登录名或地址和存密码时的不一样，密码不发，等人重填' })
          throw new MailError('no-password', 'HOST_CHANGED', '服务器换过了')
        }
        known.set(id, value)
        return value
      } catch (e) {
        if (e instanceof MailError) throw e
        log.error('secret.read_failed', { account: id, ref, error: describeError(e) })
        return null
      }
    },
    /**
     * 写不进去就抛错，并保证原来的设置和密码都还在。password 空着就沿用原来的。
     * was 是动手改的时候看到的样子，null 是新加。等试连接、等人确认的工夫里账号又变过，就不存：不然会把刚改好的退回去。
     */
    saveAccount: (was: SavedAccount | null, account: Omit<SavedAccount, 'id'>, password: string) => alone(async () => {
      const id = was?.id ?? null
      const old = now.accounts.find((a) => a.id === id)
      if (was && old && JSON.stringify(plain(old)) !== JSON.stringify(was)) { log.warn('account.save_stale', { account: id, then: '这期间账号又改过，不存' }); throw new MailError('bad-input', 'ACCOUNT_CHANGED', '这个邮箱刚改过') }
      if (now.accounts.some((a) => a.id !== id && sameAddr(a.addr, account.addr))) throw new MailError('bad-input', 'TAKEN', '这个邮箱已经加过了')
      if (id !== null && !old) throw new MailError('not-found', 'ACCOUNT', '没有这个邮箱') // 等人确认的工夫里可能删掉了
      const mine = old?.id ?? `a_${randomBytes(4).toString('hex')}`
      let ref = old?.secretRef ?? null
      const before = now
      if (password) {
        log.hide(password, usersOf(account))
        ref = null
        const protection = await secrets.protection().catch((e: unknown) => { log.warn('secret.protection_unknown', { error: describeError(e) }); return 'unavailable' })
        if (protection === 'unavailable') log.warn('secret.memory_only', { account: mine, why: '这台电脑没有系统密码库，关掉 Orca 要重填' })
        else {
          ref = `pw-${randomBytes(8).toString('hex')}`
          await write({ ...now, cleanup: [...now.cleanup, ref] })
          try { await secrets.set(ref, seal(password, account)) } catch (e) { log.warn('secret.memory_only', { account: mine, why: '加密存储写不进去', error: describeError(e) }); ref = null }
        }
      }
      const kept: Kept = { ...account, id: mine, secretRef: ref }
      const retired = password && old?.secretRef ? [old.secretRef] : []
      try {
        await write({ ...now, accounts: old ? now.accounts.map((a) => (a.id === mine ? kept : a)) : [...now.accounts, kept], cleanup: [...now.cleanup.filter((r) => r !== ref), ...retired] })
      } catch (e) {
        if (password && ref) { now = { ...before, cleanup: [...before.cleanup, ref] }; await sweep() }
        throw e
      }
      if (password) known.set(mine, password)
      await sweep()
      return mine
    }),
    removeAccount: (id: string) => alone(async () => {
      const old = now.accounts.find((a) => a.id === id)
      if (!old) return false
      const before = now.settings
      known.delete(id)
      await write({ ...now, accounts: now.accounts.filter((a) => a.id !== id), settings: orSilent({ ...now.settings, eventAccounts: now.settings.eventAccounts.filter((x) => x !== id) }), cleanup: [...now.cleanup, ...(old.secretRef ? [old.secretRef] : [])] })
      const after = now.settings
      if (!hold && before.mode !== after.mode) recording = recording.then(() => vouch(before, after)) // 最后一个参加的删掉了，改成了静默
      await sweep()
      return true
    }),
    /** 全部清掉。文件写不了也要把密码删掉：人要的就是立刻删除。 */
    wipe: () => alone(async () => {
      known.clear()
      upgraded = false
      await recording // 还没记完的先记完，不然删了又写回来
      // 以前坏掉、留着没删的设置文件：里面记着密码的编号，密码还在加密存储里
      const lost: string[] = []
      const names = await fs.promises.readdir(dir).catch((e: unknown) => { log.warn('config.broken_list_failed', { error: describeError(e) }); return [] as string[] })
      for (const name of names.filter((f) => /^config\.(broken-|json\.\d+\.tmp$)/.test(f))) {
        try {
          lost.push(...(await fs.promises.readFile(path.join(dir, name), 'utf8')).match(/pw-[0-9a-f]{16}/g) ?? [])
          await fs.promises.rm(path.join(dir, name))
        } catch (e) { log.error('config.broken_not_removed', { name, error: describeError(e) }) }
      }
      const next: Stored = { version: 1, accounts: [], settings: DEFAULTS, cleanup: [...new Set([...now.cleanup, ...lost, ...(now.settings.confirmed ? [VOUCH] : []), ...now.accounts.flatMap((a) => (a.secretRef ? [a.secretRef] : []))])] }
      await write(next).catch(() => { now = next })
      release()
      await sweep()
    })
  }
}
