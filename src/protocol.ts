// 面板、本机网页和后台之间的约定，只在这里声明一次。对应方案 12.1；和方案不同的地方标了「补」。
//
// 30916f9 之后改了什么：
// - 网页提的事默认都要在面板上确认：新加邮箱（add）、改现有邮箱的地址、登录名、服务器等（change，原来叫 server），重新开副驾驶、换 bot、加邮箱。名单在 src/worker/web/rules.ts。
// - `Pending` 的 `moves` 换成 `changes`；`bot`、`accounts` 带编号；多了 `login`、`imap`、`smtp`、`was`。
// - 新的错误码：HIDDEN（有看不见的字符）、ACCOUNT_CHANGED（这期间账号又改过）、ASK_MANY、ASK_FULL（待确认太多）。
// 528ea13 之后改了什么：
// - 要人在面板上点一次才做：现有邮箱换服务器、删邮箱、清除本机数据、第一次开启副驾驶。见 `State.pending`、`pending.answer`。
// - `conversation` 多了 `count`；`Blocked` 多了 `always`；`State` 多了 `blockedCodes`；`web.open` 可以带 `why`。
// 49a2b39 之后改了什么：
// - 本机网页做好了：`web.open` 真的会打开，打不开浏览器时回 `url` 给人复制（里面有一次性的钥匙，两分钟内有效）。
// - `mail.html`（看原样）、`blocked.peek`（看被过滤的信）是新的。网页只能调 src/worker/web/server.ts 里 ALLOWED 那几个，没有发信、删信、看别的信。
// - `mail.trash` 可以按整组删（`conversation`），回答里有移走了哪些（`ids`）和为什么没移完（`rest`）。
// - `panel.load`、`panel.place`、`draft.seen` 是新的：记住面板看到哪、草稿看过的是哪一版。`ui.error`：界面自己的错记进后台日志。
// - `draft.text` 是新的：太长的正文先分段传，`draft.save` 用 `textFrom` 指过来。`drafts` 多了 `left`。
// - `Settings.confirmed` 是新的：人确认过副驾驶。
// - `State.trashed`、`Transfer.part` 是新的；`blocked` 的 `why` 可以给好几个。
// 更早的（15f7ff5 之后）：`send` 必须带人看到的那一版的 `rev`；`State.broken`；`filter.stranger`；`no-password / HOST_CHANGED`；`auth / HALTED`。

import type { Key } from './ui/lang.js'

export type Id = string // 账号 a_…、邮件 m_…、对话 c_…、草稿 d_…、下载 t_…
export type Person = { name: string; addr: string }

export type FailKind =
  | 'dns' // 找不到这个服务器
  | 'refused' // 服务器在，端口没开
  | 'timeout' // 等太久，连不上
  | 'silent' // 连上了但不说话
  | 'network' // 连上后断开、没有网络
  | 'proxy' // 代理本身有问题
  | 'auth' // 收信密码不对
  | 'auth-send' // 发信密码不对
  | 'cert-expired' | 'cert-name' | 'cert-untrusted'
  | 'no-tls' // 这个端口不能加密
  | 'no-password' // 本机没有可用的密码
  | 'too-big' // 信太大
  | 'rejected' // 发信服务器不收
  | 'server' // 服务器自己出错
  | 'local' // 本机出错，比如硬盘写不了
  // 补：不是连接问题的几种
  | 'not-found' // 信、草稿或附件已经不在了
  | 'bad-input' // 填的不对，code 说是哪一处
  | 'unsupported' // 这种邮箱不支持
  | 'no-bot' // 副驾驶没选 bot
  | 'not-yet' // 这个版本还没做
  | 'unknown'

