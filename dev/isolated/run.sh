#!/usr/bin/env bash
# 在隔离的临时 Orca 里把插件真的装上走一遍。用法：bash dev/isolated/run.sh [安装] [装机] [收发] [面板] [确认] [常驻] [版本]，不写就七段一起跑，约八分钟。
# 平时用 Orca 自带的 Bun；KIND=electron 换成备用的 Electron 走一遍（还没轮到 Bun 的用户就是这种）。
# 不碰主人正在用的 Orca：沙盒里只看得到系统程序、Orca 的程序文件和这个项目（都只读），看不到主人的文件夹，也上不了网。
# 邮件服务器在外面（run.mjs 起的本地测试服务器），只有收信、发信两个口子接进沙盒。沙盒一关，里面的进程和文件全没。
cd "$(dirname "$(readlink -f "$0")")/../.." || exit 1
[ $# -gt 0 ] || set -- 安装 装机 收发 面板 确认 常驻 版本
if [ "$OTHERS_OK" != 1 ] && { pgrep -x bwrap || pgrep -x Xvfb; } >/dev/null; then echo '本机已经有别的隔离 Orca 在跑，没有开。确认不碍事再加 OTHERS_OK=1' >&2; exit 3; fi
for m in "$@"; do (
  case $m in 面板|确认|常驻|版本) t=580;; *) t=230;; esac
  timeout -k 15 $t node dev/isolated/run.mjs "$m" >".work/隔离-$m.txt" 2>&1; echo "== $m（退出码 $?）"; grep -E '^\[|^合计|^  |Error' ".work/隔离-$m.txt" | cut -c1-700
) & done; wait
echo "== 收尾：还在的沙盒 $(pgrep -c -x bwrap)、虚拟屏幕 $(pgrep -c -x Xvfb)、测试容器 $(docker ps -a --format '{{.Names}}' | grep -c '^mail-orca-test-')"
