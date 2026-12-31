// 交给 bot 的信怎么写。最要紧的是分清「插件说的」和「别人写的」：任何人都能给主人写信，等于任何人都能对 bot 说话。
// 规矩只有一条：外面的人能写的字（名字、地址、主题、附件名、正文）全在竖线里面，竖线外面只有插件自己的话。
// 不用人确认就能改的字（邮箱的显示名）也不写。竖线外面每一处写的是什么，方案 21.2 有表；加一处就加一行。
import type { Mail, Person } from '../../protocol.ts'
import { joined, t, type Key } from '../../ui/lang.js'
import { failText } from '../../ui/words.js'
import { addrOf, bytes, framed, nameOf, newMark, titled, when } from '../quote.ts'

export const EACH = 1500
export const TOTAL = 20_000
/** 标题里一个名字最多几个字。各段都有上限，整行到不了 200 字，不用再截：截了会丢掉后面那条竖线。 */
const NAME = 12
/** 一次这么多封就只给清单；太早的也只列出来。 */
export const LIST_FROM = 30
const FILES = 3
const CROWDS = 5

export type Item = {
  mail: Mail
  /** 收到的邮箱的地址。不写显示名：改它不用人确认，写什么都行，会冒充插件和主人说话。 */
  box: string
  /** known 往来过；posed 地址是往来过的，但没通过核实；before 只收到过 TA 的信；first 第一次来信。 */
  tie: 'known' | 'posed' | 'before' | 'first'
  /** 太早的，只列出来。 */
  old: boolean
  again: boolean
  /** 这一次封数太多，没去取正文，只能列出来。 */
  bare?: boolean
  /** 来得太多、被压过一阵：是谁的。只用来归堆，不写出来，地址的前半段也能写成一句话。 */
  held?: string
}
const cut = (s: string, n: number) => { const c = [...s]; return c.length > n ? `${c.slice(0, n - 1).join('')}…` : s }
/** 列在清单里的，和放不下正文的，插件在前面标一句。 */
const tagOf = (tie: Item['tie']) => (tie === 'known' ? '' : t(`let.tag.${tie}`))
/** 名字一定带引号，地址一定带尖括号；里面的引号、括号都去掉了，伪造不出第二个。 */
const from = (p: Person, name: number, addr: number) => { const n = nameOf(p.name).replace(/[“”]/g, ''); return `${n ? `“${cut(n, name)}”` : ''}<${cut(addrOf(p.addr), addr)}>` }

/**
 * 标题里只有一行，两条竖线就是边界，所以只留文字、数字和常用标点，别的一律换成空格：表情、符号、制表符、看不见的字都在内。
 * 不一个个去列像竖线的符号，列不完。文字里也有长得像竖线的，只有这几个，另外去掉；生僻的古文字整批不要，汉字除外。
 */
const NOT_PLAIN = /[^\p{L}\p{N}\p{M}\x20-\x7b\x7d\x7e·•、，。：；！？（）《》「」『』【】〔〕—–…‘’“”￥€£]|\p{Default_Ignorable_Code_Point}|(?!\p{Script=Han})[\u{10000}-\u{10ffff}]/gu
const TALL = /[\u01c0-\u01c2\u02c8\u02cc\u07ca\u1175\u17f2\u17f3\u2160\u2170\u217c\u2d4f\u2d51\u3021\u3163\u4e28\ua71e\ua71f\ua7fe\uffdc]/gu
/** 哪种文字都能叠上去的符号，有的就是一竖。é 这类先合成一个字，不受影响；泰文、印地文自己的元音符号不在内。 */
const LOOSE = /(?=\p{Script=Inherited})\p{M}/gu
/** 开头的组合符会叠到前面那条竖线上，也去掉。 */
const inBars = (s: string) => s.normalize('NFC').replace(LOOSE, '').replace(NOT_PLAIN, ' ').replace(TALL, ' ').replace(/\s+/g, ' ').trim().replace(/^[\p{M}\s]+/u, '')
/** 标题里怎么叫一个人：有名字用名字；没有，或者名字就是地址，用 @ 前面那一段。 */
const calledOf = (p: Person) => {
  const clean = (s: string) => inBars(nameOf(inBars(s)).replace(/[“”]/g, ''))
  return cut((p.name === p.addr ? '' : clean(p.name)) || clean(p.addr.slice(0, Math.max(0, p.addr.lastIndexOf('@')))) || t('let.noName'), NAME)
}
/** 在 bot 的聊天里直接看得到的那一行。插件的话在前；发件人名是外人写的，全在两条竖线中间。不写邮件主题。 */
export function subjectOf(items: Item[]): string {
  const boxes = [...new Set(items.map((i) => cut(inBars(addrOf(i.box)), 60)))]
  /** 同一个地址算一个人。有一封没通过核实就标出来。 */
  const people = [...Map.groupBy(items.map((i) => i.mail), (m) => m.from.addr.toLowerCase()).values()]
  const names = people.slice(0, 2).map((some) => { const name = calledOf(some[0]!.from); return some.some((m) => m.verified === 'no') ? t('let.posed', { name }) : name })
  const to = joined(boxes.slice(0, 2)), by = joined(names)
  return t('let.title', { n: items.length, boxes: boxes.length > 2 ? t('let.boxes', { some: to, n: boxes.length }) : to, names: people.length > 2 ? t('let.people', { some: by, n: people.length }) : by })
}

