// 把一封信存进服务器的文件夹，边读硬盘边传。库自带的 append 要整封放进内存：20 MB 附件时峰值 166 MB。
import type { Readable } from 'node:stream'
import { MailError } from '../fail.ts'
import type { Imap } from './lib.ts'

/**
 * size 必须和 body 实际给的字节数一致，差一个字节服务器就会等下去或者把后面的当命令。
 * 服务器说「继续」时由我们自己写内容。
 */
export async function appendStream(x: Imap, folder: string, flags: string[], size: number, body: () => Readable): Promise<void> {
  let wrote = 0
  const send = async () => {
    x.commandParts = [] // 占位的那一块不发
    const out = x.writeSocket
    for await (const chunk of body() as AsyncIterable<Buffer>) {
      wrote += chunk.length
      if (wrote > size) throw new MailError('local', 'APPEND_SIZE', '信的长度和说好的不一样')
      if (!out.write(chunk)) await new Promise<void>((ok, no) => {
        const drained = () => { x.off('close', closed); ok() }
        const closed = () => { out.off('drain', drained); no(new MailError('network', 'ECONNRESET', '传到一半连接断了')) }
        out.once('drain', drained)
        x.once('close', closed)
      })
    }
    if (wrote !== size) throw new MailError('local', 'APPEND_SIZE', '信的长度和说好的不一样')
    out.write('\r\n')
  }
  let bad: unknown
  // 命令、文件夹名的编码、大小上限都由库的 append 处理，只把「写内容」换成我们的。
  // 占位的这块内存只用来告诉库长度，从头到尾不写也不读，系统不会真的分给我们。
  const placeholder = Buffer.allocUnsafeSlow(size)
  const exec = x.exec
  x.exec = (command, attributes, o) => exec.call(x, command, attributes, command !== 'APPEND' ? o : {
    ...o, onPlusTag: async () => { try { await send() } catch (e) { bad = e; x.close() } } // 传到一半停下，这条连接就不能再用了
  })
  try {
    if (!(await x.append(folder, placeholder, flags))) throw new MailError('server', 'APPEND', '服务器没有收下')
  } catch (e) {
    throw bad ?? e
  } finally {
    x.exec = exec
  }
  if (bad) throw bad
}
