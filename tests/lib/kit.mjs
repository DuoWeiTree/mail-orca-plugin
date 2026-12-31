// 黑盒测试共用的：起服务器、起后台、等一件事发生、最后搜密码。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after } from 'node:test'
import { PASS, startServer, USER } from './server.mjs'
import { ROOT, startWorker } from './host.mjs'

export { PASS, USER, ROOT }
export const KIND = process.env.KIND ?? 'bun'
export const pause = (ms) => new Promise((ok) => setTimeout(ok, ms))
/** 等到 look 给出真值；等不到就带着最后看到的东西报错。 */
export async function until(look, what = '等的事', ms = 20_000) {
  const end = Date.now() + ms
  for (;;) {
    const r = await look()
    if (r) return r
    if (Date.now() > end) throw new Error(`没等到：${what}`)
    await pause(60)
  }
}
/** 测试时把等待改短，逻辑不变。 */
export const FAST = { connect: 2_000, silence: 3_000, sendAnswer: 2_500, warm: 1_500, minute: 60_000, gap: 20, retry: [200, 400], sentLook: [300, 900], copyRetry: [500, 1000, 2000], tidy: 3_600_000,
  vouchRetry: [300, 300, 300, 300, 300, 300, 300, 300], settle: 60, reconnect: [150, 300, 600], poll: 700, handRetry: [500, 800], paused: 400, missing: 200, gone: 900 }