export type Fail = {
  kind: FailKind
  side: 'imap' | 'smtp' | null
  /** 原始错误码，收在「详情」里。 */
  code?: string
  /** 登录被拒时服务器回的那一句，密码已经抹掉，最多 200 字。是外面来的字，只给人看，不给 AI。 */
  said?: string
  /** 证书名字对不上时：证书上写的是哪些名字，猜该填哪个（猜不出是空的）。 */
  cert?: { names: string[]; try: string }
}
/** 补：每个请求要么给结果，要么给 { fail }。 */
export type Answer<T> = T | { fail: Fail }
export const failed = (x: unknown): x is { fail: Fail } => typeof x === 'object' && x !== null && 'fail' in x && (x as { fail: unknown }).fail !== null && !('id' in x)

export type Provider = 'aliyun' | 'dingtalk' | 'exmail' | 'qq' | 'netease' | 'netease-qiye' | 'icloud' | 'gmail' | 'other'
export type Door = { host: string; port: number; tls: 'direct' | 'starttls' }

/** 保存下来的账号设置，永远不含密码。 */
export type SavedAccount = {
  id: Id
  /** 在界面上区分邮箱用的名字，比如「工作邮箱」。 */
  name: string
  addr: string
  /** 补：写在发件人里的名字；空的就只写地址。 */
  sender: string
  /** 补：登录名和地址不一样时才填。 */
  login: string
  provider: Provider
  imap: Door
  smtp: Door
  /** 补：人选的「已发送」文件夹；空的就自动找。 */
  sentFolder: string
}
/** 填好的账号。id 空着是新加；password 空着是沿用已存的。 */
export type AccountInput = Omit<SavedAccount, 'id' | 'sender' | 'login' | 'sentFolder'> & Partial<Pick<SavedAccount, 'id' | 'sender' | 'login' | 'sentFolder'>> & { password: string }

export type Account = SavedAccount & {
  phase: 'idle' | 'checking' | 'watching' | 'reconnecting' | 'failed'
  fail: Fail | null
  lastAt: number | null
  nextAt: number | null
  /** 支不支持即时通知；null 是还没登录过。 */
  push: boolean | null
  passwordInMemoryOnly: boolean
  unread: number
  /** 补：登录后没找到「已发送」，要人选一个。 */
  sentMissing: boolean
  /** 补：服务器说还在、却几次都没给的信有几封。以后收信时会再试，补到了就减掉。 */
  missing: number
}

export type Every = 0 | 5 | 15 | 30 | 60
export type Settings = {
  /** 0.2.0：界面和写给 bot 的话用哪种。auto 是跟随 Orca。 */
  language: 'auto' | 'zh' | 'en'
  mode: 'silent' | 'event'
  /** 分钟；0 是仅手动。 */
  every: Every
  bot: { id: string; name: string } | null
  eventAccounts: Id[]
  /** 补：人在面板上确认过「把新信交给 bot 看」。确认一次就行，清除本机数据以后要重新确认。 */
  confirmed: boolean
  filter: { junk: boolean; bounce: boolean; list: boolean; ads: boolean; system: boolean; notToMe: boolean; /** 补：陌生人（主人没给 TA 发过信）的信不交。默认 false：交，并标明是第一次来信。待定第 7 条只改这一处。 */ stranger: boolean; allow: string[]; block: string[] }
  batch: { max: number; waitMinutes: number; perSenderHour: number }
}

/** 补：本机文件坏了、已经换成新的。旧的还在 ~/.mail-orca 里，file 是它的名字。store 是信和草稿，config 是账号设置。 */
export type Broken = { what: 'store' | 'config'; file: string; at: number }

/**
 * 补：等人在面板上确认的一件事。add 是新加邮箱，change 是改现有邮箱（哪些要确认见 src/worker/web/rules.ts），remove 是删邮箱，
 * wipe 是清除本机数据，event 是开启副驾驶、换 bot、加邮箱进去。过了 until 就作废；同一个邮箱的同一种事再提一次，换成新的（id 也变）。
 */
