// 安装包的内容指纹，和「内容变了、版本号就得变」这条规矩。打包（pack.mjs）和测试（tests/box/pack.test.mjs）用同一份，不靠 Orca。
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const sha = (x) => createHash('sha256').update(x).digest('hex')
/** 安装包里放哪几样。 */
export const PARTS = ['orca-plugin.json', 'package.json', 'LICENSE', 'src', 'skills']
/** 源码里要打包的（没提交的也算）和安装用的文件夹比，哪些文件不一样。只改源码没重新打包，就会在这里露出来。 */
export function unpacked(root, dist) {
  const files = (dir, all) => new Map(all.map((f) => [f, sha(readFileSync(path.join(dir, f)))]))
  const mine = files(root, execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard', '--', ...PARTS], { cwd: root, encoding: 'utf8' }).split('\0').filter((f) => f && existsSync(path.join(root, f))))
  const theirs = files(dist, listOf(dist))
  return [...new Set([...mine.keys(), ...theirs.keys()])].filter((f) => mine.get(f) !== theirs.get(f)).sort()
}
const listOf = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => !f.isDirectory()).map((f) => path.relative(dir, path.join(f.parentPath, f.name)).split(path.sep).join('/')).sort()
/** 文件夹里有哪些文件、每个文件的内容。时间和权限不算。 */
export function printOf(dir) {
  const files = listOf(dir)
  return { files: files.length, print: sha(files.map((f) => `${f}\0${sha(readFileSync(path.join(dir, f)))}\n`).join('')) }
}
/** known 是每个版本做出来时的指纹。同一个版本号只能对应一种内容；不行时返回为什么。 */
export function refuses(known, version, print) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) return `orca-plugin.json 里的版本号不对：${version}`
  const had = Object.hasOwn(known, version) ? known[version] : undefined
  if (had !== undefined && had !== print) return `内容变了，版本号还是 ${version}。先把 orca-plugin.json 的 version 升一号再打包（记着的指纹 ${had.slice(0, 16)}，现在 ${print.slice(0, 16)}）`
  const twin = Object.keys(known).find((v) => v !== version && known[v] === print)
  return twin ? `内容和 ${twin} 一模一样，不用另起一个版本号` : ''
}
