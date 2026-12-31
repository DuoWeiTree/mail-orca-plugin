// 把插件自带的技能放到 AI 工具共用的技能文件夹里，停的时候收走。只动自己放的，别人的一律不碰。
// 默认不放：社区目录不许插件自己往别的 AI 工具的文件夹里写。人在设置里点过「安装」，或者 ai-skill.json 里写着 {"install": true}，才放。
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { SkillView } from '../../protocol.ts'
import { describeError, errorCode, type Log } from '../log.ts'

export const SKILL = 'orca-mail'
/** 复制出来的那份里放一张清单，靠它认出是自己的，也靠它知道该删哪些文件。 */
const MARK = '.orca-mail-copy.json'
/** 记录里这样开头的，是自己建的上层文件夹。 */
const MADE = 'made:'

type Found = { kind: 'none' } | { kind: 'link'; target: string } | { kind: 'copy'; id: string; files: string[] } | { kind: 'other' }

/** Windows 的目录联接读回来可能带前缀和末尾的斜杠，大小写也不可靠。 */
const same = (a: string, b: string) => {
  const tidy = (p: string) => { const full = path.resolve(p.replace(/^\\\\\?\\/, '')); return process.platform === 'win32' ? full.toLowerCase() : full }
  return tidy(a) === tidy(b)
}

function look(at: string): Found {
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(at)
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return { kind: 'none' }
    throw e
  }
  if (stat.isSymbolicLink()) return { kind: 'link', target: path.resolve(path.dirname(at), fs.readlinkSync(at)) }
  if (!stat.isDirectory()) return { kind: 'other' }
  try {
    const mark = JSON.parse(fs.readFileSync(path.join(at, MARK), 'utf8')) as { id: string; files: string[] }
    return { kind: 'copy', id: mark.id, files: mark.files }
  } catch {
    return { kind: 'other' } // 没有清单或读不懂，就不是我们的；调用方会记下来
  }
}

/** 删掉复制出来的文件，再删空了的文件夹。有别人放进来的东西就留着，返回 false。 */
function removeCopy(at: string, files: string[]): boolean {
  const inside = [...files, MARK].filter((f) => !path.isAbsolute(f) && !f.split(/[\\/]/).includes('..'))
  for (const f of inside) fs.rmSync(path.join(at, f), { force: true })
  const folders = new Set(['.'])
  for (const f of inside) for (let d = path.dirname(f); d !== '.'; d = path.dirname(d)) folders.add(d)
  let clean = true
  for (const d of [...folders].sort((a, b) => b.length - a.length)) {
    try {
      fs.rmdirSync(path.join(at, d))
    } catch (e) {
      if (!['ENOTEMPTY', 'EEXIST'].includes(errorCode(e) ?? '')) throw e
      clean = false
    }
  }
  return clean
}

/** 谁要装、要收走的，写进日志。 */
export type SkillBy = '人点的' | 'ai-skill.json' | '没有打开过，收走旧版自动放的' | '插件停下'
export type Skill = ReturnType<typeof createSkill>

