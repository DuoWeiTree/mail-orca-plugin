// 给人看的话：出错怎么说、为什么被过滤、多久收一次。面板和本机网页共用，不碰页面。
// 出错的说法和 src/copy.ts 一致：本机网页只能载入 .js，所以这里另有一份，由 tests/box/ui.test.mjs 逐条比对，改一边忘了另一边会报错。
import { plainly } from './common.js'
/** @import { Fail, State, Account, Pending } from '../protocol.ts' */
const CERT = '。没有登录，密码没有发出去'
/** @type {Record<string, string>} */
const CANNOT = {
  NO_TRASH: '没有删：这个邮箱里找不到「已删除」文件夹。先在邮箱网页里建一个叫「已删除」的文件夹，再来删',
  NO_MOVE: '没有删：这个邮箱的服务器不支持移动单独几封信，硬删可能连累别的信。请到邮箱网页里删',
  NO_FOLDER: '没有移回：原来的文件夹已经没有了。请到邮箱网页的「已删除」里处理'
}
/** @type {Record<string, string>} */
const BAD = {
  ADDR: '邮箱地址写得不对', HOST: '服务器地址或端口写得不对', NO_TO: '还没有收件人', TO: '有收件人的地址写得不对', CHANGED: '草稿的内容在你看过以后变了，没有发。请重新看一遍再发', HOST_CHANGED: '服务器、端口、地址或登录名换了，要重新填一次密码', HIDDEN: '地址、登录名或服务器里有看不见的字符，删掉重新手打一遍', ACCOUNT_CHANGED: '这个邮箱刚刚又改过，没有存。打开看一下再改', ASK_MANY: '提得太快了，过一分钟再试', ASK_FULL: '等着确认的太多了，先到 Orca 的邮件面板上处理掉', DOUBT: '上次不确定有没有发出，先看一下「已发送」',
  TAKEN: '这个邮箱已经加过了', PART: '没有这个附件', FILE_GONE: '有附件在电脑上找不到了，或者内容变了', CONFIRM: '没有确认', SETTINGS: '设置的数值不对', EMPTY: '要写点内容', FULL: 'AI 草稿太多了，先处理掉一些', SENDING: '正在发信，等它发完再试', TOO_MANY: '参加副驾驶的邮箱最多 6 个', TOO_MANY_IDS: '一次最多 500 封，这次一封都没动。分几次来', NO_REV: '面板没说清要发哪一版，没有发。关掉面板再打开试试', PICKING: '选文件的窗口还开着，选完或关掉再发', ASK_GONE: '没有改：这一条过期了，或者刚又变过。要改就再来一次', ASK_BUSY: '正在处理，等一下', REVOKED: '没有保存：这个网页已经作废，请从 Orca 的邮件面板重新打开', GROUP_CHANGED: '没有删：这组信刚变过，看一眼再删', UPLOAD: '没有传完整，再试一次'
}
/** @param {Fail} f @returns {string} */
export function failText(f) {
  const send = f.side === 'smtp' ? '发信' : '收信'
  switch (f.kind) {
    case 'dns': return `找不到${send}服务器，检查地址有没有写错`
    case 'refused': return `${send}服务器没有开这个端口`
    case 'timeout': return `连不上${send}服务器，检查网络或代理`
    case 'silent': return `${send}服务器连上了，但没有回应`
    case 'network': return `和${send}服务器的连接断了`
    case 'proxy': return '代理用不了，检查系统里的代理设置'
    case 'auth': return '密码或授权码不对（收信）'
    case 'auth-send': return '密码或授权码不对（发信）'
    case 'cert-expired': return `${send}服务器的证书过期了${CERT}`
    case 'cert-name': return f.cert ? `${send}服务器的证书是 ${f.cert.names.join('、')} 的，和填的地址对不上${CERT}。${f.cert.try ? `确认这是你的邮箱服务商，再把${send}服务器换成 ${f.cert.try} 试试` : '把服务器地址换成证书上的名字试试'}` : `证书和${send}服务器的名字对不上，地址可能填错了${CERT}`
    case 'cert-untrusted': return `${send}服务器的证书没有经过认证${CERT}。公司自建的邮箱要先把证书装进系统；装了安全软件的，看看它的邮件防护是不是换掉了证书`
    case 'no-tls': return `${send}服务器的这个端口不能加密，没有连。换一个端口试试`
    case 'no-password': return f.code === 'HOST_CHANGED' ? BAD.HOST_CHANGED : '这台电脑上没有存密码，请重新填一次'
    case 'too-big': return f.code === 'TEXT' ? '正文太长，存不下。把长的内容放进附件' : f.code === 'DROP' ? '拖进来的合计不能超过 20 MB' : '信太大，超过了上限'
    case 'rejected': return '发信服务器没有收下'
    case 'server': return `${send}服务器出错了，过一会儿再试`
    case 'local': return '这台电脑上出错了，详情在日志里'
    case 'not-found': return f.code === 'TRASH_GONE' ? '「已删除」里已经没有这封信，可能被清空了' : f.code === 'HTML' ? '这封信只有文字，没有别的样子' : '已经不在了，可能被删掉或移走了'
    case 'bad-input': return BAD[f.code ?? ''] ?? '填的内容不对'
    case 'unsupported': return CANNOT[f.code ?? ''] ?? '这个版本还不支持这种邮箱'
    case 'no-bot': return '先选一个 bot'
    case 'not-yet': return '这个版本还没有这个功能'
    default: return '出了没见过的问题，详情在日志里'
  }
}
/** 提示条里放得下的短说法。 @param {Fail | null} f */
export function failShort(f) {
  if (!f) return '原因不明'
  if (f.kind.startsWith('cert-')) return '服务器证书有问题'
  return { auth: '密码或授权码不对', 'auth-send': '密码或授权码不对', dns: '找不到服务器', refused: '服务器没开这个端口', timeout: '服务器连不上', silent: '服务器没有回应', network: '连接断了', 'no-password': '要重新填密码', proxy: '代理用不了', server: '服务器出错', local: '电脑上出错' }[/** @type {string} */ (f.kind)] ?? failText(f)
}
/** 测试连接没通过时的标题：密码、连不上、证书三类，其余归「没通过」。 @param {Fail} f */
export function failTitle(f) {
  if (f.kind === 'no-password') return '要填密码'
  if (f.kind === 'auth' || f.kind === 'auth-send') return f.side === 'smtp' || f.kind === 'auth-send' ? '发信：密码或授权码不对' : '收信：密码或授权码不对'
  const which = f.side === 'smtp' ? '发信服务器' : f.side === 'imap' ? '收信服务器' : '邮箱服务器'
  if (f.kind.startsWith('cert-')) return `${which}的安全证书有问题`
  return ['dns', 'refused', 'timeout', 'silent', 'network', 'proxy', 'no-tls'].includes(f.kind) ? `连不上${which}` : '没通过'
}
/** 后台回答的是「没做成」。约定见 protocol.ts 的 failed：信自己也有 fail 这一栏，那种不算。 @param {any} x @returns {x is { fail: Fail }} */
export const failed = (x) => typeof x === 'object' && x !== null && 'fail' in x && x.fail !== null && !('id' in x)

