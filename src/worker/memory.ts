// 忙完一阵以后，把用完的内存还给系统。Bun 不会马上还，要催一次。Electron 没有这个办法，只还数据库那份。
import type { Store } from './store.ts'

export function giveBack(store: Pick<Store, 'run'>): void {
  store.run('PRAGMA shrink_memory')
  ;(globalThis as { Bun?: { gc(force: boolean): void } }).Bun?.gc(true)
}
/** 忙完再等一小会儿才还，连着忙的只还一次。催一次约十几毫秒，不能每件事都催。 */
export function createRest(job: () => void, wait: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  return {
    soon() { clearTimeout(timer); timer = setTimeout(job, wait) },
    stop() { clearTimeout(timer) }
  }
}
