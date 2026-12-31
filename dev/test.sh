#!/usr/bin/env bash
# 全部测试，在 Orca 自带的 Bun（平时用的）和 Electron（备用的）里各跑一遍。
# 用法：dev/test.sh [名字…]，名字是 tests/box 里的文件名，不写就全跑。ONLY=bun 只跑一种。出错的完整输出在 .work/out/。
# JOBS 别往大调：每个测试服务器都占本机的 inotify 名额（一般一共 128 个），占光了收信通知会变慢，别的程序也受影响。
# 每行的「重试」：不是测试故意造的、而插件自己又试了一次才成的次数，测试本身不重试。原因在 .work/out 那一份里。
# 要有：正在运行的 Orca（只读它的程序文件）、docker 和 dovecot/dovecot 镜像。
cd "$(dirname "$0")/.." || exit 1
names=("$@"); [ $# -gt 0 ] || names=($(ls tests/box/*.test.mjs | xargs -n1 basename | sed 's/\.test\.mjs//'))
out=.work/out; mkdir -p "$out"; rm -f "$out"/*.txt "$out"/*.rc
npx tsc -p . || exit 1
node -e "import('./tests/lib/host.mjs').then((h) => { const d = h.orcaDir(); console.log('用的 Orca：' + h.orcaVersion(d)) })"
one() { # 环境 名字
  local start=$SECONDS
  KIND=$1 timeout -k 10 "${LIMIT:-170}" node --test --test-force-exit --test-reporter=spec "tests/box/$2.test.mjs" >".work/out/$2-$1.txt" 2>&1
  echo "$? $((SECONDS - start))" >".work/out/$2-$1.rc"
}
export -f one
for n in "${names[@]}"; do for k in ${ONLY:-bun electron}; do printf '%s %s\n' "$k" "$n"; done; done | xargs -P "${JOBS:-6}" -L1 bash -c 'one "$@"' _
bad=0
for n in "${names[@]}"; do for k in ${ONLY:-bun electron}; do
  read -r rc secs <"$out/$n-$k.rc"; f=$out/$n-$k.txt
  # 一条都没跑的不能写成「过」，免得被当成测过
  word=没过; [ "$rc" != 0 ] || word=$(awk '/^ℹ pass/{p=$3} END{print p+0 ? "过" : "跳过"}' "$f")
  [ "$word" != 跳过 ] || { echo "跳过 $n（$k）：一条都没跑。$(grep -m1 -oE '# .+' "$f" | cut -c3-)"; continue; }
  echo "$word $n（$k）：$(awk '/^ℹ pass/{p=$3} /^ℹ fail/{f=$3} /^ℹ skipped/{s=$3} END{print p+0" 过，"f+0" 没过"(s+0 ? "，"s" 跳过" : "")}' "$f")，重试 $(awk '/^重试：/{sub("重试：","");n+=$1} END{print n+0}' "$f") 次，$secs 秒。$(grep -h '^搜密码' "$f" | tail -1)"
  [ "$rc" = 0 ] || { bad=1; sed -n '/failing tests/,$p' "$f" | grep -vE '^ +at |^$' | head -"${LINES_MAX:-40}"; [ "$rc" != 124 ] || tail -5 "$f"; }
done; done
left=$(docker ps -a --format '{{.Names}}' | grep '^mail-orca-test-'); [ -z "$left" ] || { echo "还有没收掉的容器：$left"; bad=1; }
exit $bad
