// 设置网页长什么样：邮箱账号、收信与过滤、被过滤的邮件。只拼网页，不碰页面、不发请求。
import { ago, boxName, html, ICONS, longTime, nameOf, plainly } from './common.js'
import { mismatch, ver } from './version.js'
import { botTrouble, brokenText, buttonsOf, EVERY, failText, failTitle, nextStep, NO_PUSH, onlyNew, phaseOf, providerName, skillWhy, whyName, whyTone } from './words.js'
/** @import { Account, Blocked, BlockedWhy, Door, Fail, Pending, Provider, State } from '../protocol.ts' */
/** 正在填的邮箱。里面没有密码：密码只在输入框里，点「测试」「保存」的那一刻才读。
 * @typedef {{ id: string; gen: number; addr: string; name: string; sender: string; login: string; sentFolder: string; provider: Provider; imap: Door; smtp: Door
 *   guess: { label: string; help: string; note: string | null; why: string } | null; guessing: boolean; adv: boolean; show: boolean; busy: '' | 'test' | 'save'
 *   result: { imap: 'ok' | Fail; smtp: 'ok' | Fail; push: boolean } | null; error: Fail | null; folders: string[] | null; folderFail: string; was: string }} Form */
/** @typedef {{ state: State | null; lost: boolean; page: 'accounts' | 'filter' | 'blocked'; form: Form | null; asking: string; tests: Record<string, { imap: 'ok' | Fail; smtp: 'ok' | Fail; push: boolean } | 'busy' | Fail>; busy: Record<string, boolean>
 *   bots: { bots: { id: string; name: string; paused: boolean }[]; elsewhere: number } | null; botsFail: string; first: { bot: string; accounts: string[] } | null; want: Want | null; slow: boolean; told: Told[]; rules: boolean
 *   why: BlockedWhy[]; blocked: { items: Blocked[]; counts: Partial<Record<BlockedWhy, number>>; next: string | null; loading: boolean; fail: Fail | null }; peek: string; peeks: Record<string, string> }} Web */
/** 副驾驶开着时，刚勾、刚选、还没提交的。只记改了哪几样，提交时再照最新的设置拼成整份。
 * @typedef {{ bot: { id: string; name: string } | null; on: Record<string, boolean> }} Want */
/** 等着点的事有结果了：成了还是没成。留在网页上，人看过自己关。
 * @typedef {{ id: string; ok: boolean; title: string; text: string }} Told */
/** 副驾驶开着时要改成什么样：有等着确认的，接着它改，不然后一次会把前一次的盖掉。 @param {State} s @param {Want | null} want */
export function wanted(s, want) {
  const p = s.settings.mode === 'event' ? s.pending.find((x) => x.kind === 'event') : undefined, had = (p?.accounts?.map((a) => a.id) ?? s.settings.eventAccounts).filter((id) => s.accounts.some((a) => a.id === id))
  return { bot: want?.bot ?? p?.bot ?? s.settings.bot, accounts: want ? s.accounts.map((a) => a.id).filter((id) => want.on[id] ?? had.includes(id)) : had }
}
/** 同时盯着的邮箱最多几个，和后台一样。 */
export const MAX_EVENT = 6
/** @returns {Web} */
export const blankWeb = () => ({ state: null, lost: false, page: 'accounts', form: null, asking: '', tests: {}, busy: {}, bots: null, botsFail: '', first: null, want: null, slow: false, told: [], rules: false, why: [], blocked: { items: [], counts: {}, next: null, loading: true, fail: null }, peek: '', peeks: {} })
const spin = html`<span class="spinner"></span>`

