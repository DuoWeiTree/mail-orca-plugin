#!/bin/sh
# 把命令交给 Orca 里正在运行的邮件插件。
# 退出码：0 完成，1 没做成，3 插件没在运行，4 参数不对，5 还在进行。
link="${MAIL_ORCA_HOME:-$HOME/.mail-orca}/agent/link"
off='邮件插件没有在运行。请主人打开 Orca，并确认「邮件」插件已启用'
nl='
'
command -v curl >/dev/null 2>&1 || { echo '这台电脑上没有 curl，请先装上' >&2; exit 3; }
[ -r "$link" ] || { echo "$off" >&2; exit 3; }
# 草稿的正文只从文件来（--text-file），接在最后。不读标准输入：那样的话正文多半会直接写在命令里，
# 而正文常常是照着外面来的信写的，里面恰好有一行和结束标记一样时，后面的字会被当成命令运行。
exec </dev/null
body=
[ "$1" = draft ] && body=1
file=
want=
for a in "$@"; do
  if [ -n "$want" ]; then file=$a; want=; continue; fi
  case $a in --help) body= ;; --text-file) want=1 ;; --text) [ -z "$body" ] || { echo '正文要先存成文件，用 --text-file 给' >&2; exit 4; } ;; esac
done
if [ -n "$body" ]; then
  case $file in /dev/*|/proc/*) file= ;; esac
  [ -n "$file" ] && [ -f "$file" ] && [ -r "$file" ] || { echo '正文要先存成文件，用 --text-file 给，例如 draft … --text-file 正文.txt' >&2; exit 4; }
fi
# 地址和口令都在 link 里，由 curl 自己读，不进命令参数；参数之间用空字符隔开，什么内容都不会拆错。
more=
reply=$({ for a in "$@"; do
    if [ -n "$want" ]; then want=; continue; fi
    [ "$a" != --text-file ] || { want=1; continue; }
    [ -z "$more" ] || printf '\0'; more=1; printf '%s' "$a"; done
  [ -z "$body" ] || { printf '\0--text\0'; tr -d '\000' <"$file"; }; } |
  curl -q -sS --noproxy '*' --connect-timeout 5 --max-time 90 -K "$link" --data-binary @- -w '\n%{http_code}')
code=$?
[ $code -ne 28 ] || { echo '等了很久没有回应，过一会儿再试' >&2; exit 1; }
[ $code -eq 0 ] || { echo "${off}（curl ${code}）" >&2; exit 3; }
text=${reply%"$nl"*}
case ${reply##*"$nl"} in
  200) printf '%s\n' "$text" ;;
  202) printf '%s\n' "$text"; exit 5 ;;
  400) printf '%s\n' "$text" >&2; exit 4 ;;
  503) printf '%s\n' "$text" >&2; exit 3 ;;
  *) printf '%s\n' "$text" >&2; exit 1 ;;
esac
