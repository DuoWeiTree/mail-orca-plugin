// 给人看的话：出错怎么说、为什么被过滤、多久收一次。面板、本机网页和后台共用，不碰页面。每一句的字在 lang-zh.js、lang-en.js。
import { plainly } from './common.js'
import { has, joined, pick, t } from './lang.js'
/** @import { Fail, State, Account, Pending } from '../protocol.ts' */
/** @param {Fail} f @returns {string} */
export function failText(f) {
  const side = t(f.side === 'smtp' ? 'side.out' : 'side.in')
  switch (f.kind) {
    case 'dns': case 'refused': case 'timeout': case 'silent': case 'network': case 'server': return t(`fail.${f.kind}`, { side })
    case 'proxy': case 'auth': case 'rejected': case 'local': return t(`fail.${f.kind}`)
    case 'auth-send': return t('fail.authSend')
    case 'cert-expired': return t('fail.certExpired', { side })
    case 'cert-name': return f.cert ? t(f.cert.try ? 'fail.certNameTry' : 'fail.certNameUse', { side, names: joined(f.cert.names), host: f.cert.try }) : t('fail.certName', { side })
    case 'cert-untrusted': return t('fail.certUntrusted', { side })
    case 'no-tls': return t('fail.noTls', { side })
    case 'no-password': return t(f.code === 'HOST_CHANGED' ? 'bad.HOST_CHANGED' : 'fail.noPassword')
    case 'too-big': return t(f.code === 'TEXT' ? 'fail.tooBigText' : f.code === 'DROP' ? 'fail.tooBigDrop' : 'fail.tooBig')
    case 'not-found': return t(f.code === 'TRASH_GONE' ? 'fail.trashGone' : f.code === 'HTML' ? 'fail.html' : 'fail.notFound')
    case 'bad-input': return pick(`bad.${f.code}`, 'bad.other')
    case 'unsupported': return pick(`cannot.${f.code}`, 'cannot.other')
    case 'no-bot': return t('fail.noBot')
    case 'not-yet': return t('fail.notYet')
    default: return t('fail.unknown')
  }
}
/** 提示条里放得下的短说法。 @param {Fail | null} f */
export function failShort(f) {
  if (!f) return t('why.unknown')
  if (f.kind.startsWith('cert-')) return t('short.cert')
  const key = { 'auth-send': 'short.auth', 'no-password': 'short.noPassword' }[/** @type {string} */ (f.kind)] ?? `short.${f.kind}`
  return has(key) ? t(key) : failText(f)
}
/** 测试连接没通过时的标题：密码、连不上、证书三类，其余归「没通过」。 @param {Fail} f */
export function failTitle(f) {
  if (f.kind === 'no-password') return t('title.password')
  if (f.kind === 'auth' || f.kind === 'auth-send') return t(f.side === 'smtp' || f.kind === 'auth-send' ? 'title.authOut' : 'title.authIn')
  const which = f.side === 'smtp' ? 'Out' : f.side === 'imap' ? 'In' : ''
  if (f.kind.startsWith('cert-')) return t(`title.cert${which}`)
  return ['dns', 'refused', 'timeout', 'silent', 'network', 'proxy', 'no-tls'].includes(f.kind) ? t(`title.connect${which}`) : t('title.other')
}
/** 后台回答的是「没做成」。约定见 protocol.ts 的 failed：信自己也有 fail 这一栏，那种不算。 @param {any} x @returns {x is { fail: Fail }} */
export const failed = (x) => typeof x === 'object' && x !== null && 'fail' in x && x.fail !== null && !('id' in x)

export const EVERY = /** @type {const} */ ([0, 5, 15, 30, 60])
/** @param {number} n */
export const everyName = (n) => pick(`every.${n}`)
/** @param {number} n */
export const everyText = (n) => (n === 0 ? t('every.manual') : t('every.each', { x: everyName(n) }))
/** @type {Record<string, string>} */
const TONE = { ads: 'warn', list: 'accent', junk: 'warn', rule: 'warn' }
export const whyName = (/** @type {string} */ w) => pick(`tag.${w}`, 'tag.other')
export const whyTone = (/** @type {string} */ w) => TONE[w] ?? 'muted'
export const providerName = (/** @type {string} */ p) => pick(`prov.${p}`, 'prov.other')