const WORK = path.join(ROOT, '.work')
/** 每个测试文件一套：服务器、临时文件夹、起过的后台。结束时统一收掉并搜密码。 */
export async function lab({ server: wantServer = true } = {}) {
  mkdirSync(WORK, { recursive: true })
  const dir = mkdtempSync(path.join(WORK, `test-${KIND}-`))
  const server = wantServer ? await startServer(path.join(dir, 'server')) : null
  const workers = []
  const homes = []
  const heard = [] // 技能脚本的输出
  let n = 0, texts = 0
  const t = {
    dir, server,
    newHome() { const h = path.join(dir, `home${n++}`); mkdirSync(h); homes.push(h); return h },
    async worker(o = {}) {
      const { times, ...rest } = o
      const home = o.home ?? t.newHome()
      const w = await startWorker(KIND, { ...rest, home, env: { MAIL_ORCA_TIMES: JSON.stringify({ ...FAST, ...times }), ...(server ? { NODE_EXTRA_CA_CERTS: server.certs.caFile } : {}), ...o.env } })
      w.home = home
      w.deaf = times?.dns !== undefined // 故意让域名服务器不答的，不算进总结果的重试次数
      w.data = path.join(home, '.mail-orca')
      workers.push(w)
      return w
    },
    /** 用测试邮箱填好的一份账号。 */
    input(more = {}) {
      return {
        name: '测试邮箱', addr: USER, provider: 'other', password: PASS, imap: { host: 'localhost', port: server.ports.imaps, tls: 'direct' }, smtp: { host: 'localhost', port: server.ports.smtps, tls: 'direct' }, ...more
      }
    },
    async account(w, more = {}) {
      const s = await t.yes(w, 'account.save', t.input(more)) // 新加的要人在面板上点一次
      assert.ok(!s.fail, `账号没存上：${JSON.stringify(s.fail)}`)
      const a = s.accounts.find((x) => x.addr === (more.addr ?? USER))
      await until(async () => (await t.live(w, a.id)).lastAt !== null, '第一次收信')
      return a
    },
    async live(w, id) { return (await w.call('state')).accounts.find((a) => a.id === id) },
    /** 照现在的内容发：像人看过最新的一版再点发送。 */
    async send(w, id, again) {
      const d = (await w.call('drafts')).items.find((x) => x.id === id)
      return w.call('send', { draft: id, rev: d?.rev ?? '', ...(again ? { again: true } : {}) })
    },
    /** 把加密存储里的密码换成错的，像密码在别处改过。 */
    badVault: (vault) => new Map([...vault].map(([k, v]) => { try { return [k, JSON.stringify({ ...JSON.parse(v), password: 'wrong-password-123' })] } catch { return [k, 'wrong-password-123'] } })),
    /** 收一次，等收完。 */
    async check(w, id) {
      const before = (await t.live(w, id)).lastAt ?? 0
      await pause(5)
      await w.call('check', { account: id })
      return until(async () => { const a = await t.live(w, id); return ((a.lastAt ?? 0) > before || a.phase === 'failed') && a.phase !== 'checking' && a }, '收完一次')
    },
    /** 假的 Orca 命令：交过来的信、有哪些 bot、让哪条命令出错。 */
    orca(w) {
      const dir = path.join(w.home, 'orca')
      mkdirSync(dir, { recursive: true })
      const put = (name) => (v) => writeFileSync(path.join(dir, name), JSON.stringify(v))
      const calls = (name) => (existsSync(path.join(dir, 'calls.jsonl')) ? readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []).filter((c) => !name || c.name === name)
      return { bots: put('bots.json'), fail: put('fail.json'), read: put('read.json'), calls, /** 像 0.1.0 那样留下一个「邮件」终端。 */ oldDesk: (title = '邮件', bot = 'b1') => { put('desk.json')({ handle: 'term_old', title }); const db = new DatabaseSync(path.join(w.data, 'mail.db')); db.prepare('INSERT OR REPLACE INTO kv VALUES(?,?)').run(`desk:${bot}`, 'term_old'); db.close() }, /** 交到了的信。 */ sent: () => calls('orchestration send').filter((c) => c.ok) }
    },
    /** 要人在面板上点的事：先提，再像人一样在面板上点「照做」。 */
    async yes(w, name, input) {
      const had = (await w.call('state')).pending.map((p) => p.id), s = await w.call(name, input)
      if (s.fail) return s
      const p = s.pending.find((x) => !had.includes(x.id)); assert.ok(p, `${name} 应该等人确认`)
      return w.call('pending.answer', { id: p.id, yes: true })
    },
    /** 开事件触发，等到挂上。 */
    async event(w, ids, more = {}) {
      const input = { mode: 'event', bot: { id: 'b1', name: '小秘书' }, eventAccounts: ids, ...more }
      let s = await w.call('settings.save', input); if (s.pending?.length) s = await w.call('pending.answer', { id: s.pending.at(-1).id, yes: true })
      assert.ok(!s.fail, `没开成：${JSON.stringify(s.fail)}`)
      await until(async () => (await w.call('state')).accounts.filter((a) => ids.includes(a.id)).every((a) => a.phase === 'watching'), '挂上')
      return s
    },
    /** 用技能自带的脚本跑一条命令。 */
    /** text 是草稿的正文，像 AI 那样先存成文件再给。stdin 平时没有。 */
    skill(w, args, text = '', stdin = '') {
      if (args[0] === 'draft' && !args.includes('--text-file')) { const at = path.join(w.home, `正文 ${++texts}.txt`); writeFileSync(at, text); args = [...args, '--text-file', at] }
      return new Promise((ok) => {
        const p = spawn('sh', [path.join(ROOT, 'skills/orca-mail/scripts/orca-mail.sh'), ...args], { env: { PATH: process.env.PATH, HOME: w.home } })
        let out = '', err = ''
        p.stdout.on('data', (d) => { out += d })
        p.stderr.on('data', (d) => { err += d })
        p.on('close', (code) => { heard.push(out, err); ok({ code, out: out.trimEnd(), err: err.trimEnd() }) })
        p.stdin.on('error', () => {})
        p.stdin.end(stdin)
      })
    }
  }
  after(async () => {
    for (const w of workers) if (w.child.exitCode === null && w.child.signalCode === null) await w.stop()
    await server?.stop()
    // 发信库连 localhost 也去问外面的域名服务器，那边偶尔不答，插件会自己换系统的办法再查一次
    const again = workers.filter((w) => !w.deaf).flatMap((w) => w.logs.filter((l) => l.ev === 'dns.timeout'))
    console.log(`重试：${again.length} 次${again.length > 0 ? `（域名服务器 ${[...new Set(again.flatMap((l) => l.servers))].join('、')} 没答，插件自己换系统的办法又查了一次）` : ''}`)
    try {
      searchForPassword(homes, workers, heard)
    } finally {
      if (!process.env.KEEP) rmSync(dir, { recursive: true, force: true })
    }
  })
  return t
}