/** @param {Web} w @param {number} now */
export function web(w, now = Date.now()) {
  const s = w.state; if (!s) return html`<main class="gone" data-key="wait"><div class="brand-name">邮件设置${ver('')}</div>${w.lost ? '邮件后台没有回应，正在重试' : spin}</main>`
  const nav = (/** @type {string} */ id, /** @type {string} */ name, /** @type {unknown} */ icon, /** @type {unknown} */ pill, cls = '') => html`<button class="nav-item ${w.page === id ? 'active' : ''}" type="button" data-act="page" data-v="${id}" ${w.page === id ? html`aria-current="page"` : ''}><span class="nav-item-left">${icon}<span>${name}</span></span><span class="nav-pill ${cls}">${pill}</span></button>`
  const bad = s.accounts.filter((a) => a.phase === 'failed').length, event = s.settings.mode === 'event', broken = brokenText(s)
  return html`<div class="app-shell" data-key="shell"><aside class="rail"><div class="brand"><div class="brand-icon">${ICONS.mail}</div><div><div class="brand-name">邮件设置${ver(s.version)}</div><div class="brand-sub"><span class="dot ${w.lost || bad > 0 ? 'dot-danger' : 'dot-ok'}"></span><span>${w.lost ? '后台没有回应' : bad > 0 ? `${bad} 个邮箱收不了信` : `${s.accounts.length} 个邮箱`}</span></div></div></div>
      <nav class="nav-list" aria-label="设置">${nav('accounts', '邮箱账号', ICONS.mail, s.accounts.length)}${nav('filter', '收信与过滤', ICONS.sliders, event ? '副驾驶' : '静默', event ? 'accent' : '')}${nav('blocked', '被过滤的邮件', ICONS.shield, s.blocked)}</nav></aside>
    <main class="workspace" data-key="page-${w.page}">${notice(w, s)}${broken ? html`<div class="top-warn-banner" role="status"><div class="top-warn-left"><span class="dot dot-warn"></span><span><span class="top-warn-title">${broken.title}</span>${broken.sub ? ` · ${broken.sub}` : ''}。${broken.tip}</span></div></div>` : ''}
      ${w.page === 'accounts' ? accounts(w, s, now) : w.page === 'filter' ? filter(w, s, now) : html`${head('被过滤的邮件', '没有交给 bot 的信，都还在收件箱里。')}${blocked(w, s, now)}`}</main></div>`
}
/** 每一页顶上都有，滚下去也看得见：还要人做什么，做过的成了没有。 @param {Web} w @param {State} s */
function notice(w, s) {
  const next = nextStep(s.pending)
  const old = mismatch(s.version, '这个网页')
  return html`${old ? html`<div class="ver-off" role="status" data-key="ver">${old.text}${old.stale ? '，请从 Orca 的邮件面板重新打开' : ''}</div>` : ''}${next ? html`<div class="top-warn-banner next-step" role="status" data-key="next"><div class="top-warn-left"><span class="dot dot-warn"></span><span class="top-warn-title">${next}</span></div></div>` : ''}${s.elsewhere ? html`<div class="test-result elsewhere" data-key="elsewhere">Orca 面板上${next ? '还' : ''}有${s.elsewhere === 1 ? '一' : ` ${s.elsewhere} `}件事在等确认，不是在这个网页上提的</div>` : ''}
    ${w.told.map((x) => html`<div class="test-result ${x.ok ? 'ok' : 'warn'} told" role="status" data-key="told-${x.id}"><div><div class="test-result-title">${x.title}</div>${x.text ? html`<div>${x.text}</div>` : ''}</div><button class="btn btn-xs btn-ghost" type="button" data-act="told" data-id="${x.id}">知道了</button></div>`)}`
}
/** 点过了，等人到面板上确认。 @param {Pending} p */
const onPanel = (p) => html`<span class="status-pill warn">等你在 Orca 里点「${buttonsOf(p).yes}」</span>`
/** @param {string} title @param {string} sub @param {unknown} [more] */
const head = (title, sub, more) => html`<div class="page-head"><div><h1 class="page-title">${title}</h1><p class="page-sub">${sub}</p></div>${more}</div>`

