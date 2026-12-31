// 版本号。写在界面上的是正在运行的后台那一版（后台从 orca-plugin.json 读出来，放在 state.version）。
// 界面自己这份文件是哪一版，也从同一个 orca-plugin.json 读，只用来和后台比：升级以后没重新载入的面板，两边会对不上。
import { html } from './common.js'
import { t } from './lang.js'
/** 界面自己的版本。空的是还没读到。 */
let own = ''
let told = ''
/** 面板在 Orca 里是按插件文件夹取的；网页和开发用的服务器把这个文件放在旁边。 */
const FILE = new URL(import.meta.url.startsWith('http:') ? 'orca-plugin.json' : '../../orca-plugin.json', import.meta.url).href
/** 打开时读一次，以后不再读：文件可能已经换成新的，而跑着的还是旧的。 @param {() => void} done @param {(what: string, e: unknown) => void} report */
export async function readOwn(done, report) {
  try { own = String((await import(FILE, { with: { type: 'json' } })).default.version ?? '') } catch (e) { report('读不到界面自己的版本，没法和后台比', e); return }
  done()
}
/** 界面上的那一段。name 是前面要带的插件名：旁边放的不是插件名时才要，不然会被当成人名、邮箱名的一部分。 @param {string | undefined} v @param {string} [name] */
export const ver = (v, name = '') => html`<span class="ver">${name ? `${name} ` : ''}v${v || '?'}</span>`
/** 和后台不是同一版时要说的一句，一样时是 null。what 是面板还是这个网页；stale 是界面旧了，重新载入就好。 @param {string | undefined} v @param {'ver.panel' | 'ver.page'} what @returns {{ text: string, stale: boolean } | null} */
export function mismatch(v, what) {
  if (!own || !v || own === v) return null
  const n = (/** @type {string} */ s) => s.split('.').reduce((a, x) => a * 1000 + (Number(x) || 0), 0)
  return n(own) > n(v) ? { text: t('ver.newer', { what: t(what), own, v }), stale: false } : { text: t('ver.older', { what: t(what), own }), stale: true }
}
/** 告诉后台两边各是哪一版，由它记日志。同样的只说一次，没送到的下次再说。
 * @param {'panel' | 'settings'} where @param {string | undefined} v @param {(name: 'ui.version', input: { where: 'panel' | 'settings'; version: string }) => Promise<object>} call */
export async function tellVersion(where, v, call) {
  const now = `${v}|${own}`; if (!own || told === now) return
  told = now; if ('fail' in await call('ui.version', { where, version: own })) told = ''
}
