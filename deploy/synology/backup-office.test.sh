#!/usr/bin/env bash
# Только Linux-контейнер без сети. Docker на рабочем хосте тесту недоступен.
set -euo pipefail
[[ -f /.dockerenv && "$(ls /sys/class/net)" == lo ]]
script="$(cd "$(dirname "$0")" && pwd)/backup.sh"
lab="$(mktemp -d)"
trap 'rm -rf -- "$lab"' EXIT
chmod 0755 "$lab"
mkdir -p "$lab/project/deploy/synology" "$lab/data/backups/mongo-legacy" "$lab/data/uploads" "$lab/restore"
chmod 0755 "$lab/data/backups" "$lab/data/backups/mongo-legacy"
echo legacy > "$lab/data/backups/mongo-legacy/keep"
ln -s mongo-legacy "$lab/data/backups/legacy-link"
echo image-fixture > "$lab/data/uploads/test file.png"
chmod 0644 "$lab/data/uploads/test file.png"
mkdir -m 0700 "$lab/data/uploads/.ha-upload-private"
printf partial > "$lab/data/uploads/.ha-upload-private/pending"
ln -s missing "$lab/data/uploads/.ha-upload-private/link"
mongod --auth --bind_ip 127.0.0.1 --port 27017 --dbpath /data/db --logpath "$lab/mongo.log" --fork >/dev/null
mongo --quiet admin --eval 'db.createUser({user:"fixture",pwd:"fixture-only",roles:["root"]})' >/dev/null
auth=(--username fixture --password fixture-only --authenticationDatabase admin)
mongo "${auth[@]}" --quiet --eval 'assert.commandWorked(db.getSiblingDB("datacore").products.insert({value:42}))' >/dev/null
mongo "${auth[@]}" --quiet --eval '
 var d=db.getSiblingDB("datacore");
 ["users","salesorders","incomes","materials","stockmovements","supplyrequests","storageitems","productpassports"].forEach(function(n) {assert.commandWorked(d.createCollection(n));});
 assert.commandWorked(db.getSiblingDB("foreign_fixture").users.insert({value:1}));
' >/dev/null
mongodump "${auth[@]}" --db foreign_fixture --archive --gzip > "$lab/foreign.gz" 2>/dev/null
mongodump "${auth[@]}" --db empty_fixture --archive --gzip > "$lab/empty.gz" 2>/dev/null
export C332_LAB="$lab"
cat > "$lab/docker-fixture" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == exec ]]; shift
if [[ "$1" == -i ]]; then shift; fi
[[ "$1" == datacore-mongo ]]; shift
[[ "$1" == bash && "$2" == -c && "$*" != *fixture-only* ]]
if [[ "${C332_FAIL_DUMP:-0}" == 1 && "$4" == bash && "$5" == mongodump ]]; then
  printf broken
  exit 0
fi
if [[ "${C332_VALID_WRONG:-}" =~ ^(foreign|empty)$ && "$5" == mongodump ]]; then
  cat "$C332_LAB/$C332_VALID_WRONG.gz"
  exit 0
fi
export MONGO_INITDB_ROOT_USERNAME=fixture MONGO_INITDB_ROOT_PASSWORD=fixture-only
exec "$@"
STUB
chmod 0700 "$lab/docker-fixture"
printf 'DATA_DIR=%q\nDOCKER_CMD=%q\nBACKUP_KEEP=1\n' "$lab/data" "$lab/docker-fixture" > "$lab/project/deploy/synology/.env"
printf 'exit 96\n' > "$lab/project/.env"
office="$lab/data/backups/release-office"
env_file="$lab/project/deploy/synology/.env"
cp -- "$env_file" "$lab/valid-config"
printf 'DATA_DIR="$(touch %s)"\n' "$lab/executed-config" >> "$env_file"
failure="$(bash "$script" --office-release "$lab/project" 2>&1)" && exit 1
[[ "$failure" == 'СТОП: параметры офисного бэкапа не подтверждены' && ! -e "$lab/executed-config" && ! -e "$office" ]]
mv -- "$lab/valid-config" "$env_file"
echo 'PASS — конфигурация проверяется без исполнения и вывода строк'

legacy_before="$(stat -c '%a:%i' "$lab/data/backups" "$lab/data/backups/mongo-legacy" "$lab/data/uploads/test file.png")"
chmod 0777 "$lab/data/backups"
if bash "$script" --office-release "$lab/project"; then exit 1; fi
[[ ! -e "$office" ]]
chmod 0755 "$lab/data/backups"
mkdir -m 0755 "$office"
if bash "$script" --office-release "$lab/project"; then exit 1; fi
[[ "$(stat -c %a "$office")" == 755 && -z "$(ls -A "$office")" ]]
rmdir -- "$office"
echo 'PASS — открытый родитель или конечный каталог блокируют создание копии'
receipt="$(bash "$script" --office-release "$lab/project")"
[[ "$(stat -c %a "$office")" == 700 ]]
shopt -s nullglob
copies=("$office"/snapshot-*)
[[ "${#copies[@]}" == 1 ]]
pair="${copies[0]}"
checksum="$(sha256sum "$pair/SHA256SUMS")"
[[ "${receipt##*$'\n'}" == "DC-OFFICE-BACKUP ${pair##*/} ${checksum%% *}" ]]
[[ "$(stat -c %a "$pair")" == 700 ]]
for file in mongo.archive.gz uploads.tgz SHA256SUMS; do
  [[ "$(stat -c %a "$pair/$file")" == 600 ]]
  if runuser -u nobody -- test -r "$pair/$file"; then exit 1; fi