// ---------- 邮箱账号 ----------
/** 一边没通过的说法。密码错的，把「密码填什么」再说一遍。 @param {Fail} f @param {string} help */
const failBox = (f, help) => html`<div class="test-result danger" role="alert"><div><div class="test-result-title">${failTitle(f)}</div><div>${(f.kind === 'auth' || f.kind === 'auth-send') && help ? help : failText(f)}</div>${f.said ? html`<div class="test-said">服务器说：${f.said}</div>` : f.code ? html`<div class="test-code">${f.code}</div>` : ''}</div></div>`
/** @param {{ imap: 'ok' | Fail; smtp: 'ok' | Fail; push: boolean }} r @param {string} help */
export function testResult(r, help = '') {
  const { imap, smtp } = r
  if (imap === 'ok' && smtp === 'ok') return html`<div class="test-result ok" role="status"><div><div class="test-result-title">连接成功</div><div>收信和发信都通了${r.push ? '' : `。${NO_PUSH}`}</div></div></div>`
  return html`${imap === 'ok' ? '' : failBox(imap, help)}${smtp === 'ok' ? '' : failBox(smtp, imap === 'ok' ? help : '')}${imap === 'ok' || smtp === 'ok' ? html`<div class="field-hint">${imap === 'ok' ? '收信' : '发信'}是通的</div>` : ''}`
}
/** @param {Web} w @param {State} s @param {number} now */
function accounts(w, s, now) {
  const n = s.accounts.length
  return html`${head('邮箱账号', '填完地址，会自动带出常见邮箱的服务器和端口。', w.form ? '' : html`<button class="btn btn-primary" type="button" data-act="add">${ICONS.plus} 添加邮箱</button>`)}
    ${s.accounts.some((a) => a.passwordInMemoryOnly) ? html`<div class="top-warn-banner" role="status"><div class="top-warn-left"><span class="dot dot-warn"></span><span><span class="top-warn-title">这台电脑没有密码库</span> · 关掉 Orca 后要重填密码。</span></div></div>` : ''}
    ${w.form ? form(w.form) : ''}
    ${s.pending.filter((x) => x.kind === 'add').map((x) => html`<div class="card acct-card" data-key="p-${x.id}"><div class="acct-name-line"><span class="acct-name">${plainly(x.addr)}</span>${onPanel(x)}</div></div>`)}
    ${n > 0 ? html`<div class="section-head"><div class="section-title">已配置的邮箱 <span class="nav-pill">${n}</span></div></div><div class="acct-list">${s.accounts.map((a) => account(w, s, a, now))}</div>${skillRow(w, s)}
      <div class="wipe-row">${s.pending.some((x) => x.kind === 'wipe') ? s.pending.filter((x) => x.kind === 'wipe').map(onPanel) : w.asking === 'wipe' ? html`<div class="inline-delete-bar" role="alert"><span>清除这台电脑上的邮箱设置、密码、草稿和信？服务器上的信不受影响。</span><div class="acct-actions"><button class="btn btn-xs btn-secondary" type="button" data-act="ask" data-id="">取消</button><button class="btn btn-xs btn-danger" type="button" data-act="wipe" ${w.busy.wipe ? 'disabled' : ''}>确认清除</button></div></div>` : html`<button class="btn btn-sm btn-ghost" type="button" data-act="ask" data-id="wipe">清除本机所有数据</button>`}</div>`
      : html`${w.form || s.pending.some((x) => x.kind === 'add') ? '' : html`<div class="card quiet-card">还没有邮箱。</div>`}${skillRow(w, s)}`}`
}
/** AI 技能：点了才装，会动哪些文件夹都写出来。 @param {Web} w @param {State} s */
function skillRow(w, s) {
  const { install, places } = s.skill, put = places.some((p) => p.in), bad = places.some((p) => p.code), off = w.busy.skill ? 'disabled' : ''
  const b = (/** @type {string} */ v, /** @type {string} */ label, look = 'btn-secondary') => html`<button class="btn btn-sm ${look}" type="button" data-act="skill" data-v="${v}" ${off}>${label}</button>`
  return html`<div class="card skill-row" data-key="skill"><div class="skill-main"><div class="toggle-row-title">AI 技能 ${install ? html`<span class="status-pill ${put ? 'ok' : 'warn'}">${put ? '已安装' : '没装上'}</span>` : ''}</div>
      <div class="toggle-row-desc">让这台电脑上的 Claude、Codex 等 AI 能找信、读信、写草稿，不能发信和删信。${install ? '放在这里' : '安装会往这里放'}：</div>
      <ul class="skill-paths">${places.map((p) => html`<li><span class="mono">${p.at}</span>${p.code ? html`<span class="skill-bad">${skillWhy(p.code)}</span>` : ''}</li>`)}</ul></div>
    <div class="acct-actions">${install ? html`${bad ? b('on', '再试一次') : ''}${b('off', '移除')}` : b('on', '安装')}</div></div>`
}
/** 副驾驶这一页：没装 AI 技能，bot 做不了什么，旁边直接能装。 @param {Web} w @param {State} s */
function skillLack(w, s) {
  const bad = s.skill.places.filter((p) => p.code)
  return html`<div class="mode-bottom-bar" data-key="skill-lack"><span class="mode-hint warn">没装 AI 技能，bot 只能看新信，不能存草稿${bad.map((p) => html`<br>${p.at}：${skillWhy(p.code ?? '')}`)}</span><button class="btn btn-sm btn-secondary" type="button" data-act="skill" data-v="on" data-tip="会放到 ${s.skill.places.map((p) => p.at).join('、')}" ${w.busy.skill ? 'disabled' : ''}>安装</button></div>`
}
/** @param {Web} w @param {State} s @param {Account} a @param {number} now */
function account(w, s, a, now) {
  const p = phaseOf(a), t = w.tests[a.id], b = (/** @type {string} */ act, /** @type {unknown} */ label, look = 'btn-secondary', off = false) => html`<button class="btn btn-sm ${look}" type="button" data-act="${act}" data-id="${a.id}" ${off ? 'disabled' : ''}>${label}</button>`
  return html`<div class="card acct-card" data-key="a-${a.id}"><div class="acct-top"><div class="acct-info"><div class="acct-badge">${[...a.name][0] ?? '邮'}</div><div><div class="acct-name-line"><span class="acct-name">${a.name}</span><span class="acct-provider">${providerName(a.provider)}</span><span class="status-pill ${p.tone}"><span class="dot dot-${p.tone}"></span>${p.text}</span>${s.pending.filter((x) => x.account === a.id).map(onPanel)}</div>
      <div class="acct-addr">${plainly(a.addr)} · ${a.lastAt ? `上次收信 ${ago(a.lastAt, now)}` : '还没收过信'}</div>
      ${a.phase === 'failed' && a.fail ? html`<div class="acct-fallback-note bad">${failText(a.fail)}${a.fail.said ? html`<div class="test-said">服务器说：${a.fail.said}</div>` : ''}</div>` : ''}${a.push === false ? html`<div class="acct-fallback-note">${NO_PUSH}</div>` : ''}${a.missing > 0 ? html`<div class="acct-fallback-note">有 ${a.missing} 封服务器没给，以后收信时会再试。着急的话到邮箱网页里看</div>` : ''}${a.sentMissing ? html`<div class="acct-fallback-note">没找到「已发送」文件夹，发出的信不会留底。点「修改」，在高级设置里选一个</div>` : ''}</div></div>
      <div class="acct-actions">${b('test-saved', t === 'busy' ? html`${spin} 测试中` : '测试连接', 'btn-secondary', t === 'busy')}${b('edit', '修改')}${b('ask', '删除', 'btn-danger-outline')}</div></div>
    ${t && t !== 'busy' ? ('imap' in t ? testResult(t) : failBox(t, '')) : ''}
    ${w.asking === a.id ? html`<div class="inline-delete-bar" role="alert"><span>删除 ${plainly(a.addr)}？这台电脑上的信和草稿一起清掉，服务器上的信不受影响。</span><div class="acct-actions"><button class="btn btn-xs btn-secondary" type="button" data-act="ask" data-id="">取消</button><button class="btn btn-xs btn-danger" type="button" data-act="remove" data-id="${a.id}" ${w.busy[a.id] ? 'disabled' : ''}>确认删除</button></div></div>` : ''}</div>`
}
/** @param {Form} f */
function form(f) {
  const g = f.guess, no = g?.why ? g : null, code = !!g && /授权码|专用密码|安全密码/.test(g.help), k = `${f.id || 'new'}-${f.gen}`
  const badPass = f.result ? [f.result.imap, f.result.smtp].some((x) => x !== 'ok' && x.kind.startsWith('auth')) : f.error?.kind.startsWith('auth') || f.error?.kind === 'no-password'
  const field = (/** @type {string} */ id, /** @type {string} */ label, /** @type {string} */ value, /** @type {string} */ hint, more = '') => html`<div class="field"><label class="field-label" for="${id}"><span>${label}</span></label><input class="text-input ${more}" id="${id}" type="text" value="${value}" autocomplete="off" spellcheck="false">${hint ? html`<div class="field-hint">${hint}</div>` : ''}</div>`
  const door = (/** @type {'imap' | 'smtp'} */ id, /** @type {string} */ label) => html`<div class="adv-row"><div class="field"><label class="field-label" for="${id}-host">${label}</label><input class="text-input mono" id="${id}-host" type="text" value="${f[id].host}" autocomplete="off" spellcheck="false"></div><div class="field"><label class="field-label" for="${id}-port">端口</label><input class="text-input mono tabular" id="${id}-port" type="number" min="1" max="65535" value="${f[id].port}"></div>
    <div class="field"><label class="field-label" for="${id}-tls">加密方式</label><select class="select-input" id="${id}-tls"><option value="direct" ${f[id].tls === 'direct' ? 'selected' : ''}>SSL/TLS（推荐）</option><option value="starttls" ${f[id].tls === 'starttls' ? 'selected' : ''}>STARTTLS</option></select></div></div>`
  return html`<form class="card form-card" id="account" data-key="form-${f.id || 'new'}" autocomplete="off" novalidate><div class="form-head"><h2 class="form-title">${f.id ? '修改邮箱' : '添加邮箱'}</h2><button class="btn btn-xs btn-ghost" type="button" data-act="close-form">收起</button></div>
    <div class="field-grid"><div class="field field-full"><label class="field-label" for="addr"><span>邮箱地址</span><span class="field-aside">${f.guessing ? '正在识别…' : '填完自动识别'}</span></label><input class="text-input" id="addr" type="email" value="${f.addr}" placeholder="例如：yourname@company.com" autocomplete="off" spellcheck="false"></div>
      ${no ? html`<div class="field field-full"><div class="test-result warn flat" role="alert"><div><div class="test-result-title">暂时还不支持 ${no.label}</div><div>${no.why}</div></div></div></div>`
        : g?.label ? html`<div class="field field-full"><div class="detect-banner ${f.provider === 'other' ? 'unknown' : ''}"><span>${f.provider === 'other' ? '没认出是哪家邮箱，服务器是猜的。连不上就展开高级设置改' : `已识别：${g.label}`}</span><span class="mono detect-host">${f.imap.host} · ${f.imap.port}</span></div>${g.note ? html`<div class="acct-fallback-note">${g.note}</div>` : ''}</div>` : ''}
      ${no ? '' : html`<div class="field" data-key="pass"><label class="field-label" for="password"><span>${code ? '授权码或专用密码' : '邮箱密码'}</span></label><div class="input-wrap"><input class="text-input ${badPass ? 'has-error' : ''}" id="password" type="${f.show ? 'text' : 'password'}" placeholder="${f.id ? '不改就留空' : ''}" autocomplete="new-password" spellcheck="false"><button class="input-eye" type="button" data-act="eye" aria-pressed="${f.show}" aria-label="显示密码">${ICONS.eye}</button></div>${g?.help ? html`<div class="field-hint">${g.help}</div>` : ''}</div>
      <div class="field" data-key="name"><label class="field-label" for="name"><span>显示名称（选填）</span></label><input class="text-input" id="name" type="text" maxlength="30" value="${f.name}" placeholder="如：工作邮箱" autocomplete="off"><div class="field-hint">用来区分不同邮箱</div></div>
      <div class="field field-full" data-key="adv"><div><button class="adv-toggle" type="button" data-act="adv" aria-expanded="${f.adv}">${f.adv ? ICONS.chevronDown : ICONS.chevronRight}<span>高级设置</span><span class="field-aside">${f.adv ? '' : '一般不用改'}</span></button></div>
        <div class="adv-box" data-key="box-${k}" ${f.adv ? '' : 'hidden'}>${door('imap', '收信服务器（IMAP）')}${door('smtp', '发信服务器（SMTP）')}
          <div class="field-grid">${field('sender', '发件人名字', f.sender, '写在你发出的信上，空着就只写地址')}${field('login', '登录名', f.login, '和邮箱地址不一样才填')}</div>
          ${f.id ? html`<div class="field"><label class="field-label" for="sentFolder"><span>「已发送」文件夹</span></label><select class="select-input" id="sentFolder" ${f.folders ? '' : 'disabled'}><option value="">自动找</option>${[...new Set([...(f.sentFolder ? [f.sentFolder] : []), ...(f.folders ?? [])])].map((x) => html`<option value="${x}" ${x === f.sentFolder ? 'selected' : ''}>${x}</option>`)}</select><div class="field-hint">${f.folderFail || (f.folders ? '' : '正在取文件夹…')}</div></div>` : ''}</div></div>`}</div>
    ${f.result ? testResult(f.result, g?.help ?? '') : f.error ? failBox(f.error, g?.help ?? '') : ''}
    <div class="form-foot"><button class="btn btn-secondary" type="button" data-act="test" ${no || f.busy ? 'disabled' : ''}>${f.busy === 'test' ? html`${spin} 正在测试…` : '测试连接'}</button><div class="acct-actions"><button class="btn btn-ghost" type="button" data-act="close-form">取消</button><button class="btn btn-primary" type="submit" ${no || f.busy ? 'disabled' : ''}>${f.busy === 'save' ? html`${spin} 正在保存…` : '保存邮箱'}</button></div></div></form>`
}

