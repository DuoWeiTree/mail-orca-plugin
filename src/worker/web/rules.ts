// 设置网页提的事，哪些直接生效，哪些要人在 Orca 的邮件面板上点一次。只写在这一处，方案 19.1 有同一张表。
// 网页的钥匙会经过浏览器，同一台电脑上别的程序可能抢到，所以默认都要确认：
// - 请求不在 CALLS 里，网页调不了；
// - 字段不在 ACCOUNT、SETTINGS 里，或者没写「直接」，就要确认。
// 加请求、加字段时在这里归类，忘了的话类型检查和 tests/box/confirm.test.mjs 都会报错。
import type { AccountInput, CallName, Door, Pending, SavedAccount, Settings } from '../../protocol.ts'

/** 只读：什么都不改。直接：马上生效，why 写为什么无害。确认：人在面板上点了才生效。看字段：由改了哪几样决定。 */
export type Rule = { how: '只读' | '直接' | '确认' | '看字段'; why: string }
const read = (why: string): Rule => ({ how: '只读', why }), direct = (why: string): Rule => ({ how: '直接', why }), ask = (why: string): Rule => ({ how: '确认', why })

export const CALLS = {
  'state': read('看现在的设置和状态，里面没有密码'),
  'bots': read('列出有哪些 bot'),
  'account.guess': read('按地址查是哪家邮箱'),
  'account.folders': read('列出文件夹的名字'),
  'account.test': read('登录一次就退出，不保存。不填密码时只能连原来的服务器、用原来的登录名'),
  'account.save': { how: '看字段', why: '新加邮箱一律要确认；改现有邮箱看改了哪几样' },
  'account.remove': ask('这台电脑上的信和草稿会没掉'),
  'settings.save': { how: '看字段', why: '看改了哪几样' },
  'blocked': read('列出被过滤的信'),
  'blocked.peek': read('只能看被过滤的那些信'),
  'blocked.pass': direct('只是把一封信交给人已经确认过的那个 bot；顺便加进「绝不拦」的也只是这个寄信人'),
  'skill.set': direct('只把插件自带的技能放进两个固定的文件夹，或者收走自己放的；不含密码，也不改收信和发信'),
  'wipe': ask('这台电脑上的数据会全部没掉'),
  'ui.version': direct('只往日志里写一行，限了长度和次数'),
  'ui.error': direct('只往日志里写一行，限了长度和次数')
} satisfies Partial<Record<CallName, Rule>>

type DoorKey = `${'imap' | 'smtp'}.${keyof Door}`
export const ACCOUNT: Record<Exclude<keyof AccountInput, 'imap' | 'smtp'> | DoorKey, Rule> = {
  id: ask('空着就是新加：以后可能从它发信、把它的信交给 bot'),
  password: direct('其余都没变时，只能换成这个邮箱自己的密码：要先登录得上才存'),
  name: direct('只是显示用，限 30 字、不能换行；确认卡和「发件」都写地址，不靠名字认'),
  addr: ask('人是靠地址认邮箱的，发出的信也写它。变了要重填密码'),
  login: ask('决定信进谁的账号。变了要重填密码'),
  sender: ask('写在发出的每封信上'),
  provider: ask('不同的邮箱，认「核实过没有」的办法不同'),
  sentFolder: ask('里面的信都当成主人发的，收件人就成了「往来过的人」'),
  'imap.host': ask('信从哪台服务器来。变了要重填密码'), 'imap.port': ask('同上'), 'imap.tls': ask('连接的加密方式'),
  'smtp.host': ask('信交给哪台服务器发。变了要重填密码'), 'smtp.port': ask('同上'), 'smtp.tls': ask('连接的加密方式')
}