export type Pending = {
  id: Id; kind: 'add' | 'change' | 'remove' | 'wipe' | 'event'; until: number
  /** add 时还没有编号，是 null。 */
  account: Id | null
  /** 邮箱的名字和地址；wipe 和 event 是空的。 */
  name: string; addr: string
  /** add 才有。login 空着就是和地址一样。 */
  login?: string; imap?: Door; smtp?: Door
  /** change 才有：变了的每一样，写成给人看的字。 */
  changes?: { what: string; from: string; to: string }[]
  /** event 才有：确认以后交给谁、哪些邮箱。was 是现在的；现在是静默就是 null。 */
  bot?: { id: string; name: string }; accounts?: { id: Id; addr: string }[]; was?: { bot: { id: string; name: string }; accounts: Id[] } | null
}

/** AI 技能：放没放、放在哪。places 里 at 是写给人看的路径，in 是现在放着，code 是上一次没做成的原因。hint 是面板上要不要提一句。 */
export type SkillView = { install: boolean; places: { at: string; in: boolean; code: string | null }[]; hint: boolean }

/** 一张确认卡后来怎么样了。dropped 是被别的改动撤掉的，why 是哪一句的名字（lang-zh.js 里 drop. 开头的）；replaced 是同一件事又提了一次，换成了新卡。 */
export type Ended = { id: Id; how: 'done' | 'refused' | 'expired' | 'dropped' | 'replaced'; why: string }

export type State = {
  /** 有变化就加大；面板丢掉晚到的旧回答。后台重启后也只会更大。 */
  rev: number
  /** 正在运行的后台是哪一版，启动时从 orca-plugin.json 读的；没读到是空的，界面写 v?。 */
  version: string
  /** 0.2.0：现在用的是哪种话，已经按 settings.language 和 Orca 的界面语言定好了。 */
  lang: 'zh' | 'en'
  accounts: Account[]
  settings: Settings
  handoff: { waiting: number; lastAt: number | null; /** unread：交过去 15 分钟了，bot 还没看。 */ problem: 'bot-gone' | 'bot-paused' | 'cli' | 'unread' | null }
  drafts: number
  aiDrafts: number
  outbox: number
  blocked: number
  /** 补：「已删除」列表里有几封。 */
  trashed: number
  /** 补：因为像验证码没交给 bot 的有几封，算在 blocked 里。 */
  blockedCodes: number
  /** 补：等人在面板上点一次才做的事，先提的在前。只有面板的 pending.answer 能答，本机网页和技能都不能。 */
  pending: Pending[]
  /** 补：只有设置网页有这两样，而且它的 pending 里只有这个网页自己提的。elsewhere 是别处提的、还在等的有几件；ended 是自己提过的卡的结果，新的在后。 */
  elsewhere?: number
  ended?: Ended[]
  /** 补：启动时没读到「人点过开启」的记录，副驾驶先停着（settings.mode 这时是 silent）。checking 是隔一会儿再核对；gave-up 是试完了也没读到。 */
  eventCheck: 'checking' | 'gave-up' | null
  /** 人点了静默，新信已经不交了，设置还在排队写。界面上写「正在切到静默」。 */
  hushing: boolean
  /** 0.1.4：给 AI 用的技能，人点了才放。 */
  skill: SkillView
  /** 补：最近 7 天里坏过的本机文件。草稿可能在旧文件里，要告诉人。 */
  broken: Broken[]
}

export type Conversation = {
  id: Id
  account: Id
  who: Person
  kind: 'person' | 'list'
  count: number
  unread: number
  at: number
  subject: string
  snippet: string
  hasFile: boolean
  aiDraft: Id | null
}

export type MailFile = { part: string; name: string; size: number }
export type Mail = {
  id: Id
  account: Id
  conversation: Id
  out: boolean
  from: Person
  /** 和发件人不同才有，界面要提示。 */
  replyTo: Person | null
  to: Person[]
  cc: Person[]
  subject: string
  at: number
  unread: boolean
  text: string
  /** 后面还有；用 mail.full 取。 */
  more: boolean
  quoted: string | null
  /** 去掉过隐藏文字。只认得出常见的几种藏法，没有这个标记不等于没有。 */
  hidden: boolean
  verified: 'yes' | 'no' | 'unknown'
  hasHtml: boolean
  files: MailFile[]
  /** 补：正文没取到的原因；这时 text 里是摘要。 */
  fail: Fail | null
}

