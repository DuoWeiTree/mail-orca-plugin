// imapflow 只在没给 logger 时才用 pino。插件总是给自己的，所以打包时用这个空壳顶替。
export default function pino() { throw new Error('插件里必须给 imapflow 传 logger') }
