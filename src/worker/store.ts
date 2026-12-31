// 本机库 ~/.mail-orca/mail.db：信头、摘要、正文缓存、草稿、发送记录。服务器才是准的，这里坏了可以重取；草稿除外。
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import type { Broken, MailFile, Person } from '../protocol.ts'
import { MailError } from './fail.ts'
import { describeError, type Log } from './log.ts'
import { both } from '../ui/lang.js'

type Value = string | number | null
export type FolderRow = { account: string; path: string; use: string; validity: string; last: number; modseq: string; ready: number }
/** 要显示的文字在信的哪一段、怎么编码的。 */
export type TextPart = { part: string; html: boolean; charset: string; encoding: string; size: number }
export type MailRow = {
  id: string; account: string; folder: string; use: string; validity: string; uid: number
  msgid: string; replies: string; refs: string; conv: string; kind: 'person' | 'list'; who: string; whoAddr: string
  out: number; dup: number; fromName: string; fromAddr: string; replyTo: string; tos: string; ccs: string
  subject: string; at: number; unread: number; snippet: string; part: string; html: number; files: string; size: number; verified: string; got: number
  /** 过滤要看的几个信头，见 handoff/filter.ts。 */
  signs: string
}
export type BodyRow = { mail: string; text: string; quoted: string | null; hidden: number; more: number; used: number }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS folder(account TEXT, path TEXT, use TEXT, validity TEXT, last INTEGER, modseq TEXT, ready INTEGER, PRIMARY KEY(account, path)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS mail(id TEXT PRIMARY KEY, account TEXT, folder TEXT, use TEXT, validity TEXT, uid INTEGER,
  msgid TEXT, replies TEXT, refs TEXT, conv TEXT, kind TEXT, who TEXT, whoAddr TEXT,
  out INTEGER, dup INTEGER, fromName TEXT, fromAddr TEXT, replyTo TEXT, tos TEXT, ccs TEXT,
  subject TEXT, at INTEGER, unread INTEGER, snippet TEXT, part TEXT, html INTEGER, files TEXT, size INTEGER, verified TEXT, got INTEGER,
  UNIQUE(account, folder, validity, uid));
CREATE INDEX IF NOT EXISTS mail_conv ON mail(conv, at);
CREATE INDEX IF NOT EXISTS mail_msgid ON mail(account, msgid);
CREATE TABLE IF NOT EXISTS body(mail TEXT PRIMARY KEY, text TEXT, quoted TEXT, hidden INTEGER, more INTEGER, used INTEGER);
CREATE TABLE IF NOT EXISTS draft(id TEXT PRIMARY KEY, account TEXT, ai TEXT, touched INTEGER, replyTo TEXT, conv TEXT, tos TEXT, ccs TEXT, bccs TEXT, subject TEXT, text TEXT, files TEXT, at INTEGER,
  msgid TEXT, irt TEXT, refs TEXT, phase TEXT, stage TEXT, fail TEXT, rejected TEXT);
CREATE TABLE IF NOT EXISTS sent(draft TEXT PRIMARY KEY, account TEXT, at INTEGER, msgid TEXT, tos TEXT, subject TEXT, rejected TEXT, copy TEXT, tries INTEGER, bccs TEXT);
CREATE TABLE IF NOT EXISTS watch(account TEXT PRIMARY KEY, validity TEXT, uid INTEGER, since INTEGER) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS gate(mail TEXT PRIMARY KEY, account TEXT, msgid TEXT, name TEXT, addr TEXT, subject TEXT, at INTEGER, state TEXT, why TEXT, detail TEXT, since INTEGER, passed INTEGER, held INTEGER, again INTEGER, batch TEXT, who TEXT DEFAULT '', known INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS missing(account TEXT, folder TEXT, validity TEXT, uid INTEGER, since INTEGER, tries INTEGER, tried INTEGER, late INTEGER, PRIMARY KEY(account, folder, uid)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS gate_state ON gate(state, at);
CREATE TABLE IF NOT EXISTS batch(id TEXT PRIMARY KEY, bot TEXT, at INTEGER, state TEXT, request TEXT, answered INTEGER, count INTEGER);
CREATE TABLE IF NOT EXISTS trash(id TEXT PRIMARY KEY, main TEXT, account TEXT, state TEXT, folder TEXT, use TEXT, validity TEXT, uid INTEGER, box TEXT, boxValidity TEXT, boxUid INTEGER, mark INTEGER,
  msgid TEXT, fromName TEXT, fromAddr TEXT, tos TEXT, subject TEXT, snippet TEXT, at INTEGER, size INTEGER, waited INTEGER, done INTEGER);
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID;
`
const VERSION = 1
export const idOf = (kind: 'm' | 'c', ...parts: (string | number)[]) => `${kind}_${createHash('sha1').update(parts.join('\0')).digest('hex').slice(0, 10)}`
export const people = (json: string) => JSON.parse(json) as Person[]
export const filesOf = (json: string) => JSON.parse(json) as MailFile[]

/** 坏过、换了新的那些文件，留着没删，看名字就知道是什么时候坏的。 */
export function brokenFiles(dir: string, days = 7): Broken[] {
  return fs.readdirSync(dir).flatMap((file): Broken[] => {
    const m = /^(mail\.db|config)\.broken-(\d+)(\.json)?$/.exec(file)
    return m && Date.now() - Number(m[2]) < days * 86_400_000 ? [{ what: m[1] === 'config' ? 'config' : 'store', file, at: Number(m[2]) }] : []
  })
}

export type Store = ReturnType<typeof openStore>
/** 文件真的坏了（SQLITE_CORRUPT 11、SQLITE_NOTADB 26）。被占用、没权限、硬盘满都不算。 */
const isBroken = (e: unknown) => [11, 26].includes((e as { errcode?: number }).errcode ?? 0) || /malformed|not a database/i.test(e instanceof Error ? e.message : '')

export function openStore({ dir, log, wait = 3_000 }: { dir: string; log: Log; wait?: number }) {
  const file = path.join(dir, 'mail.db')
  const open = () => {
    const db = new DatabaseSync(file)
    try {
      db.exec(`PRAGMA busy_timeout=${wait}`) // 别的进程正占着：等一会儿，不是坏了
      db.exec('PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-2000; PRAGMA journal_size_limit=4194304')
      const { user_version: had } = db.prepare('PRAGMA user_version').get() as { user_version: number }
      if (had !== 0 && had !== VERSION) throw Object.assign(new Error(`库的版本是 ${had}，这个插件只认识 ${VERSION}`), { code: 'DB_VERSION' })
      db.exec(SCHEMA)
      if (!db.prepare(`SELECT 1 FROM pragma_table_info('mail') WHERE name='signs'`).get()) db.exec(`ALTER TABLE mail ADD COLUMN signs TEXT DEFAULT ''; UPDATE mail SET out=0, dup=0 WHERE use<>'sent'`) // 第 6 步以前建的库没有这一列
      if (!db.prepare(`SELECT 1 FROM pragma_table_info('gate') WHERE name='who'`).get()) db.exec(`ALTER TABLE gate ADD COLUMN who TEXT DEFAULT ''; ALTER TABLE gate ADD COLUMN known INTEGER DEFAULT 0;
        UPDATE gate SET who=CASE WHEN instr(addr,'+')>0 AND instr(addr,'@')>instr(addr,'+') THEN substr(addr,1,instr(addr,'+')-1)||substr(addr,instr(addr,'@')) ELSE addr END`)
      db.exec('CREATE INDEX IF NOT EXISTS gate_who ON gate(who, state)')
      if (had !== VERSION) db.exec(`PRAGMA user_version=${VERSION}`)
      return db
    } catch (e) {
      db.close()
      throw e
    }
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!fs.existsSync(file)) fs.closeSync(fs.openSync(file, 'a', 0o600)) // 先建好再打开：不然别人也读得到
  let db: DatabaseSync
  try {
    db = open()
  } catch (e) {
    if (!isBroken(e)) {
      log.error('store.open_failed', { file, error: describeError(e), then: '不动它，这次启动不了' })
      throw Object.assign(new Error(/locked|busy/i.test(String(e)) ? both('store.busy') : both('store.open', { why: e instanceof Error ? e.message : String(e) }), { cause: e }), { code: 'STORE_OPEN' })
    }
    // 坏了的留着不删（里面可能有草稿），换一个新的，信可以重取。面板会提示
    const kept = `${file}.broken-${Date.now()}`
    log.error('store.broken', { file, kept, error: describeError(e) })
    for (const tail of ['', '-wal', '-shm']) if (fs.existsSync(file + tail)) fs.renameSync(file + tail, kept + tail)
    fs.closeSync(fs.openSync(file, 'a', 0o600))
    db = open()
  }
  let cache = new Map<string, StatementSync>()
  const q = (sql: string) => { let s = cache.get(sql); if (!s) cache.set(sql, (s = db.prepare(sql))); return s }
  const all = <T>(sql: string, ...v: Value[]) => q(sql).all(...v) as T[]
  const get = <T>(sql: string, ...v: Value[]) => (q(sql).get(...v) ?? null) as T | null
  const run = (sql: string, ...v: Value[]) => Number(q(sql).run(...v).changes)
  let deep = 0
  const together = <T>(job: () => T): T => {
    if (deep > 0) return job()
    db.exec('BEGIN IMMEDIATE')
    deep++
    try { const r = job(); db.exec('COMMIT'); return r } catch (e) { db.exec('ROLLBACK'); throw e } finally { deep-- }
  }

  const COLUMNS = ['id', 'account', 'folder', 'use', 'validity', 'uid', 'msgid', 'replies', 'refs', 'conv', 'kind', 'who', 'whoAddr', 'out', 'dup', 'fromName', 'fromAddr', 'replyTo', 'tos', 'ccs', 'subject', 'at', 'unread', 'snippet', 'part', 'html', 'files', 'size', 'verified', 'got', 'signs'] as const
  const PUT = `INSERT OR REPLACE INTO mail(${COLUMNS.join(',')}) VALUES(${COLUMNS.map(() => '?').join(',')})`
  /** 「已发送」里同一封可能有两份（服务器存一份、我们又存一份），只显示一份。收件箱里的不参与：编号谁都能抄，不能让外面来的顶替真正发出的。 */
  const dedupe = (account: string, msgid: string) => {
    if (!msgid) return
    const same = all<{ id: string; dup: number }>(`SELECT id, dup FROM mail WHERE account=? AND msgid=? AND out=1 ORDER BY uid`, account, msgid)
    same.forEach((m, i) => { const dup = i === 0 ? 0 : 1; if (m.dup !== dup) run('UPDATE mail SET dup=? WHERE id=?', dup, m.id) })
  }
  const forget = (ids: string[]) => together(() => {
    for (const id of ids) {
      const m = get<{ account: string; msgid: string; out: number }>('SELECT account, msgid, out FROM mail WHERE id=?', id)
      run('DELETE FROM mail WHERE id=?', id)
      run('DELETE FROM body WHERE mail=?', id)
      if (m?.out) dedupe(m.account, m.msgid)
    }
    return ids.length
  })

  /** 删掉了的邮箱。正在收的那一次可能还有信没写完，不能再写进来。 */
  const gone = new Set<string>()
  const must = (account: string) => { if (gone.has(account)) throw new MailError('not-found', 'ACCOUNT', '这个邮箱已经删掉了') }

  return {
    all, get, run, together, forget, must,
    /** 从现在起不收这几个邮箱的东西。清库之前先调它。 */
    retire(accounts: string[]) { for (const a of accounts) gone.add(a) },
    size: () => (get<{ s: number }>('SELECT (SELECT page_count FROM pragma_page_count) * (SELECT page_size FROM pragma_page_size) s')?.s ?? 0),
    put(rows: MailRow[]) {
      for (const r of rows) must(r.account)
      together(() => { for (const r of rows) { q(PUT).run(...COLUMNS.map((c) => r[c])); if (r.out) dedupe(r.account, r.msgid) } })
    },
    mail: (id: string) => get<MailRow>('SELECT * FROM mail WHERE id=?', id),
    folder: (account: string, at: string) => get<FolderRow>('SELECT * FROM folder WHERE account=? AND path=?', account, at),
    folderFor: (account: string, use: string) => get<FolderRow>('SELECT * FROM folder WHERE account=? AND use=?', account, use),
    putFolder: (f: FolderRow) => { must(f.account); return run('INSERT OR REPLACE INTO folder VALUES(?,?,?,?,?,?,?)', f.account, f.path, f.use, f.validity, f.last, f.modseq, f.ready) },
    dropFolder: (account: string, at: string) => together(() => {
      forget(all<{ id: string }>('SELECT id FROM mail WHERE account=? AND folder=?', account, at).map((m) => m.id))
      run('DELETE FROM folder WHERE account=? AND path=?', account, at)
      run('DELETE FROM missing WHERE account=? AND folder=?', account, at)
    }),
    body: (id: string) => get<BodyRow>('SELECT * FROM body WHERE mail=?', id),
    /** 信已经不在了就不存：取正文的工夫里可能删了邮箱。 */
    putBody: (b: BodyRow) => run('INSERT OR REPLACE INTO body SELECT ?1,?2,?3,?4,?5,?6 WHERE EXISTS(SELECT 1 FROM mail WHERE id=?1)', b.mail, b.text, b.quoted, b.hidden, b.more, b.used),
    dropAccount: (account: string) => together(() => {
      run('DELETE FROM body WHERE mail IN (SELECT id FROM mail WHERE account=?)', account)
      for (const t of ['mail', 'folder', 'draft', 'sent', 'gate', 'watch', 'trash', 'missing']) run(`DELETE FROM ${t} WHERE account=?`, account)
    }),
    /** 几样零散的要记住的：聊天的编号（0.1.0 还有「邮件」终端的编号）。 */
    note: (k: string) => get<{ v: string }>('SELECT v FROM kv WHERE k=?', k)?.v ?? null,
    putNote: (k: string, v: string | null) => (v === null ? run('DELETE FROM kv WHERE k=?', k) : run('INSERT OR REPLACE INTO kv VALUES(?,?)', k, v)),
    /** 把删掉的地方还给硬盘。 */
    shrink: () => { db.exec('PRAGMA incremental_vacuum') },
    wipe() {
      cache = new Map()
      db.close()
      for (const tail of ['', '-wal', '-shm']) fs.rmSync(file + tail, { force: true })
      for (const f of fs.readdirSync(dir)) if (f.startsWith('mail.db.broken-')) fs.rmSync(path.join(dir, f), { force: true }) // 以前坏掉留着的，里面也有信
      fs.closeSync(fs.openSync(file, 'a', 0o600))
      db = open()
    },
    close() { cache = new Map(); db.close() }
  }
}