// ---------- 收信与过滤 ----------
/** @type {[key: 'junk' | 'bounce' | 'list' | 'ads' | 'system' | 'notToMe' | 'stranger', title: string, desc: string][]} */
export const RULES = [
  ['ads', '带退订标记的群发邮件', '往来过的人除外'], ['list', '订阅列表与周报', '信里标明是订阅列表的'], ['system', '系统自动通知', '系统自动发的状态通知和回执'], ['bounce', '退信', '没送到、被退回来的'], ['junk', '垃圾邮件', '邮箱自己标成垃圾的'],
  ['notToMe', '没有直接写给你的', '收件人和抄送里都没有你'], ['stranger', '陌生人的信', '你没给 TA 发过信，或地址没通过核实。默认会交，并向 bot 标明']
]
/** @param {Web} w @param {State} s @param {number} now */
function filter(w, s, now) {
  const { mode, every, bot, filter: f, batch } = s.settings, first = w.first, event = mode === 'event', on = event || first !== null, bots = w.bots?.bots ?? [], none = w.bots !== null && bots.length === 0, trouble = botTrouble(s), ask = s.pending.find((x) => x.kind === 'event'), off = w.busy.settings ? 'disabled' : ''
  const want = wanted(s, w.want), chosen = first ? first.bot : want.bot?.id ?? '', name = bots.find((b) => b.id === chosen)?.name ?? (first ? '' : bot?.name ?? ''), joined = first ? first.accounts : want.accounts, full = joined.length >= MAX_EVENT, lack = !s.skill.places.every((p) => p.in)
  const card = (/** @type {string} */ id, /** @type {string} */ title, /** @type {string} */ tag, /** @type {unknown} */ icon, /** @type {string} */ desc, /** @type {boolean} */ cur, no = false) => html`<button class="mode-card ${cur ? 'active' : ''}" type="button" role="radio" aria-checked="${cur}" data-act="mode" data-v="${id}" ${no || off ? 'disabled' : ''}><div class="mode-card-top"><span class="mode-card-title-wrap"><span class="mode-card-icon">${icon}</span><span class="mode-card-name">${title}</span><span class="mode-scene-pill">${tag}</span></span><span class="radio-dot"></span></div><div class="mode-card-desc">${desc}</div></button>`
  const chips = (/** @type {'allow' | 'block'} */ key, /** @type {string} */ title, /** @type {string} */ hint) => html`<div class="field"><label class="field-label" for="${key}">${title}</label><div class="chip-box">${f[key].map((x) => html`<span class="tag-chip" data-key="${x}"><span>${x}</span><button type="button" data-act="unrule" data-v="${key}" data-id="${x}" aria-label="去掉 ${x}">${ICONS.x}</button></span>`)}<input class="chip-input" id="${key}" data-key="input" type="text" placeholder="${hint}" autocomplete="off" spellcheck="false"></div></div>`
  const num = (/** @type {'max' | 'waitMinutes' | 'perSenderHour'} */ key, /** @type {string} */ title, /** @type {string} */ desc, /** @type {string} */ unit, /** @type {number} */ max) => html`<div class="batch-item"><div><label class="batch-title" for="${key}">${title}</label><div class="batch-desc">${desc}</div></div><div class="batch-item-foot"><input class="num-input" id="${key}" type="number" min="1" max="${max}" value="${batch[key]}" data-key="n-${key}-${batch[key]}"><span class="batch-unit">${unit}</span></div></div>`
  return html`${head('收信与过滤', '决定新信怎么收、交给哪个 bot。发信始终要你自己点「发送」。')}
    ${trouble ? html`<div class="top-warn-banner" role="alert"><div class="top-warn-left"><span class="dot ${trouble.bad ? 'dot-danger' : 'dot-warn'}"></span><span><span class="top-warn-title">${trouble.title}</span> · ${trouble.sub}</span></div></div>` : ''}
    <div class="card mode-box" data-key="modes"><div class="mode-cards" role="radiogroup" aria-label="收信方式">${card('silent', '静默', '默认', ICONS.moon, '不自动打扰。点「收信」再取，或按间隔自动取。', !on)}${card('event', '副驾驶', '交给 bot', ICONS.bolt, '新信一到就收，滤掉群发广告，攒几封后交给 bot 整理或备好草稿。', on, !event && (none || s.accounts.length === 0))}</div>
      ${s.accounts.length === 0 ? html`<div class="mode-hint warn">先添加邮箱</div>` : s.hushing ? html`<div class="mode-hint warn" role="status">正在切到静默…新信已经不交给 bot 了，设置正在存</div>` : w.slow ? html`<div class="mode-hint warn">改得有点密，过一会儿自动提交，不用再点</div>` : ask && !first ? html`<div class="mode-hint warn">${event ? '改动还没生效' : '副驾驶还没开'}：等你在 Orca 里点「${buttonsOf(ask).yes}」</div>` : none ? html`<div class="mode-hint warn">这台电脑的 Orca 里还没有 bot，先建一个${w.bots && w.bots.elsewhere > 0 ? '。别的电脑上的 bot 用不了' : ''}</div>` : w.botsFail ? html`<div class="mode-hint warn">bot 列表没取到：${w.botsFail}</div>` : ''}
      <div class="mode-bottom-bar">${on ? html`<div class="mode-bottom-left" data-key="bot"><label class="mode-bottom-label" for="bot">交给本机 bot</label><select class="select-input" id="bot" ${off}>${bots.some((b) => b.id === chosen) ? '' : html`<option value="" selected>${first ? '选一个' : `${name || '原来的 bot'}（找不到）`}</option>`}${bots.map((b) => html`<option value="${b.id}" ${b.id === chosen ? 'selected' : ''}>${b.name}${b.paused ? '（暂停中）' : ''}</option>`)}</select><span class="mode-hint">只整理${lack ? '' : '和拟草稿'}，不会替你发信</span></div>${event ? html`<button class="btn btn-sm btn-ghost" type="button" data-act="mode" data-v="silent" ${off}>回到静默</button>` : ''}`
        : html`<div class="mode-bottom-left" data-key="every"><span class="mode-bottom-label">自动收信间隔</span><div class="seg" role="radiogroup" aria-label="自动收信间隔">${EVERY.map(([n, x]) => html`<button class="seg-btn ${every === n ? 'active' : ''}" type="button" role="radio" aria-checked="${every === n}" data-act="every" data-v="${n}" ${off}>${x}</button>`)}</div></div>`}</div>
      ${on && lack ? skillLack(w, s) : ''}
      ${on ? html`<div class="event-accts-bar"><div class="event-accts-head"><span>哪些邮箱参加</span><span class="mode-hint">没勾的继续静默${full ? `，最多 ${MAX_EVENT} 个` : ''}</span></div><div class="event-accts-grid">${s.accounts.map((a) => { const yes = joined.includes(a.id), stuck = event && yes && joined.length === 1; return html`<label class="event-acct-check ${yes ? 'checked' : ''}" data-key="e-${a.id}" ${stuck ? html`data-tip="至少留一个。都不要，就回到静默"` : ''}><input type="checkbox" data-in="join" data-id="${a.id}" ${yes ? 'checked' : ''} ${stuck || off || (full && !yes) ? 'disabled' : ''}><span class="event-acct-meta"><span class="event-acct-title"><span>${a.name}</span><span class="acct-provider">${providerName(a.provider)}</span></span><span class="event-acct-addr">${plainly(a.addr)}</span>${a.push === false ? html`<span class="event-acct-warn">${NO_PUSH}</span>` : ''}</span></label>` })}</div></div>` : ''}
      ${first ? html`<div class="confirm-card" role="group" aria-label="开启前的确认"><div class="confirm-card-title">开启前，确认一下</div><div class="confirm-card-desc">任何人发给已勾邮箱的新信，滤掉群发广告后都会交给${name ? `「${name}」` : '你选的 bot '}看。建议选一个专门处理邮件、权限小的 bot。${onlyNew(s)}</div><div class="confirm-card-foot"><span class="mode-hint">${ask ? '' : '点完还差一步：到 Orca 的邮件面板上确认'}</span><div class="acct-actions">${ask ? onPanel(ask) : ''}<button class="btn btn-sm btn-secondary" type="button" data-act="mode" data-v="silent">取消</button><button class="btn btn-sm btn-primary" type="button" data-act="enable" ${name && joined.length > 0 && !off ? '' : 'disabled'}>${ask ? '重新提交' : '开启副驾驶'}</button></div></div>${!name || joined.length === 0 ? html`<div class="mode-hint warn">还要${[name ? '' : '选一个 bot', joined.length > 0 ? '' : '至少勾一个邮箱'].filter(Boolean).join('、')}</div>` : ''}</div>` : ''}</div>
    ${event ? html`<div class="card collapse-card" data-key="rules"><button class="collapse-head" type="button" data-act="rules" aria-expanded="${w.rules}"><div class="collapse-head-left"><div class="collapse-title"><span>过滤与攒批</span></div><div class="collapse-summary">不交：${RULES.filter(([k]) => f[k]).map(([, t]) => t).join('、') || '全都交'} · 攒满 ${batch.max} 封或等 ${batch.waitMinutes} 分钟交一次</div></div><span class="mode-hint">${w.rules ? '收起' : '调整'} ${w.rules ? ICONS.chevronDown : ICONS.chevronRight}</span></button>
        ${w.rules ? html`<div class="collapse-body"><div><div class="rule-section-title">哪些不交给 bot（信都还在收件箱。验证码、自动回复、写着你自己地址的，始终不交）</div><div class="toggle-list">${RULES.map(([k, title, desc]) => html`<div class="toggle-row"><div><div class="toggle-row-title">${title}</div><div class="toggle-row-desc">${desc}</div></div><button class="switch ${f[k] ? 'on' : ''}" type="button" role="switch" aria-checked="${f[k]}" aria-label="不交：${title}" data-act="rule" data-v="${k}" ${off}></button></div>`)}</div></div>
          <div class="field-grid">${chips('allow', '绝不拦', '邮箱或 @域名，按回车添加')}${chips('block', '一律拦', '邮箱、@域名或主题里的词，按回车添加')}</div>
          <div><div class="rule-section-title">攒几封一起交，免得反复打断</div><div class="batch-row">${num('max', '最多攒几封', '够数就交', '封', 20)}${num('waitMinutes', '最长等多久', '没攒满，到点也交', '分钟', 30)}${num('perSenderHour', '同一发件人 1 小时最多交几次', '超出的晚点再交。陌生人合计最多 15 次，所有人合计 20 次', '次', 20)}</div></div></div>` : ''}</div>${blocked(w, s, now)}`
      : first ? '' : html`<div class="card quiet-card">静默时所有信都进收件箱，不过滤，也不交给 bot。</div>`}`
}