/** 补：用这个插件删掉、现在在「已删除」里的信。id 就是删之前那封的编号；移回去以后编号会变。 */
export type Trashed = { id: Id; account: Id; /** 原来在哪。 */ box: 'inbox' | 'sent'; from: Person; to: Person[]; subject: string; snippet: string; at: number; trashedAt: number }

export type DraftFile = { id: string; name: string; size: number }
export type Draft = {
  id: Id
  account: Id
  by: 'me' | { bot: string }
  replyTo: Id | null
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  text: string
  files: DraftFile[]
  at: number
  send: null | { phase: 'sending' | 'failed' | 'unsure' | 'partly'; fail: Fail | null; rejected: string[] }
  /** 补：内容的标记。内容、收件人、附件变一点它就变；发送时要带上，保证发出去的就是人看过的那一版。 */
  rev: string
  /** 补：主人从来没给 TA 发过信的收件人（对方来过信也算在内）。AI 写的草稿要特别标出来。 */
  strangers: string[]
}
/** 有 id 是改，没有是新建。files 里只写要留下的附件编号。 */
export type DraftInput = { id?: Id; account: Id; replyTo?: Id | null; to: string[]; cc: string[]; bcc: string[]; subject: string; text: string; /** 补：正文太长时先用 draft.text 分段传，这里写那次的编号，text 空着。 */ textFrom?: string; files?: string[] }

/** 补：发出去的记录，界面靠它说「已发出」。 */
export type Sent = { draft: Id; account: Id; at: number; to: string[]; subject: string; rejected: string[]; copy: 'pending' | 'server' | 'saved' | 'no-folder' | 'failed' }

export type Transfer = { id: Id; mail: Id; /** 补：是信里的哪个附件；同名的靠它分。 */ part: string; name: string; size: number; got: number; status: 'running' | 'done' | 'failed' | 'cancelled'; path: string | null; fail: Fail | null; /** 补：下完了，但比服务器说的少大约这么多字节，文件可能打不开；0 是对得上。 */ short: number; at: number }

export type BlockedWhy = 'junk' | 'bounce' | 'auto-reply' | 'code' | 'list' | 'ads' | 'system' | 'not-to-me' | 'rule'
  // 补：你自己发的；陌生人；切回静默时还没交的
  | 'self' | 'stranger' | 'switched'
export type Blocked = { mail: Id; from: Person; subject: string; at: number; account: Id; why: BlockedWhy; /** 哪一句的名字，有参数的后面跟竖线（lang.js 的 reason）；0.1.4 以前存下的是写好的中文。 */ detail: string; /** 补：放行时能不能选「以后不拦」。 */ always: boolean }

/** 补：面板看到哪了。面板重新加载、重开 Orca 以后接着看。 */
export type Place = {
  view: 'list' | 'talk' | 'write' | 'trash'; box: 'inbox' | 'drafts' | 'sent'; account: Id | ''; conversation: Id | null; draft: Id | null
  /** 点开还没写过字的草稿：没写就走的话要丢掉。 */
  fresh: boolean
  /** 写信页是从哪打开的。 */
  from: 'list' | 'talk'
  q: string; unread: boolean; hasFile: boolean; aiDraft: boolean; days: number; sender: string; /** 列表滚到哪。 */ top: number
}

export type Guess =
  | { ok: true; provider: Provider; /** label、help、note、why 都是哪一句的名字，由界面去取。 */ label: Key; imap: Door; smtp: Door; /** 「密码填什么、去哪拿」。 */ help: Key; /** 这一家可能遇到的事。 */ note: Key | null }
  | { ok: false; /** 认出来了，但这个版本不支持。 */ label: Key; why: Key }

