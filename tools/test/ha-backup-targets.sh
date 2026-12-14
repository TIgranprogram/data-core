#!/usr/bin/env bash
# Проверка фильтров MongoDB 4.4.30 на двух локальных учебных mongod.
set -euo pipefail
[[ -f /.dockerenv ]] && [[ "$(ls /sys/class/net)" == lo ]]
mongod --version | grep -Fxq 'db version v4.4.30'
cd "$(dirname "$0")/../.."
watch=deploy/ha/switch/switch-watch.sh
standby=deploy/ha/switch/standby-release.sh
source <(sed -n '/^dump_local()/p' "$watch")
source <(sed -n '/^restore_from()/,/^}/p' "$standby")
incoming_restore="$(sed -n '/^restore_from "$incoming"/p' "$standby")"
rollback_restore="$(sed -n 's/^    \(restore_from "$snapshot"\) || return 1$/\1/p' "$standby")"
[[ -n "$incoming_restore" && -n "$rollback_restore" ]]

lab="$(mktemp -d)"
trap 'for node in "$lab"/node-*; do mongod --shutdown --dbpath "$node" >/dev/null 2>&1 || true; done; rm -rf -- "$lab"' EXIT
for port in 27181 27182; do
  mkdir "$lab/node-$port"
  mongod --bind_ip 127.0.0.1 --port "$port" --dbpath "$lab/node-$port" --logpath "$lab/$port.log" \
    --setParameter ttlMonitorEnabled=false --fork >/dev/null
done

cat > "$lab/lab-exec" <<'STUB'
#!/usr/bin/env bash
[[ "$1" == datacore-mongo ]]
shift
exec "$@"
STUB
chmod 700 "$lab/lab-exec"
DX="$lab/lab-exec"
T_DUMP=30
cap() { printf '%s\n' "$1"; }
mongoj() { mongo --norc --quiet --host 127.0.0.1 --port "$1" datacore --eval "$2" >/dev/null; }
mongo_cmd() { local tool=$1; shift; "$tool" --host 127.0.0.1 --port "$destination" "$@"; }
seed() {
  local port=$1 site=$2 state=$3
  mongoj "$port" "db.dropDatabase(); db.users.insert({_id:1,site:'$site'});
    db.backuptargets_history.insert({_id:1,site:'$site'});"
  case "$state" in
    filled) mongoj "$port" "db.backuptargets.insert([
      {_id:'settings',site:'$site'},{_id:'target',kind:'smb',enabled:true,site:'$site'}
    ]); db.backuptargets.createIndex({site:1});" ;;
    empty) mongoj "$port" 'db.createCollection("backuptargets"); db.backuptargets.createIndex({site:1});' ;;
    absent) ;;
  esac
}
check_targets() {
  local port=$1 site=$2 state=$3
  case "$state" in
    filled) mongoj "$port" "assert.eq(db.backuptargets.count(),2);
      assert.eq(db.backuptargets.count({site:'$site'}),2);
      assert.eq(db.backuptargets.getIndexes().length,2);" ;;
    empty) mongoj "$port" "assert(db.getCollectionNames().includes('backuptargets'));
      assert.eq(db.backuptargets.count(),0); assert.eq(db.backuptargets.getIndexes().length,2);" ;;
    absent) mongoj "$port" "assert(!db.getCollectionNames().includes('backuptargets'));" ;;
  esac
}
check_business() {
  mongoj "$1" "assert.eq(db.users.findOne({_id:1}).site,'$2');
    assert.eq(db.backuptargets_history.findOne({_id:1}).site,'$2');"
}
incoming="$lab/incoming.gz"
snapshot="$lab/snapshot.gz"
for scenario in '27181 27182 home office filled filled' '27182 27181 office home filled absent' \
                '27181 27182 home office absent filled' '27182 27181 office home filled empty'; do
  read -r origin destination from to source_state target_state <<< "$scenario"
  seed "$origin" "$from" "$source_state"
  seed "$destination" "$to" "$target_state"
  MONGO_AUTH="--host 127.0.0.1 --port $origin"
  dump_local > "$incoming"
  # Полный restore исходящего архива на пустую заготовку подтверждает именно фильтр отправителя.
  mongoj "$destination" 'db.dropDatabase()'
  restore_from "$incoming"
  check_targets "$destination" "$to" absent
  check_business "$destination" "$from"
  seed "$destination" "$to" "$target_state"
  eval "$incoming_restore"
  check_targets "$destination" "$to" "$target_state"
  check_business "$destination" "$from"
  printf 'PASS — %s → %s: цели %s → %s, данные обоих бизнес-пространств обновлены\n' \
    "$from" "$to" "$source_state" "$target_state"
done

origin=27181; destination=27182
seed "$origin" home filled
seed "$destination" office filled
# Старый полный архив: входящий фильтр защищает конфигурацию независимо от источника.
mongodump --host 127.0.0.1 --port "$origin" --quiet --db datacore --archive --gzip > "$incoming"
mongo_cmd mongodump --quiet --db datacore --archive --gzip > "$snapshot"
eval "$incoming_restore"
check_targets "$destination" office filled
check_business "$destination" home
echo 'PASS — старый полный архив не перезаписывает настройки приёмника'

# Сломанный поток Mongo внутри корректного gzip: ошибка достигает mongorestore.
gzip -dc "$incoming" > "$lab/raw"
head -c 64 "$lab/raw" | gzip > "$incoming"
gzip -t "$incoming"
if ( eval "$incoming_restore" ) >/dev/null 2>&1; then
  echo 'Ожидался отказ импорта' >&2; exit 1
fi
# Изменение учебной цели после снимка доказывает, что откат действительно полон.
mongoj "$destination" "db.backuptargets.updateMany({}, {\$set:{site:'changed'}})"
eval "$rollback_restore"
check_targets "$destination" office filled
check_business "$destination" office
echo 'PASS — откат вернул локальные настройки, индекс и бизнес-данные после отказа импорта'
