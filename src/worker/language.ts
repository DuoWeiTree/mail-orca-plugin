// 后台说哪种话：人在设置里选定的最大；没选就跟着 Orca 的界面语言，这个只有面板拿得到，面板打开时会报过来，存着下次用。
// 面板还没报过时：以前装过旧版的先用中文（旧版只有中文，不能一升级就变），新装的看这台电脑的系统语言。怎么定的都记一行。
import type { Settings } from '../protocol.ts'
import { lang, langOf, setLang, type Lang } from '../ui/lang.js'
import { describeError, errorCode, type Log } from './log.ts'
import type { Run } from './system/run.ts'

const NOTE = 'orca-locale'
/** 语言标记的样子，比如 zh-CN。别的不收。 */
const TAG = /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8}){0,3}$/

/** 这台电脑的系统语言。不用 Intl：Orca 用的 Bun 不管系统是什么都答 en-US。查不到返回 null。 */
export async function systemLocale(d: { platform: NodeJS.Platform; env: NodeJS.ProcessEnv; run: Run; log: Log }): Promise<{ locale: string; from: string } | null> {
  for (const k of ['LC_ALL', 'LC_MESSAGES', 'LANG'] as const) { const v = (d.env[k] ?? '').split(/[.@]/)[0]!; if (TAG.test(v)) return { locale: v, from: k } }
  // Mac 和 Windows 上从桌面打开的程序没有这几个变量（这两种没有实测）
  const ask: [string, string[], RegExp] | null = d.platform === 'darwin' ? ['defaults', ['read', '-g', 'AppleLocale'], /^\s*([\w-]+)/] : d.platform === 'win32' ? ['reg', ['query', 'HKCU\\Control Panel\\International', '/v', 'LocaleName'], /REG_SZ\s+([\w-]+)/] : null
  if (!ask) return null
  const started = Date.now()
  try {
    const r = await d.run(ask[0], ask[1], { timeoutMs: 2_000, log: d.log }), v = ask[2].exec(r.stdout)?.[1] ?? ''
    if (r.code === 0 && TAG.test(v)) return { locale: v, from: ask[0] }
    d.log.warn('language.system_unreadable', { cmd: ask[0], code: r.code, got: v.slice(0, 40), ms: Date.now() - started })
  } catch (e) { d.log.warn('language.system_unreadable', { cmd: ask[0], code: errorCode(e), ms: Date.now() - started, error: describeError(e) }) }
  return null
}

export function createLanguage(d: {
  log: Log; choice: () => Settings['language']; /** 装过没有语言这一项的旧版，而且加过邮箱。 */ upgraded: () => boolean
  note: (k: string) => string | null; putNote: (k: string, v: string) => void; system: () => ReturnType<typeof systemLocale>; onChange: () => void
}) {
  const { log } = d
  let locale: string | null = null
  let system: Awaited<ReturnType<typeof systemLocale>> = null
  let last = ''
  /** 按现在知道的重新定一次。定法变了才记日志。 */
  const settle = (when: string): Lang => {
    const choice = d.choice()
    const by = choice !== 'auto' ? { to: choice, by: 'chosen' } : locale ? { to: langOf(locale), by: 'orca', locale } : d.upgraded() ? { to: 'zh' as const, by: 'upgraded' } : system ? { to: langOf(system.locale), by: 'system', locale: system.locale, from: system.from } : { to: langOf(null), by: 'default' }
    const text = JSON.stringify({ choice, ...by })
    if (text !== last) {
      last = text
      const x = { when, choice, ...by }
      if (by.by === 'chosen' || by.by === 'orca') log.info('language.set', x)
      else log.warn('language.set', { ...x, why: '还不知道 Orca 的界面语言', then: '先用这个，面板打开过就跟着 Orca' })
    }
    if (setLang(by.to)) d.onChange()
    return lang()
  }
  return {
    settle,
    async start(): Promise<void> {
      try {
        const saved = d.note(NOTE)
        if (saved && TAG.test(saved)) locale = saved
      } catch (e) { log.error('language.unread', { error: describeError(e), then: '当面板没报过' }) }
      if (d.choice() === 'auto' && !locale && !d.upgraded()) system = await d.system()
      settle('启动')
    },
    /** 本机数据清掉以后：选的话也没了，但 Orca 的界面语言没变，接着记。 */
    wiped(): void { if (locale) d.putNote(NOTE, locale); settle('清除数据') },
    /** 面板报来的。 */
    heard(said: string, from: 'orca' | 'browser'): void {
      if (typeof said !== 'string' || !TAG.test(said)) { log.warn('language.odd_locale', { locale: String(said).slice(0, 40), from, then: '不用它，照原来的' }); return }
      if (from === 'browser') log.warn('language.no_orca_locale', { locale: said, then: 'Orca 没给界面语言，用浏览器的' })
      if (said !== locale) { d.putNote(NOTE, said); locale = said }
      settle('面板打开')
    }
  }
}
