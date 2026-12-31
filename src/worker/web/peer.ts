// 本机连过来的是哪个系统用户。只有 Linux 查得到：/proc/net/tcp 里写着每个连接是谁开的。
// Windows 上普通用户看不到别人的启动参数；macOS 上看得到，但没有不靠外部命令的查法，所以那边不查。
import fs from 'node:fs'
import { errorCode } from '../log.ts'

const LOCAL = '127.0.0.1'
/** 127.0.0.1 在那两张表里的写法。有的程序用 IPv6 的口子连 IPv4，记在 tcp6 里。 */
const SAID = ['0100007F', '0000000000000000FFFF00000100007F']
const hex = (port: number) => port.toString(16).toUpperCase().padStart(4, '0')
/** 读表的同时别的连接在变，偶尔会漏掉一行，所以多看几遍。 */
const LOOKS = 3
/**
 * refuse 有值就不能让它登录；why 有值说明这台电脑读不了那张表，查不出来。tables 只在测试里换。
 * 浏览器总是从 127.0.0.1 连。来源写成 127.0.0.2 这种的、表里找不到的，都是有人在绕。
 */
export function ownerOf(addr: string, from: number, to: number, tables = ['/proc/net/tcp', '/proc/net/tcp6']): { uid: number | null; why?: string; refuse?: string } {
  if (addr !== LOCAL) return { uid: null, refuse: `来源是 ${addr}` }
  if (process.platform !== 'linux') return { uid: null }
  let read = 0
  let why = 'UNREADABLE'
  for (let i = 0; i < LOOKS; i++) {
    read = 0
    for (const table of tables) {
      try {
        const lines = fs.readFileSync(table, 'utf8').split('\n').slice(1)
        read++
        for (const line of lines) {
          const c = line.trim().split(/\s+/)
          if (SAID.some((x) => c[1] === `${x}:${hex(from)}`) && SAID.some((x) => c[2] === `${x}:${hex(to)}`)) return { uid: Number(c[7]) }
        }
      } catch (e) {
        if (table === tables[0]) why = errorCode(e) ?? why // 关掉了 IPv6 的电脑没有 tcp6，不要紧
      }
    }
  }
  return read > 0 ? { uid: null, refuse: '连接表里没有这一行' } : { uid: null, why }
}
