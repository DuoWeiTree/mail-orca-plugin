// 给人看的话。面板、本机网页和 AI 命令用同一份。
import type { Fail } from './protocol.ts'

const CERT = '。没有登录，密码没有发出去'
export function failText(f: Fail): string {
  const send = f.side === 'smtp' ? '发信' : '收信'
  switch (f.kind) {
    case 'dns': return `找不到${send}服务器，检查地址有没有写错`
    case 'refused': return `${send}服务器没有开这个端口`
    case 'timeout': return `连不上${send}服务器，检查网络或代理`
    case 'silent': return `${send}服务器连上了，但没有回应`
    case 'network': return `和${send}服务器的连接断了`
    case 'proxy': return '代理用不了，检查系统里的代理设置'
    case 'auth': return '密码或授权码不对（收信）'
    case 'auth-send': return '密码或授权码不对（发信）'
    case 'cert-expired': return `${send}服务器的证书过期了${CERT}`
    case 'cert-name': return f.cert ? `${send}服务器的证书是 ${f.cert.names.join('、')} 的，和填的地址对不上${CERT}。${f.cert.try ? `确认这是你的邮箱服务商，再把${send}服务器换成 ${f.cert.try} 试试` : '把服务器地址换成证书上的名字试试'}` : `证书和${send}服务器的名字对不上，地址可能填错了${CERT}`
    case 'cert-untrusted': return `${send}服务器的证书没有经过认证${CERT}。公司自建的邮箱要先把证书装进系统；装了安全软件的，看看它的邮件防护是不是换掉了证书`
    case 'no-tls': return `${send}服务器的这个端口不能加密，没有连。换一个端口试试`
    case 'no-password': return f.code === 'HOST_CHANGED' ? BAD.HOST_CHANGED! : '这台电脑上没有存密码，请重新填一次'
    case 'too-big': return f.code === 'TEXT' ? '正文太长，存不下。把长的内容放进附件' : f.code === 'DROP' ? '拖进来的合计不能超过 20 MB' : '信太大，超过了上限'
    case 'rejected': return '发信服务器没有收下'
    case 'server': return `${send}服务器出错了，过一会儿再试`
    case 'local': return '这台电脑上出错了，详情在日志里'
    case 'not-found': return f.code === 'TRASH_GONE' ? '「已删除」里已经没有这封信，可能被清空了' : f.code === 'HTML' ? '这封信只有文字，没有别的样子' : '已经不在了，可能被删掉或移走了'
    case 'bad-input': return BAD[f.code ?? ''] ?? '填的内容不对'
    case 'unsupported': return CANNOT[f.code ?? ''] ?? '这个版本还不支持这种邮箱'
    case 'no-bot': return '先选一个 bot'
    case 'not-yet': return '这个版本还没有这个功能'
    case 'unknown': return '出了没见过的问题，详情在日志里'
  }
}
const CANNOT: Record<string, string> = {
  NO_TRASH: '没有删：这个邮箱里找不到「已删除」文件夹。先在邮箱网页里建一个叫「已删除」的文件夹，再来删',
  NO_MOVE: '没有删：这个邮箱的服务器不支持移动单独几封信，硬删可能连累别的信。请到邮箱网页里删',
  NO_FOLDER: '没有移回：原来的文件夹已经没有了。请到邮箱网页的「已删除」里处理'
}
const BAD: Record<string, string> = {
  ADDR: '邮箱地址写得不对', HOST: '服务器地址或端口写得不对', NO_TO: '还没有收件人', TO: '有收件人的地址写得不对', CHANGED: '草稿的内容在你看过以后变了，没有发。请重新看一遍再发', HOST_CHANGED: '服务器、端口、地址或登录名换了，要重新填一次密码', HIDDEN: '地址、登录名或服务器里有看不见的字符，删掉重新手打一遍', ACCOUNT_CHANGED: '这个邮箱刚刚又改过，没有存。打开看一下再改', ASK_MANY: '提得太快了，过一分钟再试', ASK_FULL: '等着确认的太多了，先到 Orca 的邮件面板上处理掉', DOUBT: '上次不确定有没有发出，先看一下「已发送」',
  TAKEN: '这个邮箱已经加过了', PART: '没有这个附件', FILE_GONE: '有附件在电脑上找不到了，或者内容变了', CONFIRM: '没有确认', SETTINGS: '设置的数值不对', EMPTY: '要写点内容', FULL: 'AI 草稿太多了，先处理掉一些', SENDING: '正在发信，等它发完再试', TOO_MANY: '参加事件触发的邮箱最多 6 个', TOO_MANY_IDS: '一次最多 500 封，这次一封都没动。分几次来', NO_REV: '面板没说清要发哪一版，没有发。关掉面板再打开试试', PICKING: '选文件的窗口还开着，选完或关掉再发', ASK_GONE: '没有改：这一条过期了，或者刚又变过。要改就再来一次', ASK_BUSY: '正在处理，等一下', REVOKED: '没有保存：这个网页已经作废，请从 Orca 的邮件面板重新打开', GROUP_CHANGED: '没有删：这组信刚变过，看一眼再删', UPLOAD: '没有传完整，再试一次'
}
