// 单独拉起 Orca 自带的插件后台程序（和 Orca 装插件时用的是同一个程序、同样的参数），由这里代替 Orca。
// 不开 Orca，也不碰正在用的那个：只读它的程序文件，HOME 指到临时文件夹，会动到桌面的命令全换成假的。
import { fork } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, closeSync, openSync, readSync } from 'node:fs'
import path from 'node:path'

export const ROOT = path.resolve(import.meta.dirname, '../..')
/** 用 TEST_ROOT 指到一份旧代码，看新加的测试在旧代码上是不是真的会失败。 */
const CODE = process.env.TEST_ROOT ?? ROOT
/** 从程序包里读版本号。包的开头是一张文件表，表后面接着文件内容。 */
export function orcaVersion(dir) {
  const f = openSync(`${dir}/resources/app.asar`, 'r')
  try {
    const head = Buffer.alloc(16); readSync(f, head, 0, 16, 0); const table = Buffer.alloc(head.readUInt32LE(12)); readSync(f, table, 0, table.length, 16)
    const { size, offset } = JSON.parse(table).files['package.json'], text = Buffer.alloc(size); readSync(f, text, 0, size, 8 + head.readUInt32LE(4) + Number(offset)); return JSON.parse(text).version
  } finally { closeSync(f) }
}
/** 电脑上可能同时挂着几个版本的 Orca（更新过、没退干净的），用最新的那个，也就是主人正在用的。 */
export function orcaDir() {
  if (process.env.TEST_ORCA_DIR) return process.env.TEST_ORCA_DIR
  const all = readdirSync('/tmp').filter((d) => d.startsWith('.mount_orca')).map((d) => `/tmp/${d}`).filter((d) => existsSync(`${d}/resources/runtime/bun-aot/orca-runtime`))
  if (all.length === 0) throw new Error('没找到 Orca 的程序目录，用 TEST_ORCA_DIR 指定')
  return all.sort((a, b) => orcaVersion(a).localeCompare(orcaVersion(b), 'en', { numeric: true })).at(-1)
}
export const BOTS = [{ id: 'b1', name: '小秘书' }, { id: 'b2', name: '停着的', paused: true }, { id: 'b3', name: '别处的', server: 'x' }]
/**
 * 假的 orca-ide。HOME/orca/ 里：bots.json 是有哪些 bot（没有就用上面那几个）；fail.json 让某条命令出错；
 * read.json 写 true 就是 bot 把信都看过了。每次被叫到都记进 calls.jsonl，交信的那条连正文一起记。
 */
