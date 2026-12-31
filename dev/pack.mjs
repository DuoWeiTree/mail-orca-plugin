// 做安装用的文件夹 dist/mail：只放运行要用的，从一个提交里取，不看工作区里没提交的改动。
// 用法：node dev/pack.mjs [提交，默认 HEAD]。来自哪个提交、哪个版本、内容的指纹，写在旁边的 dist/对应哪个提交.txt（不放进包里，免得指纹跟着变）。
// 内容和上次不一样而版本号没变，就不做，原来的 dist/mail 不动。每个版本的指纹记在 dist/版本和指纹.json。
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PARTS, printOf, refuses } from './print.mjs'

const ROOT = path.resolve(import.meta.dirname, '..'), OUT = path.join(ROOT, 'dist/mail'), NEW = path.join(ROOT, '.work/pack/mail'), KNOWN = path.join(ROOT, 'dist/版本和指纹.json')
const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim()
const stop = (why) => { console.error(`没有打包：${why}`); process.exit(1) }
const commit = git('rev-parse', process.argv[2] ?? 'HEAD')
const dirty = git('status', '--porcelain', '--', ...PARTS)
if (dirty && !process.argv[2]) stop(`这些还没提交，包里不会有，先提交：\n${dirty}`)
rmSync(NEW, { recursive: true, force: true }); mkdirSync(NEW, { recursive: true })
execFileSync('tar', ['-x', '-C', NEW], { input: execFileSync('git', ['archive', commit, ...PARTS], { cwd: ROOT, maxBuffer: 1 << 28 }) })
const { version } = JSON.parse(readFileSync(path.join(NEW, 'orca-plugin.json'), 'utf8')), known = JSON.parse(readFileSync(KNOWN, 'utf8')), { files, print } = printOf(NEW)
const why = refuses(known, version, print); if (why) stop(why)
const seen = JSON.parse(execFileSync('orca-ide', ['plugin', 'inspect', NEW, '--json'], { encoding: 'utf8' })) // 只看文件，不装
if (!seen.ok) stop(`Orca 说这个包不对 ${JSON.stringify(seen).slice(0, 800)}`)
const hash = JSON.stringify(seen).match(/"contentHash":"([0-9a-f]+)"/)?.[1] ?? '（没给）'
rmSync(OUT, { recursive: true, force: true }); renameSync(NEW, OUT)
writeFileSync(KNOWN, `${JSON.stringify({ ...known, [version]: print }, null, 2)}\n`)
writeFileSync(path.join(ROOT, 'dist/对应哪个提交.txt'), `安装用的文件夹：dist/mail\n版本：${version}\n来自提交：${commit}\n提交说明：${git('log', '-1', '--format=%s', commit)}\n提交时间：${git('log', '-1', '--format=%ci', commit)}\n文件数：${files}\nOrca 算的内容指纹：${hash}\n重新做一份：node dev/pack.mjs ${commit.slice(0, 7)}\n`)
console.log(`${OUT}：版本 ${version}，${files} 个文件，来自 ${commit.slice(0, 7)}，指纹 ${hash.slice(0, 16)}`)