/** 日志、设置、本机库、回答、推送、技能输出里都不许有测试密码，编码过的样子也不行。 */
export const shapes = (secret) => [secret, encodeURIComponent(secret), Buffer.from(secret).toString('base64').replace(/=+$/, ''), ...[USER].map((u) => Buffer.from(`\0${u}\0${secret}`).toString('base64').replace(/=+$/, '')), Buffer.from(secret).toString('hex')]
export function findSecret(text, secrets = [PASS, 'wrong-password-123']) {
  return secrets.flatMap(shapes).filter((s) => text.includes(s)).length > 0
}
function searchForPassword(homes, workers, heard) {
  const bad = []
  let files = 0
  const walk = (d) => { for (const f of readdirSync(d)) { const p = path.join(d, f), s = statSync(p, { throwIfNoEntry: false }); if (s?.isDirectory()) walk(p); else if (s?.isFile()) { files++; if (findSecret(readFileSync(p, 'latin1'))) bad.push(p) } } }
  for (const h of homes) walk(h)
  workers.forEach((w, i) => { for (const [k, v] of [['日志', JSON.stringify(w.logs)], ['输出', w.out], ['推送', JSON.stringify(w.posts)], ['状态栏', JSON.stringify(w.bars)], ['回答', w.answers.join('\n')]]) if (findSecret(v)) bad.push(`第 ${i + 1} 个后台的${k}`) })
  if (findSecret(heard.join('\n'))) bad.push('技能输出')
  assert.deepEqual(bad, [], '搜到了测试密码')
  console.log(`搜密码：${homes.length} 个主目录 ${files} 个文件、${workers.length} 个后台的日志和回答、${heard.length} 份技能输出，没有搜到`)
}

const b64 = (s) => Buffer.from(s).toString('base64')
export const word = (s) => `=?utf-8?B?${b64(s)}?=`
let serial = 0
/** 拼一封信。from 是原样写进去的。 */
export function letter({ from = '张三 <zhangsan@example.com>', to = USER, cc, subject = '你好', text = '正文', id = `<${++serial}.${process.pid}.${Date.now()}@example.com>`, date = new Date(), headers = [], type = 'text/plain; charset=utf-8', files = [] }) {
  const enc = (s) => s.replace(/^([^<"]*[^\x00-\x7f][^<"]*?)\s*</, (_, n) => `${word(n)} <`)
  const head = [`From: ${enc(from)}`, `To: ${enc(to)}`, ...(cc ? [`Cc: ${enc(cc)}`] : []), `Subject: ${/^[\x00-\x7f]*$/.test(subject) ? subject : word(subject)}`, `Message-ID: ${id}`, `Date: ${date.toUTCString()}`, 'MIME-Version: 1.0', ...headers]
  const body = [`Content-Type: ${type}`, 'Content-Transfer-Encoding: base64', '', b64(text).replace(/.{76}/g, '$&\r\n')]
  if (files.length === 0) return [...head, ...body, ''].join('\r\n')
  return [...head, 'Content-Type: multipart/mixed; boundary="mix"', '', '--mix', ...body, ...files.flatMap((f) => ['--mix', `Content-Type: application/octet-stream; name="${word(f.name)}"`, 'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; filename="${word(f.name)}"`, '', Buffer.from(f.data).toString('base64').replace(/.{76}/g, '$&\r\n')]), '--mix--', ''].join('\r\n')
}
