# 技术验证

只用本机的测试服务器和假账号，不碰真实邮箱，也不需要打开 Orca。结果写在 `../docs/完整方案.md` 的第 6、9、15 节。

**要有**：Docker（会拉 `dovecot/dovecot:latest`，约 182 MB）、Node 22 以上、装好的 Orca（用它自带的后台程序；位置写在 `host.mjs` 里）。

```sh
npm install
node build.mjs            # 把 imapflow 和 nodemailer 打成一个文件
node run-func.mjs bun     # 登录、文件夹、正文、附件、IDLE、发信、各种错误；也可以换成 electron
node run-more.mjs bun     # 增量收信、草稿、假死连接；也可以换成 electron
node run-mem.mjs          # 内存，写进 内存结果.json
node run-send-mem.mjs     # 发 20 MB 附件时的内存
node run-soak.mjs 10      # 挂 10 分钟，看内存涨不涨、漏不漏信
node run-proxy.mjs        # 走 HTTP 代理
node headers-check.mjs    # 过滤规则
node run-public.mjs       # 连各家公开服务器看支持什么，不登录
```

| 文件 | 做什么 |
|---|---|
| `server.mjs` | 本机邮件服务器，能模拟证书错误、不支持 IDLE、不加密、断网、假死 |
| `host.mjs` | 单独拉起 Orca 的插件后台程序 |
| `plugin/` | 试验用的后台代码。只为验证，不是正式实现 |
| `filter-draft.mjs` | 过滤规则草稿 |

`run-func` 和 `run-more` 会把每一步的原始回答打出来。里面有 `"ok":false` 是正常的：那些是故意制造的错误，看错误码对不对。

跑完会自己删掉测试容器 `mail-orca-spike-*`。中途强行停掉的话要手动删。