// ---------- 被过滤的 ----------
/** @param {Web} w @param {State} s @param {number} now */
function blocked(w, s, now) {
  const { items, counts, next, loading, fail } = w.blocked, all = Object.values(counts).reduce((n, x) => n + x, 0), noBot = s.settings.bot === null
  const on = (/** @type {string} */ id) => (id ? w.why.includes(/** @type {BlockedWhy} */ (id)) : w.why.length === 0)
  const tab = (/** @type {string} */ id, /** @type {string} */ name, /** @type {number} */ n) => html`<button class="filter-tab ${on(id) ? 'active' : ''}" type="button" aria-pressed="${on(id)}" data-act="why" data-v="${id}">${name} ${n}</button>`
  return html`<section data-key="blocked"><div class="section-head"><div class="section-title"><span>${w.page === 'filter' ? '被过滤的邮件' : '最近 90 天'}</span><span class="nav-pill">${all}</span></div><div class="filter-tabs">${tab('', '全部', all)}${Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, n]) => tab(k, whyName(k), n))}</div></div>
    <div class="card blocked-list">${items.length === 0 ? html`<div class="blocked-empty">${loading ? spin : fail ? html`${failText(fail)} <button class="btn btn-sm btn-secondary" type="button" data-act="retry">再试一次</button>` : '没有被过滤的邮件'}</div>` : items.map((x) => { const open = w.peek === x.mail, off = w.busy[x.mail] || noBot ? 'disabled' : ''; return html`<div class="blocked-row" data-key="b-${x.mail}"><div class="blocked-main"><div class="blocked-left"><div class="blocked-top-line"><span class="blocked-sender">${nameOf(x.from)}</span><span class="blocked-addr">${x.from.addr}</span><span class="acct-provider">${boxName(s, x.account)}</span></div><div class="blocked-subj">${x.subject.trim() || '（没有主题）'}</div><div class="blocked-reason-line"><span class="status-pill ${whyTone(x.why)}">${whyName(x.why)}</span><span>${x.detail}</span></div></div>
        <div class="blocked-right"><span class="blocked-time">${longTime(x.at, now)}</span><div class="blocked-actions"><button class="btn btn-xs btn-secondary" type="button" data-act="peek" data-id="${x.mail}" aria-expanded="${open}">${open ? '收起原信' : '查看原信'}</button><button class="btn btn-xs btn-soft" type="button" data-act="pass" data-id="${x.mail}" ${off}>只放行这封</button>${!x.always ? '' : html`<button class="btn btn-xs btn-secondary" type="button" data-act="pass-always" data-id="${x.mail}" ${off}>放行并以后不拦</button>`}</div></div></div>${open ? html`<div class="blocked-preview">${w.peeks[x.mail] ?? spin}</div>` : ''}</div>` })}
      ${next ? html`<div class="blocked-more"><button class="btn btn-sm btn-ghost" type="button" data-act="more-blocked" ${loading ? 'disabled' : ''}>${loading ? spin : '更早的'}</button></div>` : ''}</div>${noBot && items.length > 0 ? html`<div class="field-hint">还没选 bot，现在放行也没有人接</div>` : ''}</section>`
}
