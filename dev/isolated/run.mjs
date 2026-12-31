// 沙盒外面的一半：起本地测试邮件服务器，把口子接进沙盒，再把沙盒跑起来。由 run.sh 调用。
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { orcaDir, ROOT } from '../../tests/lib/host.mjs'
import { startServer } from '../../tests/lib/server.mjs'

const part = process.argv[2]
mkdirSync(path.join(ROOT, '.work'), { recursive: true })
const W = mkdtempSync(path.join(ROOT, '.work/iso-'))
const out = path.join(ROOT, '.work', `隔离结果-${part}`)
rmSync(out, { recursive: true, force: true })
for (const d of [out, `${W}/net`]) mkdirSync(d, { recursive: true })
const s = await startServer(`${W}/server`)
// 沙盒没有网络，用文件形式的口子（unix socket）把这几样接进去
const link = (name, port) => new Promise((ok) => net.createServer((a) => { const b = net.connect(port, '127.0.0.1'); a.pipe(b).pipe(a); a.on('error', () => b.destroy()); b.on('error', () => a.destroy()) }).listen(`${W}/net/${name}`, ok))
await link('imap', s.ports.flaky)
await link('smtp', s.ports.smtps)
await new Promise((ok) => createServer((q, r) => {
  let b = ''
  q.setEncoding('utf8').on('data', (x) => { b += x }).on('end', async () => {
    const x = JSON.parse(b)
    if (x.do === 'deliver') await s.deliver(x.raw, x.to)
    if (x.do === 'offline') s.offline(x.on)
    r.end(JSON.stringify({ accepted: s.accepted.map((a) => ({ to: a.to, raw: a.raw.slice(0, 2000) })) }))
  })
}).listen(`${W}/net/control`, ok))
writeFileSync(`${W}/ports.json`, JSON.stringify({ imap: s.ports.flaky, smtp: s.ports.smtps }))
writeFileSync(`${W}/ca.crt`, readFileSync('/etc/ssl/certs/ca-certificates.crt', 'utf8') + s.certs.ca) // 测试证书只装进沙盒里的「系统」
// 沙盒里的用户名、机器名都是假的：终端的提示符、整窗截图里不能露出这台电脑叫什么、谁在用
const id = [process.getuid(), process.getgid()]
writeFileSync(`${W}/passwd`, `root:x:0:0:root:/root:/bin/bash\niso:x:${id[0]}:${id[1]}:iso:/home/iso:/bin/bash\n`); writeFileSync(`${W}/group`, `root:x:0:\niso:x:${id[1]}:\n`); writeFileSync(`${W}/hostname`, 'demo\n'); writeFileSync(`${W}/hosts`, '127.0.0.1 localhost demo\n::1 localhost\n')
writeFileSync(`${W}/systemctl`, '#!/bin/sh\necho DISPLAY=:77\n', { mode: 0o755 })
writeFileSync(`${W}/xdg-open`, '#!/bin/sh\necho "$1" >> /tmp/opened.txt\n', { mode: 0o755 })
const versions = path.join(os.homedir(), '.local/share/claude/versions')
const claude = process.env.CLAUDE_BIN ?? path.join(versions, readdirSync(versions).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1))