done
(cd "$pair" && sha256sum -c SHA256SUMS)
mongorestore "${auth[@]}" --stopOnError --archive="$pair/mongo.archive.gz" --gzip --nsInclude 'datacore.*' \
   --nsFrom 'datacore.*' --nsTo 'fixture_restored.*' >/dev/null 2>&1
mongo "${auth[@]}" --quiet --eval 'assert.eq(42,db.getSiblingDB("fixture_restored").products.findOne().value)' >/dev/null
tar -xzf "$pair/uploads.tgz" -C "$lab/restore"
cmp "$lab/restore/uploads/test file.png" "$lab/data/uploads/test file.png"
[[ ! -e "$lab/restore/uploads/.ha-upload-private" ]]
echo 'PASS — закрытая публикация и восстановление обеих частей'

if MONGO_DB=empty_fixture bash "$script" --office-release "$lab/project"; then exit 1; fi
mv -- "$lab/data/uploads/test file.png" "$lab/saved-upload"
if bash "$script" --office-release "$lab/project"; then exit 1; fi
mv -- "$lab/saved-upload" "$lab/data/uploads/test file.png"
for sample in foreign empty; do
  if C332_VALID_WRONG="$sample" bash "$script" --office-release "$lab/project"; then exit 1; fi
done
if C332_FAIL_DUMP=1 bash "$script" --office-release "$lab/project"; then exit 1; fi
ln -s 'test file.png' "$lab/data/uploads/symlink"
if bash "$script" --office-release "$lab/project"; then exit 1; fi
rm -- "$lab/data/uploads/symlink"
stages=("$office"/.partial-*); copies=("$office"/snapshot-*)
[[ "${#stages[@]}" == 0 && "${#copies[@]}" == 1 ]]
echo 'PASS — чужой, пустой, повреждённый дамп и недопустимое вложение не оставляют опубликованную пару'

mkdir -m 0700 "$office/snapshot-2000-01-01_000000-ABCD1234"
touch -d '30 days ago' "$office/snapshot-2000-01-01_000000-ABCD1234"
ln -s "$lab/data/backups/mongo-legacy" "$office/snapshot-2000-01-01_000000-EFGH1234"
sleep 1
bash "$script" --office-release "$lab/project"
[[ ! -e "$office/snapshot-2000-01-01_000000-ABCD1234" ]]
[[ -L "$office/snapshot-2000-01-01_000000-EFGH1234" && -L "$lab/data/backups/legacy-link" ]]
[[ "$legacy_before" == "$(stat -c '%a:%i' "$lab/data/backups" "$lab/data/backups/mongo-legacy" "$lab/data/uploads/test file.png")" ]]
[[ "$(cat "$lab/data/backups/mongo-legacy/keep")" == legacy ]]
copies=("$office"/snapshot-*); [[ "${#copies[@]}" == 2 ]] # Готовая пара и контрольная ссылка.
echo 'PASS — ротация только закрытых пар, старые копии, ссылки и права сохраняются'

# Обычные упаковщики сохраняют пользовательские файлы, включая скрытые,
# и не захватывают даже недоделанный файл из корневой стадии HA.
backup_root="$(cd "$(dirname "$script")/../.." && pwd)"
mkdir -p "$lab/bin" "$lab/data/uploads/visible/.ha-upload-nested" "$lab/nightly" "$lab/nightly-extracted"
printf real > "$lab/data/uploads/visible/.ha-upload-nested/keep"
printf regular > "$lab/data/uploads/.hidden-normal"
cat > "$lab/bin/docker" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
case "$1:$3" in
  exec:sh) gzip -c <<< fixture ;;
  exec:mongodump|exec:rm) : ;;
  cp:*) mkdir -- "$3" ;;
  *) exit 90 ;;
esac
STUB
chmod 0700 "$lab/bin/docker"
DATA_DIR="$lab/data" MONGO_ROOT_PASSWORD=fixture-only BACKUP_RETENTION_DAYS=0 DOCKER_CMD="$lab/bin/docker" bash "$script" >/dev/null
flat=("$lab/data/backups/"uploads-*)
[[ "${#flat[@]}" == 1 && ! -e "${flat[0]}/.ha-upload-private" ]]
[[ "$(stat -c '%d:%i' "$lab/data/uploads/test file.png")" == "$(stat -c '%d:%i' "${flat[0]}/test file.png")" ]]
cmp "$lab/data/uploads/.hidden-normal" "${flat[0]}/.hidden-normal"
cmp "$lab/data/uploads/visible/.ha-upload-nested/keep" "${flat[0]}/visible/.ha-upload-nested/keep"

PATH="$lab/bin:$PATH" APP_DIR="$lab/no-configuration" DATA_DIR="$lab/data" BACKUP_DIR="$lab/nightly" \
  bash "$backup_root/SRV-ERP/backup-erp.sh" >/dev/null
night=("$lab/nightly/"srv-erp-*.tgz)
[[ "${#night[@]}" == 1 && "$(stat -c %a "${night[0]}")" == 600 ]]
tar -xzf "${night[0]}" -C "$lab/nightly-extracted"
tar -xzf "$lab/nightly-extracted/uploads.tgz" -C "$lab/nightly-extracted"
[[ ! -e "$lab/nightly-extracted/uploads/.ha-upload-private" ]]
cmp "$lab/data/uploads/.hidden-normal" "$lab/nightly-extracted/uploads/.hidden-normal"
cmp "$lab/data/uploads/visible/.ha-upload-nested/keep" "$lab/nightly-extracted/uploads/visible/.ha-upload-nested/keep"
[[ "$(stat -c %a "$lab/data/uploads/.ha-upload-private")" == 700 && "$(cat "$lab/data/uploads/.ha-upload-private/pending")" == partial ]]
echo 'PASS — оба штатных упаковщика исключают только корневую стадию HA, сохраняют файлы и правки пользователя'