/** 有方向的拆成两条：打开和关掉、加和去掉，后果不一样。 */
type SettingKey = 'language' | 'mode.event' | 'mode.silent' | 'every' | 'bot' | 'eventAccounts.add' | 'eventAccounts.remove' | 'confirmed' | `filter.${keyof Settings['filter']}` | `batch.${keyof Settings['batch']}`
const FILTER = '只影响哪些信交给人确认过的 bot。信都还在收件箱，每小时交多少封另有上限；明确的登录验证码、自动回复始终不交'
export const SETTINGS: Record<SettingKey, Rule> = {
  'mode.event': ask('新信从此交给 bot 看，第一次和重新开都算'),
  'mode.silent': direct('只会少交，信都还在收件箱'),
  language: direct('只换界面和说明用的话，信和设置都不动'),
  every: direct('只是隔多久收一次，最少 5 分钟；改成仅手动也只是晚点看到，信都在服务器上'),
  bot: ask('新信从此交给另一个 bot 看'),
  'eventAccounts.add': ask('又多一个邮箱的信交给 bot 看'),
  'eventAccounts.remove': direct('只会少交'),
  confirmed: ask('网页写了不算，只有人在面板上点过才由后台记下'),
  'filter.junk': direct(FILTER), 'filter.bounce': direct(FILTER), 'filter.list': direct(FILTER), 'filter.ads': direct(FILTER), 'filter.system': direct(FILTER), 'filter.notToMe': direct(FILTER), 'filter.stranger': direct(FILTER),
  'filter.allow': direct(FILTER), 'filter.block': direct(FILTER),
  'batch.max': direct('只影响攒几封交一次，最多 20'), 'batch.waitMinutes': direct('只影响等多久交一次，最多 30 分钟'), 'batch.perSenderHour': direct('最多 20；陌生人合计、所有人合计另有上限')
}

/** 改了哪几样。一样样自己去比，不靠列名单：以后多了字段也比得到。 */
function differ(a: Record<string, unknown>, b: Record<string, unknown>, deep: string[]): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => {
    if (deep.includes(k)) return differ(a[k] as Record<string, unknown>, b[k] as Record<string, unknown>, []).map((x) => `${k}.${x}`)
    return JSON.stringify(a[k]) === JSON.stringify(b[k]) ? [] : [k]
  })
}
/** 没归类的当成要确认。 */
const needs = (rules: Record<string, Rule>, k: string) => !Object.hasOwn(rules, k) || rules[k]!.how !== '直接'
export const accountChanges = (old: Omit<SavedAccount, 'id'>, next: Omit<SavedAccount, 'id'>): string[] => differ({ ...old, id: null }, { ...next, id: null }, ['imap', 'smtp'])
/** 变了的那几样，写成确认卡上的字。 */
export function describeChanges(old: Omit<SavedAccount, 'id'>, next: Omit<SavedAccount, 'id'>, keys: string[]): NonNullable<Pending['changes']> {
  const door = (d: Door, tls: boolean) => `${d.host}:${d.port}${tls ? (d.tls === 'direct' ? ' (SSL/TLS)' : ' (STARTTLS)') : ''}`
  const text = (a: object, k: string) => { const v = (a as Record<string, unknown>)[k]; return typeof v === 'string' ? v : JSON.stringify(v ?? '') }
  return [...new Set(keys.map((k) => k.split('.')[0]!))].map((what) => {
    if (what === 'imap' || what === 'smtp') { const tls = keys.includes(`${what}.tls`); return { what, from: door(old[what], tls), to: door(next[what], tls) } }
    if (what === 'login') return { what, from: old.login || old.addr, to: next.login || next.addr }
    return { what, from: text(old, what), to: text(next, what) }
  })
}
export function settingChanges(old: Settings, next: Settings): string[] {
  return differ(old, next, ['filter', 'batch']).flatMap((k) => {
    if (k === 'mode') return [`mode.${next.mode}`]
    if (k === 'bot') return old.bot?.id === next.bot?.id ? [] : ['bot'] // 名字由后台查，网页报的不算
    if (k === 'eventAccounts') return [...(next.eventAccounts.some((x) => !old.eventAccounts.includes(x)) ? ['eventAccounts.add'] : []), ...(old.eventAccounts.some((x) => !next.eventAccounts.includes(x)) ? ['eventAccounts.remove'] : [])]
    return [k]
  })
}
export const accountAsks = (changes: string[]) => changes.filter((k) => needs(ACCOUNT, k))
export const settingAsks = (changes: string[]) => changes.filter((k) => needs(SETTINGS, k))