// 给沙盒一份副本：开发方式载入时，Orca 看到文件夹里有改动就会重新载入，跑到一半改文件会把结果弄乱
const copy = `${W}/project`
for (const f of execFileSync('git', ['ls-files', '-zco', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' }).split('\0')) if (f && existsSync(path.join(ROOT, f))) cpSync(path.join(ROOT, f), path.join(copy, f))
// 「确认」这一段要看到期作废。平时是 10 分钟，这份副本里改成 40 秒；别的代码一字不改
if (part === '确认') { const f = path.join(copy, 'src/worker/times.ts'), a = readFileSync(f, 'utf8'), b = a.replace('confirm: 600_000', 'confirm: 40_000'); if (a === b) throw new Error('times.ts 里没找到 confirm: 600_000'); writeFileSync(f, b) }
// 「版本」这一段要几个安装包：真的 0.1.0、现在这一份、只把版本号加一的、git archive 导出的整个仓库
const pkgs = `${W}/pkgs`; mkdirSync(pkgs)
if (part === '版本') {
  const from = (to, ...what) => { mkdirSync(`${pkgs}/${to}`); execFileSync('tar', ['-x', '-C', `${pkgs}/${to}`], { input: execFileSync('git', ['archive', ...what], { cwd: ROOT, maxBuffer: 1 << 28 }) }) }
  from('0.1.0', '43f3882:dist/mail'); from('repo', 'HEAD')
  for (const x of ['now', 'next']) for (const f of ['orca-plugin.json', 'package.json', 'LICENSE', 'src', 'skills']) cpSync(path.join(ROOT, f), `${pkgs}/${x}/${f}`, { recursive: true })
  const f = `${pkgs}/next/orca-plugin.json`, a = readFileSync(f, 'utf8'); writeFileSync(f, a.replace(/("version": "\d+\.\d+\.)(\d+)"/, (_, b, n) => `${b}${Number(n) + 1}"`))
}
for (const d of ['.work', 'node_modules']) mkdirSync(path.join(copy, d), { recursive: true })
const ro = (a, b = a) => ['--ro-bind', a, b]
const box = spawn('bwrap', ['--unshare-all', '--die-with-parent', '--new-session', '--clearenv', ...ro('/usr'), ...ro('/etc'), ...[['usr/bin', '/bin'], ['usr/sbin', '/sbin'], ['usr/lib', '/lib'], ['usr/lib64', '/lib64']].flatMap(([a, b]) => ['--symlink', a, b]),
  '--dev', '/dev', '--tmpfs', '/dev/shm', '--proc', '/proc', '--tmpfs', '/run', '--tmpfs', '/tmp', '--tmpfs', '/var', '--tmpfs', '/home', '--dir', '/home/iso',
  ...ro(orcaDir(), '/tmp/orca-app'), ...ro(copy, ROOT), ...ro(path.join(ROOT, 'node_modules')), '--tmpfs', path.join(ROOT, '.work'), '--bind', out, '/out', '--bind', `${W}/net`, '/tmp/net', ...ro(`${W}/ports.json`, '/tmp/ports.json'), ...ro(pkgs, '/tmp/pkgs'),
  '--hostname', 'demo', ...['passwd', 'group', 'hostname', 'hosts'].flatMap((f) => ro(`${W}/${f}`, `/etc/${f}`)),
  ...ro(`${W}/ca.crt`, '/etc/ssl/certs/ca-certificates.crt'), ...ro(`${W}/systemctl`, '/usr/bin/systemctl'), ...ro(`${W}/xdg-open`, '/usr/bin/xdg-open'), ...ro(claude, '/tmp/claude-bin'), ...ro(process.execPath, '/tmp/node'), ...(existsSync('/opt/google/chrome') ? ro('/opt/google/chrome') : []),
  ...Object.entries({ HOME: '/home/iso', PATH: '/usr/bin:/bin', LANG: 'zh_CN.UTF-8', USER: 'iso', ORCA_USER_DATA_PATH: '/home/iso/orca', ...(process.env.SHORT && { SHORT: '1' }), KIND: process.env.KIND === 'electron' ? 'electron' : 'bun', M: '/tmp/orca-app', P: ROOT }).flatMap(([k, v]) => ['--setenv', k, v]), '--chdir', ROOT,
  'dbus-run-session', '--', '/tmp/node', 'dev/isolated/inside.mjs', part], { stdio: ['ignore', 'inherit', 'inherit'] })
const end = () => { box.kill('SIGTERM') }
process.on('SIGTERM', end).on('SIGINT', end)
const code = await new Promise((ok) => box.on('exit', (c) => ok(c ?? 1)))
await s.stop()
rmSync(W, { recursive: true, force: true })
process.exit(code)
