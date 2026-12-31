// 试验台：单独拉起 Orca 自带的插件后台程序（和 Orca 装插件时用的是同一个程序、同样的参数），这里代替 Orca 当上家。
// 不开隔离的 Orca，也不碰主人正在用的那个：只读它的程序文件，HOME 指到临时文件夹。做法照钉钉插件 testing/G-插件机制/host.mjs。
import { fork } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
export function orcaDir() {
  const all = readdirSync('/tmp').filter((d) => d.startsWith('.mount_orca')).map((d) => `/tmp/${d}`).filter((d) => existsSync(`${d}/resources/runtime/bun-aot/orca-runtime`))
  if (!process.env.TEST_ORCA_DIR && !all.length) throw new Error('没找到 Orca 的程序目录，用 TEST_ORCA_DIR 指定'); return process.env.TEST_ORCA_DIR ?? all.at(-1)
}
export function startWorker(kind, { root, home, say = () => {} }) {
  const dir = orcaDir(), env = { PATH: process.env.PATH, HOME: home, USER: 'spike', LANG: 'zh_CN.UTF-8', GIT_TERMINAL_PROMPT: '0' }
  const child = kind === 'bun'
    ? fork('--orca-internal-child', ['plugin-host-entry'], { execPath: `${dir}/resources/runtime/bun-aot/orca-runtime`, execArgv: [], serialization: 'json', stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...env, ORCA_PLUGIN_HOST_STRUCTURED_IPC: '1', ORCA_APP_RESOURCES_PATH: `${dir}/resources`, BUN_OPTIONS: '--smol' } })
    : fork(`${dir}/resources/app.asar.unpacked/out/main/plugin-host-entry.js`, [], { execPath: `${dir}/orca-ide`, execArgv: ['--max-semi-space-size=4'], serialization: 'json', stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...env, ELECTRON_RUN_AS_NODE: '1' } })
  const waits = new Map(), vault = new Map(); let id = 0, ready, out = ''
  const w = { child, posts: [], isReady: new Promise((r) => { ready = r }), exited: new Promise((r) => child.on('exit', (code, signal) => r({ code, signal }))) }
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; process.stderr.write(d) })
  const send = (m) => child.connected && child.send({ orca: 1, ...m })
  child.on('exit', (c, s) => { for (const x of waits.values()) x.no(new Error(`后台退出 ${c} ${s} ${out.slice(-500)}`)) })
  child.on('message', (m) => {
    if (m.kind === 'res') { const p = waits.get(m.id); waits.delete(m.id); return m.error ? p?.no(Object.assign(new Error(m.error.message), { code: m.error.code })) : p?.ok(m.result) }
    if (m.kind === 'req') { const p = m.params ?? {}; const result = m.method === 'secrets.get' ? { value: vault.get(p.key) ?? null } : m.method === 'secrets.set' ? (vault.set(p.key, p.value), { ok: true }) : m.method === 'secrets.protection' ? { status: 'os-keyring' } : {}; return send({ kind: 'res', id: m.id, result }) }
    if (m.event === 'ready') ready(); else if (m.event === 'panel.post') w.posts.push(m.payload); else if (m.event === 'log') say(m.payload?.message); else if (m.event === 'fatal') console.error('致命', JSON.stringify(m.payload))
  })
  w.panel = (name, input) => new Promise((ok, no) => { const n = id++; waits.set(n, { ok, no }); send({ kind: 'req', id: n, method: 'panel.request', params: { name, input: input ?? null, panel: { id: 'p1', surface: 'panel', contributionId: 'main' } } }) })
  w.stop = async () => { const t = Date.now(); send({ kind: 'evt', event: 'shutdown', payload: {} }); const r = await Promise.race([w.exited, new Promise((r) => setTimeout(() => { child.kill('SIGKILL'); r('5 秒没退，强行结束') }, 5000))]); return { ...(typeof r === 'string' ? { r } : r), ms: Date.now() - t } }
  /** 进程占用，单位 MB。rss 是常说的内存占用；own 是只属于它自己的部分（关掉它能还回来的）；peak 是最高时的 rss。 */
  w.mem = () => { const f = readFileSync(`/proc/${child.pid}/smaps_rollup`, 'utf8'), g = (k) => Number(f.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm'))?.[1] ?? 0) / 1024, st = readFileSync(`/proc/${child.pid}/status`, 'utf8'); return { rss: Math.round(g('Rss')), own: Math.round(g('Private_Dirty') + g('Private_Clean')), peak: Math.round(Number(st.match(/VmHWM:\s+(\d+)/)[1]) / 1024) } }
  send({ kind: 'evt', event: 'init', payload: { pluginId: 'local.mail-spike', pluginRoot: root, mainEntry: 'src/worker.ts', grantedCapabilities: ['secrets:own'] } }); return w
}
