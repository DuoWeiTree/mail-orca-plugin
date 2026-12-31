// 把邮件库打成一个文件，插件装上就能用，不需要 npm install。用法：node build.mjs
import { build } from 'esbuild'
import { statSync, mkdirSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { readFileSync } from 'node:fs'
mkdirSync('plugin/src/vendor', { recursive: true })
const banner = { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }
const one = async (name, entry, outfile, extra = {}) => {
  const r = await build({ stdin: { contents: entry, resolveDir: '.', loader: 'js' }, bundle: true, platform: 'node', format: 'esm', target: 'node22', outfile, banner, metafile: true, logLevel: 'error', legalComments: 'eof', alias: { pino: './vendor-src/pino-stub.mjs' }, ...extra })
  const b = readFileSync(outfile); const out = Object.values(r.metafile.outputs)[0]
  const pk = {}; for (const [f, x] of Object.entries(out.inputs)) { const m = f.match(/.*node_modules\/((?:@[^/]+\/)?[^/]+)/); const k = m ? m[1] : 'own'; pk[k] = (pk[k] ?? 0) + x.bytesInOutput }
  console.log(`${name}：${(statSync(outfile).size / 1024).toFixed(0)} KB，gzip ${(gzipSync(b).length / 1024).toFixed(0)} KB`, Object.fromEntries(Object.entries(pk).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, Math.round(v / 1024) + 'K'])))
}
await one('正式要用的（收信+发信，pino 换空壳）', readFileSync('vendor-src/mail.mjs', 'utf8'), 'plugin/src/vendor/mail.mjs')
await one('同上，压缩过', readFileSync('vendor-src/mail.mjs', 'utf8'), '../.work/min.mjs', { minify: true })
await one('只有 imapflow', "export { ImapFlow } from 'imapflow'", '../.work/imapflow.mjs')
await one('只有 imapflow，带真 pino', "export { ImapFlow } from 'imapflow'", '../.work/imapflow-pino.mjs', { alias: {} })
await one('只有 nodemailer', "export { createTransport } from 'nodemailer'", '../.work/nodemailer.mjs')
await one('只有 mailparser', "export { simpleParser, MailParser } from 'mailparser'", '../.work/mailparser.mjs')
await one('只有 postal-mime', "import P from 'postal-mime'; export default P", '../.work/postal.mjs')