/** 每个请求：传入什么、返回什么。 */
export type Calls = {
  'state': [void, State]
  'account.guess': [{ addr: string }, Guess]
  'account.test': [AccountInput, { imap: 'ok' | Fail; smtp: 'ok' | Fail; push: boolean }]
  /** 新加邮箱，或者改了地址、登录名、服务器这些：先试通，再放进 State.pending 等人在面板上点。只改密码、显示名的直接生效。 */
  'account.save': [AccountInput, State]
  /** 只放进 State.pending，人在面板上点了才删。wipe 也一样。 */
  'account.remove': [{ id: Id }, State]
  /** 补：选「已发送」文件夹时用。 */
  'account.folders': [{ id: Id }, { folders: { path: string; use: string | null }[] }]
  /** 开启副驾驶、换 bot、往名单里加邮箱：只放进 State.pending。面板上点「副驾驶」重新打开的除外，那一下就是人点的。confirmed 填了不算数；bot 的名字由后台查。 */
  'settings.save': [Partial<Settings>, State]
  /** 补：只有面板有。yes 是照做，no 是不做。id 对不上（过期了、又变过了）回 bad-input / ASK_GONE，什么都不做。 */
  'pending.answer': [{ id: Id; yes: boolean }, State]
  'bots': [void, { bots: { id: string; name: string; paused: boolean }[]; elsewhere: number }]
  'check': [{ account?: Id }, { started: boolean }]
  'conversations': [{ account?: Id; box: 'inbox' | 'sent'; q?: string; unread?: boolean; hasFile?: boolean; aiDraft?: boolean; from?: string; since?: number; after?: string }, { items: Conversation[]; next: string | null }]
  /** 按时间从早到晚；next 是更早的一页。 */
  'conversation': [{ id: Id; before?: string }, { items: Mail[]; next: string | null; /** 补：这组一共几封。整组删的时候填它。 */ count: number }]
  'mail.full': [{ id: Id }, Mail]
  /** 补：信里原来的网页代码。只有「看原样」那一页能要，面板没有。images 是嵌在信里的图片，按 cid 对应；cut 是太长、只取了前一截。界面自己收拾干净再放进隔离的框。 */
  'mail.html': [{ id: Id }, { html: string; images: Record<string, string>; cut: boolean }]
  'mail.seen': [{ ids: Id[]; seen: boolean }, { done: number }]
  /**
   * 补：人删信。只移到服务器的「已删除」，没有彻底删除；只有面板有，本机网页和 AI 入口都没有。
   * ids 是挑几封，一次最多 500；conversation 是整组，不限多少，count 填人看到的封数，对不上回 bad-input / GROUP_CHANGED，一封都不删。
   * ids 回答真的移走了哪些，撤销时用。rest 不是 null 说明只移了一部分。
   * 找不到「已删除」回 unsupported / NO_TRASH，服务器移不了单独几封回 unsupported / NO_MOVE，这时一封都没动。
   */
  'mail.trash': [{ ids: Id[] } | { conversation: Id; count?: number }, { done: number; ids: Id[]; rest: Fail | null }]
  /** 补：移回原来的文件夹。填 `trash` 里给的编号。信会在下一次收信后（马上会收一次）重新出现。 */
  'mail.restore': [{ ids: Id[] }, { done: number }]
  /** 补：用这个插件删的信，新删的在前，记 90 天。在别处删的不在这里。 */
  'trash': [{ account?: Id; after?: string }, { items: Trashed[]; next: string | null }]
  'search.server': [{ account: Id; q: string }, { items: Conversation[] }]
  'file.save': [{ mail: Id; part: string }, { id: Id }]
  'file.open': [{ id: Id }, { opened: boolean }]
  /** 补 */
  'file.cancel': [{ id: Id }, { ok: boolean }]
  'transfers': [void, { items: Transfer[] }]
  /** left 是太长、这次没给的有几份。 */
  'drafts': [void, { items: Draft[]; left: number; sent: Sent[]; /** 选文件的窗口正为哪份草稿开着；开着时这份发不出去（bad-input / PICKING）。 */ picking: Id | null }]
  /** 补：按「新写、回复、回复全部、转发」先填好一份。 */
  'draft.start': [{ account?: Id; kind: 'new' | 'reply' | 'reply-all' | 'forward'; mail?: Id }, Draft]
  'draft.save': [DraftInput, Draft]
  /** 补：太长的正文分段传：seq 从 0 数，每段连同外面那层不超过 64 KB。合计最多 512 KB。 */
  'draft.text': [{ upload: string; seq: number; text: string }, { got: number }]
  /** 补：人看过了 rev 这一版。以后 AI 再改，界面好拿来比。ok 是 false 说明刚变过，没记。 */
  'draft.seen': [{ id: Id; rev: string }, { ok: boolean }]
  'draft.drop': [{ id: Id }, { ok: boolean }]
  /** 弹系统选择窗口。人可能很久才选，所以马上返回，选完推送 changed。加了附件 rev 会变：先刷新、让人看到附件，再让人发。stop 是不选了，把窗口关掉。 */
  'draft.pick': [{ id: Id; stop?: true }, { opened: boolean }]
  /** 补：拖进来的文件一块一块传，data 是 base64。 */
  'draft.file': [{ id: Id; upload: string; name: string; seq: number; data: string; last: boolean }, { got: number }]
  /**
   * 只有面板和本机网页有，AI 入口没有。rev 是人看到的那一版的标记，和现在的对不上就不发，回 bad-input / CHANGED，请人重看。
   * again：上次「不确定」，人看过以后决定再发一次。
   */
  'send': [{ draft: Id; rev: string; again?: boolean }, { phase: 'sending' | 'sent' | 'failed' | 'unsure' | 'partly' }]
  'blocked': [{ why?: BlockedWhy | BlockedWhy[]; after?: string }, { items: Blocked[]; counts: Partial<Record<BlockedWhy, number>>; next: string | null }]
  'blocked.pass': [{ mail: Id; always: boolean }, { ok: boolean }]
  /** 补：看一封被过滤的信。不在「被过滤的」里的回 not-found。 */
  'blocked.peek': [{ mail: Id }, Mail]
  /** mailbox 是看一封信的原样，要填 mail。没打开时 url 给人复制，打开了是 null。 */
  'web.open': [{ page: 'accounts' | 'filter' | 'blocked' | 'mailbox'; mail?: Id; /** 补：blocked 页只看验证码。 */ why?: 'code' }, { opened: boolean; url: string | null }]
  /** 补：面板打开时来取。seen 是看过的草稿：was 是看过的样子，null 是后来没变过。 */
  'panel.load': [void, { place: Place | null; seen: { id: Id; was: Draft | null }[] }]
  'panel.place': [Place, { ok: true }]
  /** 补：界面自己出的错，记进后台日志。 */
  /** 界面自己那份文件是哪一版。和后台不一样时后台记一条日志。 */
  'ui.version': [{ where: 'panel' | 'settings'; version: string }, { ok: true }]
  /** 0.2.0：面板打开时，或者 Orca 换了界面语言时，把它告诉后台。browser 是 Orca 没给，用的浏览器的。只有面板有。 */
  'ui.locale': [{ locale: string; from: 'orca' | 'browser' }, { ok: true }]
  'ui.error': [{ where: 'panel' | 'settings' | 'mail'; what: string; code?: string }, { ok: true }]
  /** 0.1.4：把 AI 技能放进技能文件夹，或者收走。马上生效；哪一处没做成看 State.skill.places。 */
  'skill.set': [{ install: boolean }, State]
  /** 0.1.4：面板上那句提示不再出现。只有面板有。 */
  'skill.hint-off': [void, State]
  'wipe': [{ confirm: true }, State]
}
export type CallName = keyof Calls
