#!/usr/bin/env bash
# Вызов на запасном из полностью принятого и проверенного файла сценария.
# Формат: stage|apply job scope commit sha pwaHash mode expectedCounts.
set -euo pipefail
umask 077
exec 3>&1 1>&2
action=$1 id=$2 scope=$3 commit=$4 digest=$5 version=$6 mode=$7 counts=$8
[[ "$id" =~ ^[a-f0-9]{6,32}$ && "$action" =~ ^(stage|apply)$ && "$scope" =~ ^(both|data)$ && "$mode" =~ ^(normal|readonly)$ ]]
cd "$DC"
[[ -n "$EXPECT_HOST" && "$(hostname)" == "$EXPECT_HOST" ]]
. "$PD/switch/bridge.env"
[[ "$HA_SELF" == "$EXPECT_SELF" && "$HA_SELF" =~ ^(office|home)$ ]]
case "$HA_SELF" in home) owner=office ;; office) owner=home ;; esac
stage="$DC/.ha-stage-$id"
incoming="$stage/incoming.archive.gz"
snapshot="$PD/switch/before-switch-$(date -u +%Y%m%d%H%M%S)-$id.archive.gz"
candidate="datacore-ha-candidate-$id:local"
prior="$stage/prior"
dirty=0
stopped=0
code_dirty=0
metadata_dirty=0
committed=0
receipt_ready=0
targets_before=""
vps_owner() {
  local out
  local opts=(-n -o BatchMode=yes -o ConnectTimeout=5)
  [[ -z "${HA_VPS_KEY:-}" ]] || opts+=(-i "$HA_VPS_KEY")
  out="$(timeout 20 ssh "${opts[@]}" "${HA_VPS_SSH:?}" status)" &&
    grep -Eq "^domain=$owner port=[0-9]+$" <<<"$out"
}
mongo_cmd() {
  local tool=$1; shift
  local -a input=()
  if [[ "$tool" == mongorestore ]]; then
    input=(-i)
  fi
  docker exec "${input[@]}" datacore-mongo sh -c 'tool=$1; shift; exec "$tool" -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin "$@"' sh "$tool" "$@"
}
js() { mongo_cmd mongo --quiet datacore --eval "$1" </dev/null; }
local_targets_digest() {
  js 'db.backuptargets.find().sort({_id:1}).forEach(function(d){print(tojson(d))})' | sha256sum | cut -d ' ' -f1
}
identity() {
  [[ "$(docker exec datacore-backend printenv HA_SELF)" == "$EXPECT_SELF" ]] &&
    [[ "$(js 'var d=db.app_control_state.findOne({_id:"switch"}); print(d&&d.role)')" == standby ]] &&
    ! grep -Fxq 'kppdf-backend' <<<"$containers"
}
active_release_writer() {
  local current live_image
  [[ -f .release-commit && ! -L .release-commit && -f .receive-replay-writer &&
     ! -L .receive-replay-writer && ! -e .receive-replay-recovery && ! -L .receive-replay-recovery ]] || return 1
  current="$(cat .release-commit)" && live_image="$(docker inspect -f '{{.Image}}' datacore-backend)" || return 1
  [[ "$current" =~ ^[a-f0-9]{40}$ && "$live_image" =~ ^sha256:[0-9a-f]{64}$ &&
     "$(cat .receive-replay-writer)" == "$current $live_image" ]] || return 1
  docker image inspect "$live_image" >/dev/null || return 1
  printf '%s %s\n' "$current" "$live_image"
}
health() {
  local i
  for i in $(seq 1 40); do
    if [[ "$(curl -fsS --max-time 5 -o /dev/null -w '%{http_code}' "$PAPI/api/health/ready")" == 200 ]]; then return 0; fi
    sleep 3
  done
  return 1
}
restore_from() {
  local archive=$1; shift
  mongo_cmd mongorestore --quiet --stopOnError --drop --archive --gzip --nsInclude 'datacore.*' "$@" < "$archive"
}
compose_up() {
  docker compose -p "$project" -f docker-compose.prod.yml up -d --no-deps --force-recreate --no-build --pull never backend
}
# Хостовые исключения остаются на месте. Команда rsync работает только внутри этого хоста.
sync_tree() {
  PATH="$HOME/bin:$PATH" rsync -a --checksum --delete --exclude='.env' --exclude='*.env' --exclude='CREDENTIALS*' --exclude='*.key' --exclude='*.pem' --exclude='secrets/' --exclude='/uploads/' --exclude='/dist/' --exclude='/node_modules/' "$1/" "$2/"
}
install_code() {
  sync_tree "$1/backend" backend && sync_tree "$1/deploy" deploy &&
    cp -p "$1/docker-compose.prod.yml" docker-compose.prod.yml
}
rollback() {
  vps_owner || return 1
  if (( dirty )); then
    docker stop datacore-backend >/dev/null || return 1
    restore_from "$snapshot" || return 1
    # mongorestore --drop восстанавливает только коллекции из архива. Созданные кандидатом
    # коллекции сохраняем отдельно, чтобы прежний backend вновь видел точный набор таблиц.
    js "var before=$collections; db.getCollectionNames().filter(function(n){return before.indexOf(n)<0 && n.indexOf('system.')!==0}).forEach(function(n){assert.commandWorked(db.adminCommand({renameCollection:'datacore.'+n,to:'datacore_ha_failed_$id.'+n}))})" >/dev/null || return 1
  fi
  if (( code_dirty )); then
    install_code "$prior" && docker tag "$old_image" "$image_name" && compose_up || return 1
  else
    docker start datacore-backend >/dev/null || return 1
  fi
  health && cmp -s "$stage/old-version.json" <(curl -fsS --max-time 5 "$PAPI/app/version.json") || return 1
  if [[ -n "$targets_before" ]]; then
    local targets_after
    targets_after="$(local_targets_digest)" && [[ "$targets_after" == "$targets_before" ]] || return 1
  fi
  if (( metadata_dirty )); then
    cp -p "$stage/was-release" .ha-operation/previous-release &&
      mv -fT .ha-operation/previous-release .release-commit &&
      cp -p "$stage/was-writer" .ha-operation/previous-writer &&
      mv -fT .ha-operation/previous-writer .receive-replay-writer &&
      [[ "$(active_release_writer)" == "$(cat "$stage/was-writer")" ]] || return 1
  fi
}
leave() {
  local rc=$?
  trap - EXIT HUP INT TERM
  set +e
  if (( rc == 0 && !receipt_ready )); then
    echo 'Запасной завершился до формирования квитанции.' >&2
    rc=73
  fi
  if (( stopped && !committed )); then
    if ! rollback; then
      echo "ОТКАТ НЕ ПОДТВЕРЖДЁН. Сохранены блокировка, код и снимок $snapshot. Нужна проверка запасного." >&2
      exit 70
    fi
    echo "Предыдущие данные и backend восстановлены, health и версия подтверждены." >&2
  fi
  if [[ "$action" == apply || "$rc" != 0 ]]; then
    [[ ! -d "$stage" ]] || rm -rf -- "$stage"
    if [[ "$scope" == both ]]; then docker image rm "$candidate" >/dev/null 2>&1 || true; docker image rm "datacore-ha-prior-$id:local" >/dev/null 2>&1 || true; fi
  fi
  if [[ "$mode" == readonly && "$committed" == 1 && "$rc" == 0 ]]; then
    # Обычное переключение удерживает запасной до подтверждённого переноса домена.
    [[ "$(cat "$DC/.ha-operation/owner" 2>/dev/null)" == "peer-$id" ]] &&
      touch "$DC/.ha-operation/switch-ready" || exit 71
  else
    if [[ "$lock_mode" == peer-stage ]] && (( ! watch_acquired )) &&
        [[ -e "$DC/.ha-operation/watch-held" || -L "$DC/.ha-operation/watch-held" ]]; then
      echo 'Незнакомый маркер замка подготовки сохранён для проверки.' >&2
      exit 71
    fi
    release_operation_lock "$DC" "peer-$id" "$lock_mode" || exit 71
  fi
  if (( rc == 0 )); then
    standby_receipt "$action" "$id" "$scope" "$commit" "$digest" "$version" "$mode" >&3 || exit 73
  fi
  exit "$rc"
}
lock_mode=immediate
watch_acquired=0
if [[ "$HA_SELF" == home && "$action" == stage && "$scope" == both && "$mode" == normal && -z "$counts" ]]; then
  lock_mode=peer-stage
