// 走 HTTP 代理（CONNECT）能不能收发。用法：node run-proxy.mjs
import net from 'node:net'
import { startServer, USER, PASS } from './server.mjs'
import { ImapFlow, createTransport } from './plugin/src/vendor/mail.mjs'
const s=await startServer(new URL('../.work/prx',import.meta.url).pathname); let hits=[]
const p=net.createServer(a=>{a.once('data',d=>{const m=d.toString().match(/^CONNECT (\S+):(\d+)/);hits.push(m?.[0]);const b=net.connect(+m[2],'127.0.0.1',()=>{a.write('HTTP/1.1 200 OK\r\n\r\n');a.pipe(b);b.pipe(a)});b.on('error',()=>{});a.on('error',()=>{})})});await new Promise(r=>p.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${p.address().port}`
try{const x=new ImapFlow({host:'localhost',port:s.ports.imaps,secure:true,auth:{user:USER,pass:PASS},tls:{ca:s.certs.ca},logger:false,proxy:url});await x.connect();console.log('imap 走代理',x.authenticated);await x.logout();const t=createTransport({host:'localhost',port:s.ports.smtps,secure:true,auth:{user:USER,pass:PASS},tls:{ca:s.certs.ca},proxy:url});console.log('smtp 走代理',await t.verify(),hits)}catch(e){console.log(e)}finally{await s.stop();process.exit()}