export function createSkill(o: { source: string; home: string; /** 人的选择：{"install": true} 或 false。没有这个文件就是没装。安装工具可以预先写好。 */ choice: string; /** 记着自己在哪里放过什么，异常退出后靠它认领。 */ record: string; log: Log; symlink?: typeof fs.symlinkSync }) {
  const { source, log } = o
  const symlink = o.symlink ?? fs.symlinkSync
  const AGENTS = path.join(o.home, '.agents', 'skills', SKILL), CLAUDE = path.join(o.home, '.claude', 'skills', SKILL)
  /** 没装 Claude 的电脑不替人建 ~/.claude。 */
  const spots = () => (fs.existsSync(path.join(o.home, '.claude')) ? [AGENTS, CLAUDE] : [AGENTS])
  const brief = (at: string) => `~${path.sep}${path.relative(o.home, at)}`

  const save = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(`${file}.new`, text, { mode: 0o600 })
    fs.renameSync(`${file}.new`, file)
  }
  const readRecord = (): Record<string, string> => {
    try {
      return JSON.parse(fs.readFileSync(o.record, 'utf8')) as Record<string, string>
    } catch (e) {
      if (errorCode(e) !== 'ENOENT') log.warn('skill.record_unreadable', { file: o.record, error: describeError(e) })
      return {}
    }
  }
  const remember = (at: string, what: string | null) => {
    const all = readRecord()
    if (what === null) delete all[at]
    else all[at] = what
    save(o.record, JSON.stringify(all))
  }
  /** null 是没有选过。写坏了也当没选过，不猜。这个文件的名字、内容和读法，三个插件一样（照共享空间的）。 */
  const readChoice = (): boolean | null => {
    try {
      // Windows 上的工具写文件常在最前面多一个看不见的标记
      const { install } = JSON.parse(fs.readFileSync(o.choice, 'utf8').replace(/^\uFEFF/, '')) as { install?: unknown }
      if (typeof install === 'boolean') return install
      log.warn('skill.choice_unreadable', { file: o.choice, because: 'install 不是 true 或 false', then: '当没选过，不装' })
    } catch (e) {
      if (errorCode(e) === 'ENOENT') return null
      log.warn('skill.choice_unreadable', { file: o.choice, code: errorCode(e), error: describeError(e), then: '当没选过，不装' })
    }
    return null
  }
  /** 选择存不下就抛出去，什么都不动。 */
  const choose = (install: boolean) => {
    try { save(o.choice, `{"install": ${install}}\n`) } catch (e) { log.error('skill.choice_unsaved', { by: '人点的', install, file: o.choice, code: errorCode(e), error: describeError(e), then: '没有动技能文件夹' }); throw e }
    choice = install
  }

  let stopped = false
  let choice: boolean | null = null
  /** 位置 → 自己放的是什么：链接记目标，复制记编号。 */
  const hung = new Map<string, string>()
  /** 位置 → 上一次没做成的原因。 */
  const wrong = new Map<string, string>()

  /** 上层文件夹没有就建，并记下是自己建的，收走时空了就一起删。 */
  const makeRoot = (root: string) => {
    const made: string[] = []
    for (let d = root; !fs.existsSync(d) && d !== path.dirname(d); d = path.dirname(d)) made.push(d)
    for (const d of made) remember(MADE + d, 'folder')
    fs.mkdirSync(root, { recursive: true })
  }
  const dropRoots = () => {
    const mine = Object.keys(readRecord()).filter((k) => k.startsWith(MADE)).map((k) => k.slice(MADE.length)).sort((a, b) => b.length - a.length)
    for (const d of mine) {
      try {
        fs.rmdirSync(d)
        log.info('skill.folder_removed', { at: d })
      } catch (e) {
        const code = errorCode(e) ?? ''
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(code)) { log.warn('skill.folder_left', { at: d, code, error: describeError(e) }); continue }
      }
      remember(MADE + d, null) // 别人往里放了东西，就不再算自己的
    }
  }

  const place = (at: string): 'link' | 'copy' => {
    remember(at, source) // 先记再建：建完没来得及记就退出的话，下次会认不出来
    try {
      symlink(source, at, 'junction') // Windows 上是目录联接，不需要管理员；其他系统忽略这个参数
      hung.set(at, source)
      return 'link'
    } catch (e) {
      if (errorCode(e) === 'EEXIST') throw e
      log.warn('skill.link_refused', { at, code: errorCode(e), error: describeError(e), then: '改成复制一份' })
    }
    const id = `copy:${randomBytes(8).toString('hex')}`
    const files = fs.readdirSync(source, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(source, path.join(f.parentPath, f.name)))
    remember(at, id)
    fs.mkdirSync(at)
    fs.writeFileSync(path.join(at, MARK), JSON.stringify({ id, files }))
    hung.set(at, id)
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(at, f)), { recursive: true })
      fs.copyFileSync(path.join(source, f), path.join(at, f))
    }
    return 'copy'
  }

  /** 照选择放上去。哪一处失败只记那一处，不影响别的。 */
  const put = (by: SkillBy) => {
    const started = Date.now()
    wrong.clear()
    if (!fs.existsSync(path.join(source, 'SKILL.md'))) {
      log.error('skill.source_missing', { source, code: 'MAIL_SKILL_MISSING', by })
      for (const at of spots()) wrong.set(at, 'MAIL_SKILL_MISSING')
      return
    }
    const known = readRecord()
    for (const at of spots()) {
      try {
        makeRoot(path.dirname(at))
        const found = look(at)
        if (found.kind === 'link' && same(found.target, source)) {
          remember(at, source)
          hung.set(at, source)
          log.info('skill.already', { at, by })
          continue
        }
        const stale = (found.kind === 'link' && known[at] !== undefined && same(found.target, known[at])) || (found.kind === 'copy' && found.id === known[at])
        if (found.kind !== 'none' && !stale) {
          wrong.set(at, 'MAIL_SKILL_TAKEN')
          log.warn('skill.skipped', { at, by, code: 'MAIL_SKILL_TAKEN', found: found.kind, ...(found.kind === 'link' ? { target: found.target } : {}) })
          continue
        }
        if (found.kind === 'link') fs.unlinkSync(at)
        if (found.kind === 'copy' && !removeCopy(at, found.files)) {
          wrong.set(at, 'MAIL_SKILL_NOT_EMPTY')
          log.warn('skill.left', { at, by, code: 'MAIL_SKILL_NOT_EMPTY' })
          continue
        }
        const how = place(at)
        log.info(stale ? 'skill.replaced' : 'skill.hung', { at, by, how, source, ...(found.kind === 'link' ? { was: found.target } : {}) })
      } catch (e) {
        wrong.set(at, errorCode(e) ?? 'UNKNOWN')
        log.error('skill.hang_failed', { at, by, code: errorCode(e), error: describeError(e) })
      }
    }
    log[wrong.size > 0 ? 'warn' : 'info']('skill.install_done', { by, ok: wrong.size === 0, put: [...hung.keys()], failed: Object.fromEntries(wrong), ms: Date.now() - started })
  }

  /** 收走 some 里自己放的。值是自己放的是什么，对不上就是别人的，不动。 */
  const take = (some: Map<string, string[]>, by: SkillBy) => {
    const started = Date.now(), gone: string[] = []
    wrong.clear()
    for (const [at, whats] of some) {
      try {
        const now = look(at)
        const mine = (now.kind === 'link' && whats.some((x) => same(now.target, x))) || (now.kind === 'copy' && whats.includes(now.id))
        if (now.kind === 'none') log.info('skill.gone', { at, by })
        else if (!mine) log.warn('skill.left', { at, by, code: 'MAIL_SKILL_TAKEN', found: now.kind })
        else if (now.kind === 'copy' && !removeCopy(at, now.files)) { wrong.set(at, 'MAIL_SKILL_NOT_EMPTY'); log.warn('skill.left', { at, by, code: 'MAIL_SKILL_NOT_EMPTY' }) }
        else { if (now.kind === 'link') fs.unlinkSync(at); gone.push(at); log.info('skill.unhung', { at, by, how: now.kind }) }
        if (now.kind === 'none' || mine) remember(at, null)
        hung.delete(at)
      } catch (e) {
        wrong.set(at, errorCode(e) ?? 'UNKNOWN')
        log.error('skill.unhang_failed', { at, by, code: errorCode(e), error: describeError(e) })
      }
    }
    try { dropRoots() } catch (e) { log.error('skill.folder_left', { by, code: errorCode(e), error: describeError(e) }) }
    if (some.size > 0 || by === '人点的') log[wrong.size > 0 ? 'warn' : 'info']('skill.remove_done', { by, ok: wrong.size === 0, removed: gone, failed: Object.fromEntries(wrong), ms: Date.now() - started })
  }
  /** 记录里有的，加上正挂着的：上次没来得及收的也在里面。 */
  const mineAll = () => new Map([...Object.entries(readRecord()).filter(([k]) => !k.startsWith(MADE)), ...hung].map(([at, what]) => [at, [what, source]]))

  return {
    /** 启动时：选过装就放上；没选过、选了不装的，什么都不放，只收走以前留下的。 */
    start: () => {
      choice = readChoice()
      log.info('skill.choice', { install: choice, file: o.choice })
      if (choice === true) put('ai-skill.json')
      else take(mineAll(), choice === null ? '没有打开过，收走旧版自动放的' : 'ai-skill.json')
    },
    /** 人在界面上点的。选择先存好再动手，存不下就什么都不做。 */
    set: (install: boolean) => {
      if (stopped) { log.warn('skill.set_after_stop', { by: '人点的', install, then: '正在停下，没有动：再放就没人收了' }); return }
      choose(install)
      if (install) put('人点的')
      else take(mineAll(), '人点的')
    },
    /** 人关掉了轻提示：记成不装，以后不再提。 */
    decline: () => { if (choice !== null) return; choose(false); log.info('skill.hint_off', { by: '人点的', file: o.choice }) },
    /** 插件停下：收走这次放的，选择留着，下次启动照旧。 */
    stop: () => { stopped = true; take(new Map([...hung].map(([at, what]) => [at, [what]])), '插件停下') },
    chosen: () => choice,
    /** 该放的几处现在都在。不知道 bot 用的是哪一处，少一处就算没装。人可能自己删了，所以看一眼文件。 */
    ready: () => spots().every((at) => hung.has(at) && fs.existsSync(path.join(at, 'SKILL.md'))),
    view: (): Omit<SkillView, 'hint'> => ({ install: choice === true, places: [...new Set([...spots(), ...wrong.keys()])].map((at) => ({ at: brief(at), in: hung.has(at), code: wrong.get(at) ?? null })) })
  }
}
