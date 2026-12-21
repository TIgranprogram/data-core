#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
script="$PWD/sync-dir.sh"
bash -n "$script"
t=$(mktemp -d "$PWD/sync-test.XXXXXX")
trap 'rm -rf -- "$t"' EXIT
cd "$t"
mkdir src dst bin
odd=$'part\nwork.js'
echo lines > "src/$odd"
echo old > dst/version.json
echo old > dst/part-work.js
echo extra > dst/extra
cp -r dst before
echo new > src/version.json
echo new > src/part-work.js
echo test > src/parts-registry.test.mjs
cat >bin/comm <<'EOF'
#!/usr/bin/env bash
printf './part-work.js\0'
[[ "$LC_ALL" = C ]] || exit 3
exit 2
EOF
chmod +x bin/comm
rc=0
PATH="$PWD/bin:$PATH" LC_ALL=C.UTF-8 bash "$script" src dst --skip version.json || rc=$?
diff -qr before dst
test "$rc" = 2
echo 'PASS comm failure, unchanged destination'
for run in 1 2; do
 bash "$script" src dst --skip version.json
 cmp "src/$odd" "dst/$odd"
 cmp src/part-work.js dst/part-work.js
 cmp src/parts-registry.test.mjs dst/parts-registry.test.mjs
 cmp before/version.json dst/version.json
 test ! -f dst/extra
done
bash "$script" before dst
diff -qr before dst
echo 'PASS sync, skip, retry, rollback'