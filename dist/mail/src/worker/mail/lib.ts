// 打包好的邮件库，用到时才载入：不收信的时候省下约 16 MB。类型只写用到的那些。
import type { EventEmitter } from 'node:events'
import type { Readable, Writable } from 'node:stream'
import type { Socket } from 'node:net'

export type Address = { name?: string; address?: string }
export type Structure = { part?: string; type: string; parameters?: Record<string, string>; encoding?: string; size?: number; disposition?: string; dispositionParameters?: Record<string, string>; id?: string; childNodes?: Structure[] }
export type Fetched = {
  uid: number
  flags?: Set<string>
  size?: number
  internalDate?: Date | string
  envelope?: { date?: Date; subject?: string; messageId?: string; inReplyTo?: string; from?: Address[]; sender?: Address[]; replyTo?: Address[]; to?: Address[]; cc?: Address[] }
  bodyStructure?: Structure
  headers?: Buffer
  bodyParts?: Map<string, Buffer | null>
}
export type Folder = { path: string; name: string; specialUse?: string; flags: Set<string> }
export type Opened = { path: string; exists: number; uidValidity: bigint; uidNext: number; highestModseq?: bigint; readOnly?: boolean }
export type Imap = EventEmitter & {
  usable: boolean
  /** 我们自己要断开的，日志里不算「断了」。 */
  leaving?: boolean
  capabilities: Map<string, boolean | number>
  mailbox: Opened | false
  connect(): Promise<void>
  logout(): Promise<void>
  close(): void
  list(): Promise<Folder[]>
  /** 挂着等通知。任何别的命令都会让它结束；服务器不支持时，库自己隔两分钟问一次。 */
  idle(): Promise<unknown>
  noop(): Promise<void>
  mailboxOpen(path: string, o?: { readOnly?: boolean }): Promise<Opened>
  fetch(range: string | number[], query: Record<string, unknown>, o?: { uid?: boolean; changedSince?: bigint }): AsyncIterable<Fetched>
  search(query: Record<string, unknown>, o?: { uid?: boolean }): Promise<number[] | false>
  messageFlagsAdd(range: string, flags: string[], o?: { uid?: boolean }): Promise<boolean>
  messageFlagsRemove(range: string, flags: string[], o?: { uid?: boolean }): Promise<boolean>
  /** uidMap 是原来的编号对应到新文件夹里的编号，有的服务器不给。 */
  messageMove(range: string, to: string, o?: { uid?: boolean }): Promise<{ uidValidity?: bigint; uidMap?: Map<number, number> } | false>
  status(path: string, query: Record<string, boolean>): Promise<{ uidNext?: number; uidValidity?: bigint } | false>
  append(path: string, content: Buffer, flags: string[]): Promise<unknown>
  // 下面几个库里标成内部使用，边读边传存信时要用（append.ts）
  exec(command: string, attributes: unknown[], o?: { onPlusTag?: () => Promise<void> }): Promise<{ response: { command?: string }; next(): void }>
  commandParts: unknown[]
  writeSocket: Writable
}
export type SendInfo = { accepted: string[]; rejected: string[]; response: string }
export type Smtp = EventEmitter & {
  connect(done: (e?: Error) => void): void
  login(auth: { user: string; pass: string }, done: (e?: Error | null) => void): void
  send(envelope: { from: string; to: string[]; size?: number }, message: Readable, done: (e: Error | null, info?: SendInfo) => void): void
  quit(): void
  close(): void
}
export type Composer = { compile(): { createReadStream(): Readable } }
export type MailLib = {
  ImapFlow: new (o: Record<string, unknown>) => Imap
  SMTPConnection: new (o: Record<string, unknown>) => Smtp
  MailComposer: new (o: Record<string, unknown>) => Composer
  httpProxyClient(proxy: string, port: number, host: string, tls: { timeout: number }, done: (e: Error | null, socket?: Socket) => void): void
}

let loading: Promise<MailLib> | undefined
export const mailLib = (): Promise<MailLib> => (loading ??= import(new URL('../../vendor/mail.mjs', import.meta.url).href) as Promise<MailLib>)
