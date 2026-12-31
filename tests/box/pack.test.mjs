// 安装包：内容变了，版本号必须跟着变。只看仓库里的文件，不问正在用的 Orca。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { printOf, refuses, unpacked } from '../../dev/print.mjs'

const ROOT = path.resolve(import.meta.dirname, '../..'), DIST = path.join(ROOT, 'dist/mail'), KNOWN = 'dist/版本和指纹.json'
const known = JSON.parse(readFileSync(path.join(ROOT, KNOWN), 'utf8')), versionOf = (dir) => JSON.parse(readFileSync(path.join(dir, 'orca-plugin.json'), 'utf8')).version
const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

test('dist/mail 的内容和它的版本号对得上：记着的就是这一份', () => {
  const version = versionOf(DIST), { print, files } = printOf(DIST)
  assert.equal(known[version], print, `dist/mail 的内容变了，版本号还是 ${version}。升一号，再用 node dev/pack.mjs 重做`)
  const note = readFileSync(path.join(ROOT, 'dist/对应哪个提交.txt'), 'utf8')
  assert.match(note, new RegExp(`^版本：${version.replaceAll('.', '\\.')}$`, 'm')); assert.match(note, new RegExp(`^文件数：${files}$`, 'm'))
})
test('源码和 dist/mail 是同一份：改了源码就要重新打包', () => {
  const off = unpacked(ROOT, DIST)
  assert.deepEqual(off, [], `这 ${off.length} 个文件改了还没重新打包：升 orca-plugin.json 的版本号、提交，再 node dev/pack.mjs`)
})
test('记过的版本，指纹以后不能改', () => {
  for (const c of git('log', '--format=%H', '--', KNOWN).split('\n').filter(Boolean)) {
    const then = JSON.parse(git('show', `${c}:${KNOWN}`))
    for (const [v, print] of Object.entries(then)) assert.equal(known[v], print, `${v} 的指纹和提交 ${c.slice(0, 7)} 里的不一样`)
  }
})
test('反过来试：偷偷改了内容没升版本号，会被拦下；升了就放行', () => {
  mkdirSync(path.join(ROOT, '.work'), { recursive: true })
  const dir = mkdtempSync(path.join(ROOT, '.work/pack-test-'))
  try {
    cpSync(DIST, dir, { recursive: true }); const version = versionOf(dir), before = printOf(dir).print
    assert.equal(refuses(known, version, before), '', '没改的重做一次，可以')
    assert.deepEqual(unpacked(ROOT, dir), unpacked(ROOT, DIST))
    writeFileSync(path.join(dir, 'src/copy.ts'), `${readFileSync(path.join(dir, 'src/copy.ts'), 'utf8')}\n`)
    assert.match(refuses(known, version, printOf(dir).print), /版本号还是/); assert.equal(refuses(known, '99.0.0', printOf(dir).print), '')
    assert.ok(unpacked(ROOT, dir).includes('src/copy.ts'), '只改了一边，要说得出是哪个文件')
    writeFileSync(path.join(dir, 'src/copy.ts'), readFileSync(path.join(DIST, 'src/copy.ts'))); writeFileSync(path.join(dir, 'src/多出来的.ts'), ''); assert.match(refuses(known, version, printOf(dir).print), /版本号还是/, '多一个空文件也算变了'); assert.ok(unpacked(ROOT, dir).includes('src/多出来的.ts'))
    assert.match(refuses(known, '99.0.0', before), /一模一样/); assert.match(refuses(known, undefined, before), /版本号不对/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