export const EVERY = /** @type {const} */ ([[0, '仅手动'], [5, '5 分钟'], [15, '15 分钟'], [30, '30 分钟'], [60, '1 小时']])
/** @param {number} n */
export const everyText = (n) => (n === 0 ? '仅手动' : `每 ${EVERY.find(([v]) => v === n)?.[1] ?? `${n} 分钟`}`)
export const NO_PUSH = '这个邮箱不能即时通知，会改成每 2 分钟看一次'
/** @type {Record<string, [name: string, tone: string]>} */
const WHY = {
  ads: ['群发邮件', 'warn'], list: ['订阅列表', 'accent'], system: ['系统通知', 'muted'], code: ['验证码', 'muted'], 'auto-reply': ['自动回复', 'muted'], bounce: ['退信', 'muted'], junk: ['垃圾邮件', 'warn'],
  'not-to-me': ['没直接写给你', 'muted'], rule: ['你加的规则', 'warn'], self: ['你自己发的', 'muted'], stranger: ['陌生人', 'muted'], switched: ['切回了静默', 'muted']
}
export const whyName = (/** @type {string} */ w) => WHY[w]?.[0] ?? '其他'
export const whyTone = (/** @type {string} */ w) => WHY[w]?.[1] ?? 'muted'
/** @type {Record<string, string>} */
const PROVIDERS = { aliyun: '阿里企业邮箱', dingtalk: '钉钉企业邮箱', exmail: '腾讯企业邮箱', qq: 'QQ 邮箱', netease: '网易邮箱', 'netease-qiye': '网易企业邮箱', icloud: 'iCloud', gmail: 'Gmail', other: '其他邮箱' }
export const providerName = (/** @type {string} */ p) => PROVIDERS[p] ?? '其他邮箱'