/** 返回写好的信，和真的写进去了的那几封。放不下的不能算交到，要留到下一次。skill 是这一刻装没装 AI 技能：没装就不提技能，不然 bot 会去找一个不存在的东西。 */
export function bodyOf(items: Item[], skill: boolean, mark = newMark()): { text: string; listed: string[] } {
  /** 提到技能的几句，没装技能时另有一句。 */
  const say = (key: 'let.intro' | 'let.many' | 'let.old' | 'let.skip' | 'let.noRoom' | 'let.cut' | 'let.cutLong', p: Record<string, unknown> = {}) => t(skill ? key : `${key}Bare` satisfies Key, p)
  const tooMany = items.length >= LIST_FROM
  const listed = items.filter((i) => tooMany || i.old || i.bare)
  const full = items.filter((i) => !listed.includes(i))
  const intro = (n: number, crowd: Item[][]) => [
    say('let.intro', { n }), '', t('let.warn1'), t('let.warn2'),
    ...crowd.slice(0, CROWDS).map((c) => t('let.crowd', { id: c[0]!.mail.id, n: c.length }))
  ].join('\n')
  let left = TOTAL - intro(items.length, []).length - Math.max(60, t('let.crowd', { id: 'm_0123456789', n: 999 }).length + 1) * CROWDS - 200
  const out: string[] = []
  const inside: string[] = []
  if (listed.length > 0) {
    const lines: string[] = []
    const lead = (n: number) => say(tooMany || listed.some((i) => i.bare) ? 'let.many' : 'let.old', { n })
    const room = full.length > 0 ? left / 2 : left - Math.max(300, 200 + lead(999).length)
    let used = 0
    for (const { mail: m, box, tie, again } of listed) {
      // 插件说的在前，别人写的在后
      const line = `${m.id} ${when(m.at)} ${cut(addrOf(box), 60)}${tagOf(tie)}${again ? t('let.tag.again') : ''} ${from(m.from, 20, 60)}${titled(m.subject, 50)}`
      if (used + line.length + 3 > room) break
      used += line.length + 3
      lines.push(line)
      inside.push(m.id)
    }
    const rest = listed.length - lines.length
    const block = `${lead(lines.length)}\n${framed(lines.join('\n'), mark, rest > 0 ? t('let.rest', { n: rest }) : '', t('let.list'))}`
    left -= block.length
    out.push(block)
  }
  full.forEach(({ mail: m, box, tie, again }, i) => {
    inside.push(m.id)
    const share = Math.floor(left / (full.length - i))
    const head = [
      `${t('let.nth', { i: i + 1, id: m.id })}${again ? t('let.again') : ''}`,
      t('let.box', { box: cut(addrOf(box), 100), at: when(m.at) }),
      t('let.tie', { tie: t(`tie.${tie}`), verified: t(`ok.${m.verified}`) }),
      ...(m.replyTo ? [t('let.replyTo')] : []),
      ...(m.files.length > 0 ? [t('let.files', { n: m.files.length })] : []),
      ...(m.fail ? [t('let.fail', { why: failText(m.fail) })] : []),
      ...(m.hidden ? [t('let.hidden')] : []),
      ...(m.quoted ? [t('let.quoted')] : [])
    ].join('\n')
    const theirs = [
      t('let.from', { s: from(m.from, 40, 100) }),
      ...(m.replyTo ? [t('let.to', { s: from(m.replyTo, 40, 100) })] : []),
      t('let.subject', { s: titled(m.subject, 150) }),
      ...(m.files.length > 0 ? [t(m.files.length > FILES ? 'let.attachedMore' : 'let.attached', { s: m.files.slice(0, FILES).map((f) => `${titled(f.name, 60, t('let.fileNoName'))}${bytes(f.size)}`).join(t('semi')), n: m.files.length - FILES })] : [])
    ].join('\n')
    if (head.length + theirs.length + 140 > share) { // 信太多、名字又长：至少每封都露个头
      const line = `${t('let.nth', { i: i + 1, id: m.id })}${tie === 'before' ? '' : tagOf(tie)}${say('let.skip')}\n${framed(`${from(m.from, 20, 60)}${titled(m.subject, 50)}`, mark, '')}`
      left -= line.length + 2
      out.push(line)
      return
    }
    // 每行还要加竖线，先按最多的字数切，再看加完有没有超
    let n = Math.max(0, Math.min(EACH, share - head.length - theirs.length - 140))
    const shape = () => {
      const text = m.text.slice(0, n).toWellFormed()
      const whole = text.length >= m.text.length && !m.more
      return framed(`${theirs}\n${t('let.text')}\n${text || (m.text ? say('let.noRoom') : t('noText'))}`, mark, whole ? '' : say(m.more ? 'let.cutLong' : 'let.cut', { all: m.text.length, n: text.length, id: m.id }))
    }
    let block = shape()
    while (n > 0 && head.length + block.length + 2 > share) { n = Math.floor(n * 0.8) - 1; if (n < 20) n = 0; block = shape() }
    left -= head.length + block.length + 2
    out.push(`${head}\n${block}`)
  })
  const crowd = [...Map.groupBy(items.filter((i) => i.held && inside.includes(i.mail.id)), (i) => i.held).values()].filter((c) => c.length > 1)
  return { text: [intro(inside.length, crowd), ...out].join('\n\n'), listed: inside }
}
