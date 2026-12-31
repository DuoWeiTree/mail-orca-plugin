// 打进插件的邮件库：收信用 imapflow，发信用 nodemailer 里的两块（连接、拼信）。
export { ImapFlow } from 'imapflow'
export { default as MailComposer } from 'nodemailer/lib/mail-composer'
export { default as SMTPConnection } from 'nodemailer/lib/smtp-connection'
// 这一块库没有对外列出，按文件引用
export { default as httpProxyClient } from '../node_modules/nodemailer/dist/esm/smtp-connection/http-proxy-client.js'
