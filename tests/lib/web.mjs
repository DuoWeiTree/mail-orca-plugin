// 本机网页的测试共用的：直接发 HTTP，不经过浏览器。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'

/** fetch 不让自己写 Host，所以用底下这一层。 */
export const ask = (url, { method = 'GET', headers = {}, body, host } = {}) => new Promise((ok, no) => {
  const u = new URL(url), r = http.request({ host: u.hostname, port: u.port, path: u.pathname, method, headers: { ...(host && { host }), ...headers } }, (res) => { let text = ''; res.on('data', (x) => { text += x }); res.on('end', () => { let v; try { v = JSON.parse(text) } catch { v = text } ok({ status: res.statusCode, headers: res.headers, v }) }) })
  r.on('error', no); r.end(body)
})
const opened = (w) => readFileSync(path.join(w.home, 'opened.txt'), 'utf8').trim().split('\n')
/** 从面板点一次，拿到浏览器收到的网址。 */
export async function open(w, input = { page: 'accounts' }) {
  const r = await w.call('web.open', input); assert.deepEqual(r, { opened: true, url: null }, JSON.stringify(r))
  const u = new URL(opened(w).at(-1)), q = new URLSearchParams(u.hash.slice(1)); return { base: `${u.origin}${u.pathname.replace(/[^/]*$/, '')}`, origin: u.origin, host: u.host, key: q.get('key'), mail: q.get('mail'), why: q.get('why') }
}
export const post = (s, at, input, { pass, ...more } = {}) => ask(`${s.base}${at}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: s.origin, ...(pass && { 'x-pass': pass }), ...more.headers }, body: typeof input === 'string' ? input : JSON.stringify(input ?? {}), ...(more.host && { host: more.host }) })
export const login = async (s) => { const r = await post(s, 'login', { key: s.key }); assert.equal(r.status, 200, JSON.stringify(r.v)); return r.v.pass }