const FAKE_ORCA = `
const fs = require('node:fs'), dir = process.env.HOME + '/orca/'
fs.mkdirSync(dir, { recursive: true })
const read = (f, none) => { try { return JSON.parse(fs.readFileSync(dir + f, 'utf8')) } catch { return none } }
const args = process.argv.slice(2), name = args.slice(0, 2).join(' '), of = (k) => { const i = args.indexOf('--' + k); return i < 0 ? undefined : args[i + 1] }
const bots = read('bots.json', ${JSON.stringify(BOTS)}), fail = read('fail.json', {})[name]
const call = { at: Date.now(), name, args, ...(of('body-file') ? { to: of('to'), chat: of('chat'), from: of('from'), subject: of('subject'), body: fs.readFileSync(of('body-file'), 'utf8') } : {}) }
const answer = (o, code = 0) => { console.log(JSON.stringify(o)); process.exitCode = code }
const wrong = (code, message) => { fs.appendFileSync(dir + 'calls.jsonl', JSON.stringify({ ...call, wrong: code }) + '\\n'); answer({ ok: false, error: { code, message } }, 1) }
const good = (result) => { fs.appendFileSync(dir + 'calls.jsonl', JSON.stringify({ ...call, ok: true }) + '\\n'); answer({ ok: true, result }) }
const seq = String(fs.existsSync(dir + 'calls.jsonl') ? fs.statSync(dir + 'calls.jsonl').size : 0)
const bot = bots.find((b) => 'bot:' + b.id === of('to'))
if (fail?.garbage) { console.log('不是 JSON'); process.exitCode = 1 }
else if (fail?.hang) { fs.appendFileSync(dir + 'calls.jsonl', JSON.stringify({ ...call, ok: fail.hang === 'after', hung: true }) + '\\n'); setTimeout(() => {}, 600000) }
else if (fail) wrong(fail.code, fail.message ?? '')
else if (name === 'bot list') good({ bots })
else if (name === 'plugin list') good({ plugins: [{ pluginKey: 'other.gmail', status: 'running' }, { pluginKey: 'github.someone/mail', status: 'disabled' }, { pluginKey: 'local.mail', status: 'running' }] })
else if (name === 'plugin open') good({ opened: true })
else if (name === 'terminal create') { fs.writeFileSync(dir + 'desk.json', JSON.stringify({ handle: 'term_' + seq, title: of('title') })); good({ terminal: { handle: 'term_' + seq } }) }
else if (name === 'terminal show') { const t = read('desk.json', null); t?.handle === of('terminal') ? good({ terminal: { ...t, live: true, connected: true } }) : wrong('terminal_not_found', 'no such terminal') }
else if (name === 'terminal close') { fs.rmSync(dir + 'desk.json', { force: true }); good({}) }
else if (name === 'orchestration inbox') good({ messages: fs.readFileSync(dir + 'calls.jsonl', 'utf8').split('\\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.id && c.inbox === of('terminal')).map((c) => ({ id: c.id, read: read('read.json', false) ? 1 : 0 })) })
else if (name === 'orchestration send') {
  if (!bot) wrong('bot_not_found', 'no such bot')
  else if (bot.paused) wrong('invalid_argument', bot.name + ' is paused')
  else { call.id = 'msg_' + seq; call.inbox = 'orca_session_id:' + (of('chat') === 'new' ? 'chat-' + seq : of('chat')); good({ message: { id: call.id, to_handle: call.inbox } }) }
}
else wrong('unknown_command', name)
`
/** 会弹窗、会打开文件夹、会去问 Orca 的命令，都换成只记一笔的。 */
function fakes(home) {
  const dir = path.join(home, 'fake-bin')
  mkdirSync(dir, { recursive: true })
  const put = (name, body) => { writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`); chmodSync(path.join(dir, name), 0o755) }
  put('systemctl', 'exit 1')
  put('gsettings', 'echo none')
  put('xdg-open', `[ ! -f "${home}/no-browser" ] || exit 3; printf '%s\\n' "$1" >> "${home}/opened.txt"`)
  put('zenity', `[ -f "${home}/pick.txt" ] || exit 1; cat "${home}/pick.txt"`)
  writeFileSync(path.join(dir, 'package.json'), '{"type":"commonjs"}') // 不写的话会跟着项目当成 ES 模块，一跑就错
  writeFileSync(path.join(dir, 'orca-ide'), `#!${process.execPath}\n${FAKE_ORCA}`)
  chmodSync(path.join(dir, 'orca-ide'), 0o755)
  return dir
}
/**
 * kind：bun（Orca 平时用的）或 electron（备用的）。
 * vault 代替 Orca 的加密存储，重启时传同一个；protection 可以设成 unavailable。
 * w.stuck 设成一个函数，对哪些请求返回真，哪些就扣着不回；w.unstick() 放开。要从启动那一刻就扣着，写在参数里。
 */
export async function startWorker(kind, { home, root = CODE, main = 'src/worker.ts', env: more = {}, vault = new Map(), protection = 'os-keyring', stuck = null }) {
  const dir = orcaDir()
  const env = { PATH: `${fakes(home)}:${process.env.PATH}`, HOME: home, USER: 'test', LANG: 'zh_CN.UTF-8', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent/bus', ...more }
  const child = kind === 'bun'
    ? fork('--orca-internal-child', ['plugin-host-entry'], { execPath: `${dir}/resources/runtime/bun-aot/orca-runtime`, execArgv: [], serialization: 'json', stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...env, ORCA_PLUGIN_HOST_STRUCTURED_IPC: '1', ORCA_APP_RESOURCES_PATH: `${dir}/resources`, BUN_OPTIONS: '--smol' } })
    : fork(`${dir}/resources/app.asar.unpacked/out/main/plugin-host-entry.js`, [], { execPath: `${dir}/orca-ide`, execArgv: ['--max-semi-space-size=4'], serialization: 'json', stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...env, ELECTRON_RUN_AS_NODE: '1' } })
  const waits = new Map()
  let id = 0
  let ready
  let broken
  const isReady = new Promise((ok, no) => { ready = ok; broken = no })
  const w = { child, vault, posts: [], bars: [], logs: [], stuck, answers: [], out: '', exited: new Promise((ok) => child.on('exit', (code, signal) => ok({ code, signal }))) }
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { w.out += d })
  const send = (m) => { if (child.connected) child.send({ orca: 1, ...m }) }
  child.on('exit', (c, s) => { const e = new Error(`后台退出 ${c} ${s} ${w.out.slice(-800)}`); broken(e); for (const x of waits.values()) x.no(e) })
  const held = []
  w.unstick = () => { w.stuck = null; for (const m of held.splice(0)) child.emit('message', m) }
  child.on('message', (m) => {
    if (m.kind === 'res') {
      const p = waits.get(m.id)
      waits.delete(m.id)
      return m.error ? p?.no(Object.assign(new Error(m.error.message), { code: m.error.code })) : p?.ok(m.result)
    }
    if (m.kind === 'req') {
      const p = m.params ?? {}
      if (w.stuck?.(m.method, p)) { held.push(m); return }
      let result = {}
      if (m.method === 'secrets.get') result = { value: vault.get(p.key) ?? null }
      if (m.method === 'secrets.set') { vault.set(p.key, p.value); result = { ok: true } }
      if (m.method === 'secrets.delete') { vault.delete(p.key); result = { ok: true } }
      if (m.method === 'secrets.protection') result = { status: protection }
      if (m.method === 'statusBar.update') w.bars.push(p)
      return send({ kind: 'res', id: m.id, result })
    }
    if (m.event === 'ready') ready()
    else if (m.event === 'panel.post') w.posts.push(m.payload)
    else if (m.event === 'log') { try { w.logs.push(JSON.parse(m.payload.message)) } catch { w.logs.push({ ev: 'raw', text: m.payload?.message }) } }
    else if (m.event === 'fatal') broken(new Error(`致命 ${JSON.stringify(m.payload)}`))
  })
  /** 面板的一次请求。 */
  w.call = (name, input) => new Promise((ok, no) => {
    const n = id++
    waits.set(n, { ok: (r) => { w.answers.push(JSON.stringify(r) ?? ''); ok(r) }, no })
    send({ kind: 'req', id: n, method: 'panel.request', params: { name, input: input ?? null, panel: { id: 'p1', surface: 'panel', contributionId: 'main' } } })
  })
  /** Orca 的一条命令，状态栏那一项点的就是它。 */
  w.command = (commandId) => new Promise((ok, no) => { const n = id++; waits.set(n, { ok, no }); send({ kind: 'req', id: n, method: 'command.invoke', params: { commandId, args: null } }) })
  w.stop = async () => {
    const t = Date.now()
    send({ kind: 'evt', event: 'shutdown', payload: {} })
    let timer
    const r = await Promise.race([w.exited, new Promise((ok) => { timer = setTimeout(() => { child.kill('SIGKILL'); ok({ code: null, signal: '5 秒没退，强行结束' }) }, 5000) })])
    clearTimeout(timer)
    return { ...r, ms: Date.now() - t }
  }
  w.kill = async () => { child.kill('SIGKILL'); await w.exited }
  /** 单位 MB。rss 是常说的内存占用；peak 是最高时的 rss。 */
  w.mem = () => {
    const smaps = readFileSync(`/proc/${child.pid}/smaps_rollup`, 'utf8')
    const g = (k) => Number(smaps.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm'))?.[1] ?? 0) / 1024
    const peak = Number(readFileSync(`/proc/${child.pid}/status`, 'utf8').match(/VmHWM:\s+(\d+)/)[1]) / 1024
    return { rss: Math.round(g('Rss')), own: Math.round(g('Private_Dirty') + g('Private_Clean')), peak: Math.round(peak) }
  }
  send({ kind: 'evt', event: 'init', payload: { pluginId: 'local.mail', pluginRoot: root, mainEntry: main, grantedCapabilities: ['secrets:own'] } })
  await isReady
  return w
}