fi
take_operation_lock "$DC" "peer-$id"
trap leave EXIT
trap 'exit 72' HUP INT TERM
# В режиме readonly keeper живёт до повышения. Он не должен удерживать stdout квитанции.
hold_watch_lock "$DC" "$PD/switch" "peer-$id" "$lock_mode" 3>&- || { echo "Мост запасного уже выполняет работу"; exit 24; }
watch_acquired=1
containers="$(docker ps --format '{{.Names}}')"
vps_owner && identity || { echo 'Владелец домена, роль или изоляция запасного не подтверждены.' >&2; exit 23; }
if [[ "$scope" == both ]]; then
  [[ "$commit" =~ ^[a-f0-9]{40}$ && "$digest" =~ ^[a-f0-9]{64}$ && "$version" =~ ^[a-f0-9]{4,40}$ ]]
  [[ -d "$stage" && ! -L "$stage" && "$(release_digest "$stage/release.tgz")" == "$digest" ]]
fi
if [[ "$action" == stage ]]; then
  [[ "$scope" == both && "$mode" == normal && -z "$counts" ]]
  mkdir "$stage/source"
  tar -xzf "$stage/release.tgz" -C "$stage/source"
  [[ -d "$stage/source/deploy" && -f "$stage/source/docker-compose.prod.yml" ]]
  previous_writer="$(active_release_writer)" || { echo 'Не подтверждены предыдущий выпуск и образ запасного.' >&2; exit 23; }
  cp -p .release-commit "$stage/was-release"
  cp -p .receive-replay-writer "$stage/was-writer"
  [[ "$(cat "$stage/was-writer")" == "$previous_writer" && "$(cat "$stage/was-release")" == "${previous_writer%% *}" ]]
  if [[ "$(cat "$stage/was-release")" != "$commit" ]] ||
      ! cmp -s "$stage/source/backend/pwa/version.json" <(curl -fsS --max-time 5 "$PAPI/app/version.json"); then
    # Собираем ровно backend из compose кандидата под отдельной меткой. Контейнеры не запускаются.
    printf 'services:\n  backend:\n    image: %s\n' "$candidate" > "$stage/image.yml"
    docker compose --env-file "$DC/.env" -f "$stage/source/docker-compose.prod.yml" -f "$stage/image.yml" build backend
    docker image inspect --format '{{.Id}}' "$candidate" > "$stage/image"
    grep -Eq '^sha256:[a-f0-9]{64}$' "$stage/image"
  fi
  printf '%s %s %s\n' "$commit" "$digest" "$version" > "$stage/prepared"
  receipt_ready=1
  exit 0