/** 换了 bot（不是多加邮箱）。 @param {Pending} p */
export const swapsBot = (p) => { const was = p.was; return !!was && (was.bot.id !== p.bot?.id || (p.accounts ?? []).every((a) => was.accounts.includes(a.id))) }
/** 确认卡上的两个按钮。网页要说「去点哪个」，和面板用同一份，名字才对得上。 @param {Pending} p @returns {{ no: string, yes: string }} */
export function buttonsOf(p) {
  if (p.kind === 'remove' || p.kind === 'wipe') return { no: t('cancel'), yes: t(`yes.${p.kind}`) }
  const what = p.kind !== 'event' ? p.kind : !p.was ? 'on' : swapsBot(p) ? 'swap' : 'more'
  return { no: t(`no.${what}`), yes: t(`yes.${what}`) }
}
/** 这件事是要做什么，一句短的。 @param {Pending} p */
export function thingOf(p) {
  const was = p.was, bot = p.bot?.name ?? ''
  if (p.kind !== 'event') return t(`thing.${p.kind}`, { addr: plainly(p.addr) })
  if (!was) return t('thing.on')
  return swapsBot(p) ? t('thing.swap', { bot }) : t('thing.more', { bot, addrs: joined((p.accounts ?? []).filter((a) => !was.accounts.includes(a.id)).map((a) => plainly(a.addr))) })
}
/** 网页上固定写着的那一句。只给这个网页自己提的事。 @param {Pending[]} all */
export function nextStep(all) {
  if (all.length === 0) return ''
  const names = joined([...new Set(all.map((p) => t('step.quoted', { s: buttonsOf(p).yes })))]), things = all.map(thingOf)
  return all.length === 1 ? t('step.one', { thing: things[0], names }) : t('step.many', { n: all.length, things: things.join(t('semi')), names })
}

/** 副驾驶能不能直接打开：在网页里确认过，bot 和邮箱也都还在。不能就要先去网页。 @param {State} s */
export const eventReady = (s) => s.settings.confirmed && s.settings.bot !== null && s.settings.eventAccounts.some((id) => s.accounts.some((a) => a.id === id))
/** 开启副驾驶时说清楚从哪封算起、多久交。 @param {State} s */
export const onlyNew = (s) => t('onlyNew', { n: s.settings.batch.waitMinutes })
/** 这个 bot 现在能不能用；null 是没问题。 @param {State} s */
export function botTrouble(s) {
  const p = s.handoff.problem, name = s.settings.bot?.name ?? 'bot', n = s.handoff.waiting
  if (p === 'bot-gone') return { bad: true, title: t('bot.gone'), sub: t('bot.gone.sub'), act: 'web-filter', label: t('bot.choose') }
  if (s.eventCheck === 'checking') return { bad: false, title: t('bot.checking'), sub: t('bot.checking.sub'), act: '', label: '' }
  if (s.eventCheck) return { bad: false, title: t('bot.unchecked'), sub: t('bot.unchecked.sub'), act: 'web-filter', label: t('bot.turnOn') }
  if (s.settings.mode !== 'event') return null
  if (p === 'bot-paused') return { bad: false, title: t('bot.paused', { name }), sub: t('bot.paused.sub', { n }), act: 'web-filter', label: t('bot.swap') }
  if (p === 'cli') return { bad: false, title: t('bot.cli'), sub: t('bot.cli.sub', { n }), act: '', label: '' }
  if (p === 'unread') return { bad: false, title: t('bot.unread', { name }), sub: t('bot.unread.sub'), act: 'web-filter', label: t('bot.swap') }
  return null
}
/** AI 技能哪一处没做成，为什么。 @param {string} code */
export const skillWhy = (code) => { const text = pick(`skill.${code}`, 'skill.other'); return code.startsWith('MAIL_') ? text : t('skill.code', { text, code }) }
/** 本机文件坏过。 @param {State} s */
export function brokenText(s) {
  const b = (s.broken ?? []).find((x) => x.what === 'config') ?? s.broken?.[0]
  if (!b) return null
  return { title: t(b.what === 'config' ? 'broken.config' : 'broken.store'), sub: b.what === 'config' ? '' : t('broken.store.sub'), tip: t('broken.tip', { file: b.file }) }
}
/** 一个邮箱现在怎样。 @param {Account} a @returns {{ tone: 'ok' | 'warn' | 'danger' | 'accent', text: string }} */
export function phaseOf(a) {
  if (a.phase === 'failed') return { tone: 'danger', text: failShort(a.fail) }
  if (a.phase === 'reconnecting') return { tone: 'warn', text: t('phase.reconnecting') }
  if (a.phase === 'checking') return { tone: 'accent', text: t('phase.checking') }
  return { tone: 'ok', text: t('phase.ok') }
}