/** 换了 bot（不是多加邮箱）。 @param {Pending} p */
export const swapsBot = (p) => { const was = p.was; return !!was && (was.bot.id !== p.bot?.id || (p.accounts ?? []).every((a) => was.accounts.includes(a.id))) }
/** 确认卡上的两个按钮。网页要说「去点哪个」，和面板用同一份，名字才对得上。 @param {Pending} p @returns {{ no: string, yes: string }} */
export function buttonsOf(p) {
  if (p.kind === 'add') return { no: '不加', yes: '添加' }
  if (p.kind === 'change') return { no: '不改', yes: '换成新的' }
  if (p.kind === 'remove') return { no: '取消', yes: '确认删除' }
  if (p.kind === 'wipe') return { no: '取消', yes: '确认清除' }
  return !p.was ? { no: '不开', yes: '开启' } : swapsBot(p) ? { no: '不换', yes: '换' } : { no: '不加', yes: '加上' }
}
/** 这件事是要做什么，一句短的。 @param {Pending} p */
export function thingOf(p) {
  const addr = plainly(p.addr), was = p.was, bot = `「${p.bot?.name ?? ''}」`
  if (p.kind === 'add') return `添加 ${addr}`
  if (p.kind === 'change') return `改 ${addr} 的设置`
  if (p.kind === 'remove') return `删除 ${addr}`
  if (p.kind === 'wipe') return '清除邮件数据'
  if (!was) return '开启副驾驶'
  return swapsBot(p) ? `换成${bot}看信` : `把 ${(p.accounts ?? []).filter((a) => !was.accounts.includes(a.id)).map((a) => plainly(a.addr)).join('、')} 的信也交给${bot}`
}
/** 网页上固定写着的那一句。只给这个网页自己提的事。 @param {Pending[]} all */
export function nextStep(all) {
  if (all.length === 0) return ''
  const names = [...new Set(all.map((p) => `「${buttonsOf(p).yes}」`))].join('、')
  return all.length === 1 ? `还差一步：${all.map(thingOf).join('')}。回到 Orca，在右边「邮件」面板顶上点${names}` : `还差 ${all.length} 步：${all.map(thingOf).join('；')}。回到 Orca，在右边「邮件」面板顶上依次点${names}`
}

/** 副驾驶能不能直接打开：在网页里确认过，bot 和邮箱也都还在。不能就要先去网页。 @param {State} s */
export const eventReady = (s) => s.settings.confirmed && s.settings.bot !== null && s.settings.eventAccounts.some((id) => s.accounts.some((a) => a.id === id))
/** 开启副驾驶时说清楚从哪封算起、多久交。 @param {State} s */
export const onlyNew = (s) => `只交从现在起的新信，攒 ${s.settings.batch.waitMinutes} 分钟一起交。`
/** 这个 bot 现在能不能用；null 是没问题。 @param {State} s */
export function botTrouble(s) {
  const p = s.handoff.problem, name = s.settings.bot?.name ?? 'bot', n = s.handoff.waiting
  if (p === 'bot-gone') return { bad: true, title: '原来的 bot 不在了', sub: '已改回静默，请重新选一个', act: 'web-filter', label: '选 bot' }
  if (s.eventCheck === 'checking') return { bad: false, title: '副驾驶暂时停着', sub: '在等核对，核对上会自己恢复', act: '', label: '' }
  if (s.eventCheck) return { bad: false, title: '副驾驶停着，没核对上', sub: '重开 Orca 再试，或者重新开启', act: 'web-filter', label: '去开启' }
  if (s.settings.mode !== 'event') return null
  if (p === 'bot-paused') return { bad: false, title: `「${name}」暂停了`, sub: `攒着 ${n} 封，等它恢复再交`, act: 'web-filter', label: '换 bot' }
  if (p === 'cli') return { bad: false, title: '没交给 bot', sub: `攒着 ${n} 封，会自动再试`, act: '', label: '' }
  if (p === 'unread') return { bad: false, title: `「${name}」还没看信`, sub: '交过去 15 分钟了', act: 'web-filter', label: '换 bot' }
  return null
}
/** AI 技能哪一处没做成，为什么。 @param {string} code */
export const skillWhy = (code) => ({
  MAIL_SKILL_TAKEN: '这里已经有一个同名的，不是这个插件放的，没有动它', MAIL_SKILL_NOT_EMPTY: '里面有别人放的文件，那些没有动', MAIL_SKILL_MISSING: '插件自带的技能文件不见了，请重装插件',
  EACCES: '没有权限写这个文件夹', EPERM: '没有权限写这个文件夹', EROFS: '这个位置只能读', ENOSPC: '硬盘满了'
}[code] ?? '没做成') + (code.startsWith('MAIL_') ? '' : `（${code}）`)
/** 本机文件坏过。 @param {State} s */
export function brokenText(s) {
  const b = (s.broken ?? []).find((x) => x.what === 'config') ?? s.broken?.[0]
  if (!b) return null
  return { title: b.what === 'config' ? '设置文件坏了，请重新添加邮箱' : '本机的邮件库坏了，信会重新取', sub: b.what === 'config' ? '' : '没发出的草稿可能丢了', tip: `旧文件还在你的用户文件夹里：.mail-orca/${b.file}` }
}
/** 一个邮箱现在怎样。 @param {Account} a @returns {{ tone: 'ok' | 'warn' | 'danger' | 'accent', text: string }} */
export function phaseOf(a) {
  if (a.phase === 'failed') return { tone: 'danger', text: failShort(a.fail) }
  if (a.phase === 'reconnecting') return { tone: 'warn', text: '正在重连' }
  if (a.phase === 'checking') return { tone: 'accent', text: '正在收信' }
  return { tone: 'ok', text: '正常' }
}