fi
[[ -d "$stage" && ! -L "$stage" ]]
if [[ "$scope" == both ]]; then
  [[ "$(cat "$stage/prepared")" == "$commit $digest $version" ]]
  previous_writer="$(active_release_writer)" &&
    [[ "$previous_writer" == "$(cat "$stage/was-writer")" && "${previous_writer%% *}" == "$(cat "$stage/was-release")" ]] ||
    { echo 'Установленный выпуск или образ запасного изменён после подготовки.' >&2; exit 23; }
  old_image="${previous_writer#* }"
  next_image="$old_image"
  if [[ -s "$stage/image" ]]; then
    next_image="$(cat "$stage/image")"
    [[ "$next_image" =~ ^sha256:[a-f0-9]{64}$ &&
       "$(docker image inspect --format '{{.Id}}' "$candidate")" == "$next_image" ]]
  fi
fi
gzip -t "$incoming"
[[ "$counts" =~ ^[a-zA-Z0-9_]+=[0-9]+(,[a-zA-Z0-9_]+=[0-9]+)*$ ]]
curl -fsS --max-time 5 "$PAPI/app/version.json" > "$stage/old-version.json"
if [[ -s "$stage/image" ]]; then
  [[ "$scope" == both ]]
  image_name="$(docker inspect -f '{{.Config.Image}}' datacore-backend)"
  project="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' datacore-backend)"
  [[ "$old_image" =~ ^sha256:[a-f0-9]{64}$ && -n "$image_name" && -n "$project" ]]
  docker tag "$old_image" "datacore-ha-prior-$id:local"
  mkdir "$prior"
  cp -al backend deploy "$prior/"
  cp -p docker-compose.prod.yml "$prior/"
fi
vps_owner && identity || exit 23
docker stop datacore-backend >/dev/null
stopped=1
snapshot_tmp="$(mktemp "$PD/switch/.before-$id-XXXXXXXX")"
mongo_cmd mongodump --quiet --db datacore --archive --gzip </dev/null > "$snapshot_tmp"
gzip -t "$snapshot_tmp"
mv -fT "$snapshot_tmp" "$snapshot"
collections="$(js 'print(JSON.stringify(db.getCollectionNames()))')"
[[ "$collections" == '['*']' ]]
runtime="$(js 'var d=db.app_control_state.findOne({_id:"switch"}); if(!d||d.role!=="standby")quit(42); print(JSON.stringify(d.scheduleRuntime===undefined?null:d.scheduleRuntime))')"
[[ -n "$runtime" ]]
targets_before="$(local_targets_digest)"
[[ "$targets_before" =~ ^[a-f0-9]{64}$ ]]
vps_owner || exit 23
dirty=1
# Настройки внешних копий принадлежат принимающей площадке даже при архиве старого формата.
restore_from "$incoming" --nsExclude datacore.backuptargets
# Mongo 4.4: JSON передаётся как файл данных через stdin, не как исполняемый код.
runtime_js='var r=JSON.parse(cat(file)); var u={$set:{role:"standby",mode:mode}}; if(mode==="normal")u.$set.job=null; if(r===null)u.$unset={scheduleRuntime:1};else u.$set.scheduleRuntime=r; var w=db.app_control_state.updateOne({_id:"switch"},u); assert.eq(w.matchedCount,1);'
printf '%s' "$runtime" | docker exec -i datacore-mongo sh -c '
  f=$(mktemp) || exit 1; trap '\''rm -f "$f"'\'' EXIT
  cat > "$f" || exit 1
  mongo --quiet -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin datacore --eval "var file=\"$f\",mode=\"$1\"; $2"' sh "$mode" "$runtime_js" >/dev/null
vps_owner || exit 23
if [[ -s "$stage/image" ]]; then
  code_dirty=1
  metadata_dirty=1
  rm -f .release-commit
  install_code "$stage/source"
  docker tag "$next_image" "$image_name"
  compose_up
else
  docker start datacore-backend >/dev/null
fi
health
if [[ "$scope" == both ]]; then
  curl -fsS --max-time 5 "$PAPI/app/version.json" > "$stage/live-version.json"
  cmp -s "$stage/source/backend/pwa/version.json" "$stage/live-version.json"
fi
actual="$(js "var pairs='$counts'.split(',');print(pairs.map(function(p){var n=p.split('=')[0];return n+'='+db.getCollection(n).count()}).join(','))")"
[[ "$actual" == "$counts" ]]
[[ "$(js 'var d=db.app_control_state.findOne({_id:"switch"}); print(d&&d.role+":"+d.mode)')" == "standby:$mode" ]]
targets_after="$(local_targets_digest)"
[[ "$targets_after" == "$targets_before" ]]
vps_owner || exit 23
if [[ "$scope" == both ]]; then
  [[ "$(docker inspect -f '{{.Image}}' datacore-backend)" == "$next_image" ]] ||
    { echo 'Запущенный образ запасного не совпал с проверенным кандидатом.' >&2; exit 23; }
  metadata_dirty=1
  publish_artifact "$DC" "$stage/release.tgz" "$commit" "$digest" "$version"
  printf '%s %s\n' "$commit" "$next_image" > .ha-operation/receive-writer
  mv -fT .ha-operation/receive-writer .receive-replay-writer
  [[ "$(active_release_writer)" == "$commit $next_image" ]]
  rotate_artifacts "$DC" || true
fi
committed=1
rm -f "$incoming"
# Только после успешного завершения сохраняем три последних страховочных дампа.
find "$PD/switch" -maxdepth 1 -type f -name 'before-switch-*.archive.gz' -printf '%T@ %p\n' | sort -rn | tail -n +4 | cut -d ' ' -f2- | while IFS= read -r old; do rm -f -- "$old"; done

receipt_ready=1
