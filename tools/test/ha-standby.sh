#!/usr/bin/env bash
# Изолированный двухсторонний тест. Ни одной команды в сеть или настоящий Docker.
set -euo pipefail
base="$(cd "$(dirname "$0")/../.." && pwd)"
lab="$(mktemp -d)"
trap 'for job in $(jobs -pr); do kill "$job" 2>/dev/null || true; done; rm -rf -- "$lab"' EXIT
export HOME="$lab/home-dir" LAB="$lab" MSYS_NO_PATHCONV=1
export PATH="$HOME/bin:$PATH"
mkdir -p "$HOME/bin"
printf '#!/bin/bash\nexit 1\n' > "$HOME/bin/crontab"
cat > "$HOME/bin/ssh" <<'STUB'
#!/usr/bin/env bash
set -eu
cmd="${!#}"
[[ "$cmd" == status ]] || { echo "НЕОЖИДАННАЯ КОМАНДА SSH" >&2; exit 93; }
# Без -n настоящий ssh вправе прочитать переданный stdin. В старом Bash -s
# эта команда собирает непрочитанный остаток скрипта и возвращает успех.
if [[ " $* " != *' -n '* ]]; then cat >/dev/null; fi
[[ "$(cat "$LAB/domain")" != unknown ]] || exit 1
printf 'domain=%s port=4201\nhome=up\noffice=up\n' "$(cat "$LAB/domain")"
STUB
cat > "$HOME/bin/docker" <<'STUB'
#!/usr/bin/env bash
set -eu
echo "docker $*" >> "$LAB/commands"
case "$1" in
  ps) printf 'datacore-backend\ndatacore-mongo\n'; if [[ -f "$LAB/crm" ]]; then echo kppdf-backend; fi ;;
  stop|start)
    [[ "$2" == datacore-backend ]]
    echo "$1" > "$LAB/running" ;;
  exec)
    shift
    if [[ "$1" == datacore-backend ]]; then [[ "$2 $3" == 'printenv HA_SELF' ]] && cat "$LAB/self"; exit; fi
    interactive=0
    if [[ "$1" == -i ]]; then interactive=1; shift; fi
    [[ "$1" == datacore-mongo && "$2" == sh ]]
    shift
    if [[ "$*" == *mongorestore* || "$*" == *'cat > "$f"'* ]]; then
      [[ "$interactive" == 1 ]]
    else
      [[ "$interactive" == 0 || "${C330_LEGACY_TRANSPORT:-0}" == 1 ]]
    fi
    export MONGO_INITDB_ROOT_USERNAME=test MONGO_INITDB_ROOT_PASSWORD=test
    exec "$@" ;;
  compose)
    if [[ " $* " == *' build backend '* ]]; then
      [[ ! -f "$LAB/buildfail" ]] || exit 8
      cp "$LAB/newimage" "$LAB/candidate"
    else
      [[ " $* " == *' up -d --no-deps --force-recreate --no-build --pull never backend '* ]]
      if [[ -f "$LAB/wrong-image" && "$(cat "$LAB/tag")" == "$(cat "$LAB/newimage")" ]]; then
        cp "$LAB/oldimage" "$LAB/active"
      else
        cp "$LAB/tag" "$LAB/active"
      fi
      echo start > "$LAB/running"
    fi ;;
  image)
    if [[ "$2" == inspect && "$3" == --format ]]; then
      cat "$LAB/candidate"
    elif [[ "$2" == inspect ]]; then
      [[ "$3" == "$(cat "$LAB/active")" ]]
      if [[ -f "$LAB/writer-publish-fail" && "$3" == "$(cat "$LAB/newimage")" ]]; then exit 8; fi
    fi ;;
  tag)
    if [[ "$3" == dc-backend:local ]]; then echo "$2" > "$LAB/tag"; fi ;;
  inspect)
    case "$3" in
      '{{.Image}}') cat "$LAB/active" ;;
      '{{.Config.Image}}') echo dc-backend:local ;;
      *project*) echo data-core ;;
      *) exit 92 ;;
    esac ;;
  *) echo "НЕОЖИДАННЫЙ DOCKER: $*" >&2; exit 93 ;;
esac
STUB
cat > "$HOME/bin/mongo" <<'STUB'
#!/usr/bin/env bash
set -eu
expr="${!#}"
case "$expr" in
  *'print(d&&d.role)'*) cat "$LAB/db/role" ;;
  *'d.role+":"+d.mode'*) printf '%s:%s\n' "$(cat "$LAB/db/role")" "$(cat "$LAB/db/mode")" ;;
  *'db.backuptargets.find().sort'*)
    cat "$LAB/db/backuptargets" ;;
  *'d.scheduleRuntime===undefined'*) cat "$LAB/db/runtime" ;;
  *'var file='*)
    file="$(sed -n 's/.*var file="\([^"]*\)".*/\1/p' <<<"$expr")"
    [[ "$expr" == *'u.$set.scheduleRuntime=r'* && "$expr" == *'scheduleRuntime:1'* ]]
    cat "$file" > "$LAB/db/runtime"
    echo standby > "$LAB/db/role"
    sed -n 's/.*mode="\([^"]*\)";.*/\1/p' <<<"$expr" > "$LAB/db/mode"
    if [[ -f "$LAB/targets-change" ]]; then echo changed > "$LAB/db/backuptargets"; fi
    if [[ -f "$LAB/change-owner" ]]; then echo unknown > "$LAB/domain"; fi ;;
  *'renameCollection:'*) : ;;
  *'getCollectionNames()'*) printf '["users","app_control_state"]\n' ;;
  *'var pairs='*) printf 'users=%s\n' "$(cat "$LAB/db/users")" ;;
  *) echo "НЕОЖИДАННЫЙ MONGO" >&2; exit 92 ;;
esac
STUB
cat > "$HOME/bin/mongorestore" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ " $* " == *' --nsInclude datacore.* '* ]]
if [[ " $* " == *' --nsExclude datacore.backuptargets '* ]]; then
  tar -xzf - -C "$LAB/db" --exclude=./backuptargets
else
  [[ " $* " != *' --nsExclude '* ]]
  tar -xzf - -C "$LAB/db"
fi
STUB
cat > "$HOME/bin/mongodump" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ " $* " != *' --excludeCollection '* ]]
tar -czf - -C "$LAB/db" .
STUB
cat > "$HOME/bin/curl" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ "$(cat "$LAB/running")" == start ]] || exit 7
if [[ -f "$LAB/healthfail" && "$(cat "$LAB/active")" == "$(cat "$LAB/newimage")" ]]; then exit 7; fi
case "${!#}" in
  http://test/api/health/ready) echo 200 ;;
  http://test/app/version.json) cat "$DC/backend/pwa/version.json" ;;
  *) echo 'НЕОЖИДАННЫЙ URL' >&2; exit 93 ;;
esac
STUB
cat > "$HOME/bin/rsync" <<'STUB'
#!/usr/bin/env bash
set -eu
dest="${!#}"; n=$(( $# - 1 )); src="${!n}"
[[ "$src" != *:* && "$dest" != *:* ]]
cp -a "$src/." "$dest/"
STUB
printf '#!/bin/bash\nexit 0\n' > "$HOME/bin/sleep"
# В Git Bash утилиты flock нет; подменяем только результат получения прежней блокировки.
real_flock="$(command -v flock || true)"
cat > "$HOME/bin/flock" <<'STUB'
#!/usr/bin/env bash
[[ ! -f "$LAB/flock-busy" ]] || exit 1
[[ -z "$REAL_FLOCK" ]] || exec "$REAL_FLOCK" "$@"
STUB
export REAL_FLOCK="$real_flock"
chmod 755 "$HOME/bin/"*
export DC="$lab/target" PD="$lab/var" EXPECT_HOST PAPI=http://test
EXPECT_HOST="$(hostname)"
HELPERS="$base/deploy/ha/switch"
source "$HELPERS/release-artifact.sh"
source <(sed -n -e '/^peer_shell_quote()/p' -e '/^peer_pipeline()/,/^}/p' "$HELPERS/switch-watch.sh")
peer_vars() { :; }
peer() {
  local time=$1 cmd=$2 packet stdout fault="${TRANSPORT_FAULT:-}"
  if [[ -z "$fault" ]]; then timeout "$time" /bin/sh -c "$cmd"; return; fi
  packet="$(mktemp "$LAB/packet-XXXXXXXX")"; stdout="$(mktemp "$LAB/stdout-XXXXXXXX")"
  cat > "$packet"
  case "$fault" in
    eof0) return 0 ;;
    truncated)
      # Синтаксически допустимая первая часть: проверка одного bash -n пропустила бы её.
      sed '/^# Вызов на запасном/,$d' "$packet" | timeout "$time" /bin/sh -c "$cmd"
      return ;;
    syntax)
      printf '\nif\n' >> "$packet"
      local actual corrupt
      actual="$(sha256sum "$packet")"; corrupt="${actual%% *}"
      cmd="${cmd/$PIPELINE_HASH/$corrupt}"
      timeout "$time" /bin/sh -c "$cmd" < "$packet"
      return ;;
  esac
  timeout "$time" /bin/sh -c "$cmd" < "$packet" > "$stdout" || return "$?"
  case "$fault" in
    forged) sed 's/HA-STANDBY-V1 stage /HA-STANDBY-V1 apply /' "$stdout" ;;
    extra) cat "$stdout" "$stdout" ;;
    error_with_receipt) cat "$stdout"; return 8 ;;
    *) return 1 ;;
  esac
}
commit="$(printf '%040d' 2)"; old="$(printf '%040d' 1)"
echo "sha256:$(printf '%064d' 1)" > "$lab/oldimage"
echo "sha256:$(printf '%064d' 2)" > "$lab/newimage"
id=abc001
reset_case() {
  for f in "$DC" "$PD" "$lab/db" "$lab/in" "$lab/src"; do rm -rf -- "$f"; done
  rm -f "$lab/"{crm,buildfail,healthfail,change-owner,flock-busy,targets-change,wrong-image,writer-publish-fail}
  mkdir -p "$DC"/{backend/pwa,deploy} "$PD/switch" "$lab"/{db,in,src/backend/pwa,src/deploy}
  export EXPECT_SELF="$1"; echo "$1" > "$lab/self"
  if [[ "$1" == home ]]; then echo office > "$lab/domain"; else echo home > "$lab/domain"; fi
  touch "$PD/switch/.lock"
  printf 'HA_SELF=%s\nHA_VPS_SSH=test-vps\n' "$1" > "$PD/switch/bridge.env"
  printf 'standby\n' > "$lab/db/role"; printf 'main\n' > "$lab/in/role"
  printf 'normal\n' > "$lab/db/mode"; printf 'normal\n' > "$lab/in/mode"
  printf '{"lastAttemptAt":"local"}\n' > "$lab/db/runtime"; printf '{"lastAttemptAt":"source"}\n' > "$lab/in/runtime"
  printf 'local-%s\n' "$1" > "$lab/db/backuptargets"; echo sent > "$lab/in/backuptargets"
  echo old > "$lab/db/config"; echo new > "$lab/in/config"; echo 7 > "$lab/db/users"; echo 9 > "$lab/in/users"
  echo '{"v":"1111","n":1}' > "$DC/backend/pwa/version.json"
  echo '{"v":"2222","n":2}' > "$lab/src/backend/pwa/version.json"
  echo old > "$DC/deploy/content"; echo new > "$lab/src/deploy/content"
  echo old > "$DC/docker-compose.prod.yml"; echo new > "$lab/src/docker-compose.prod.yml"
  cp "$lab/oldimage" "$lab/active"; cp "$lab/oldimage" "$lab/tag"; echo start > "$lab/running"
  echo "$old" > "$DC/.release-commit"
  printf '%s %s\n' "$old" "$(cat "$lab/oldimage")" > "$DC/.receive-replay-writer"
  : > "$lab/commands"
  mkdir "$DC/.ha-stage-$id"
  tar -czf "$DC/.ha-stage-$id/release.tgz" -C "$lab/src" .
  hash="$(release_digest "$DC/.ha-stage-$id/release.tgz")"
  tar -czf "$DC/.ha-stage-$id/incoming.archive.gz" -C "$lab/in" .
}
call_peer() {
  local action=$1 scope="${2:-both}" counts="${3:-users=9}"
  local ID=$id COMMIT=$commit DIGEST=$hash PWA_HASH=2222 PIPELINE_HASH
  if [[ "$action" == stage ]]; then counts=''; fi
  if [[ "$scope" == data ]]; then COMMIT=''; DIGEST=''; PWA_HASH=''; fi
  PIPELINE_HASH="$(cat "$HELPERS/release-artifact.sh" "$HELPERS/standby-release.sh" | sha256sum)"
  PIPELINE_HASH="${PIPELINE_HASH%% *}"
  peer_pipeline "$action" "$scope" "${4:-normal}" "$counts" 30 > "$lab/result" 2>&1
}
ok() { "$@" || { cat "$lab/result"; echo "СБОЙ: $*" >&2; exit 1; }; }
reject() { if "$@"; then cat "$lab/result"; echo "Ожидался отказ: $*" >&2; exit 1; fi; }
old_ok() {
  [[ "$(cat "$DC/.release-commit")" == "$old" && "$(cat "$DC/deploy/content")" == old && "$(cat "$lab/db/config")" == old && "$(cat "$lab/db/users")" == 7 &&
     "$(cat "$DC/.receive-replay-writer")" == "$old $(cat "$lab/oldimage")" &&
     "$(cat "$lab/db/runtime")" == '{"lastAttemptAt":"local"}' && "$(cat "$lab/db/role")" == standby && "$(cat "$lab/active")" == "$(cat "$lab/oldimage")" && "$(cat "$lab/running")" == start ]]
}
if [[ -n "${C330_LEGACY_RECEIVER_DIR:-}" ]]; then
  reset_case office
  # Воспроизводим ровно исходный способ: два неизменённых файла через bash -s.
  if ! cat "$C330_LEGACY_RECEIVER_DIR/release-artifact.sh" "$C330_LEGACY_RECEIVER_DIR/standby-release.sh" |
    C330_LEGACY_TRANSPORT=1 /bin/sh -c 'exec bash -s -- "$@"' -- stage "$id" both "$commit" "$hash" 2222 normal '' > "$lab/result" 2>&1; then
    cat "$lab/result"
    exit 1
  fi
  if [[ -e "$DC/.ha-stage-$id/prepared" || "$(cat "$lab/db/users")" != 7 ]]; then
    echo 'Не воспроизвёлся ранний выход до stage' >&2
    cat "$lab/result"
    exit 1
  fi
  echo 'BASELINE — нулевой код при вычитанном stdin, без stage и без изменения данных'
fi
for fault in eof0 truncated syntax forged extra error_with_receipt; do
  reset_case office
  TRANSPORT_FAULT="$fault" reject call_peer stage
  [[ "$(cat "$lab/db/users")" == 7 ]]
  if [[ "$fault" == eof0 || "$fault" == truncated || "$fault" == syntax ]]; then
    [[ ! -e "$DC/.ha-stage-$id/prepared" && ! -s "$lab/commands" ]]
  fi
  echo "PASS — обработчик отклонил транспортный сбой $fault"
done
for self in office home; do
  reset_case "$self"
  ok call_peer stage
  ok old_ok
  if grep -Eq 'docker (stop|start)| up -d ' "$lab/commands"; then exit 1; fi
  ok call_peer apply
  [[ "$(cat "$DC/.release-commit")" == "$commit" && "$(cat "$lab/db/config")" == new && "$(cat "$lab/db/users")" == 9 && "$(cat "$lab/db/runtime")" == '{"lastAttemptAt":"local"}' && "$(cat "$lab/db/role")" == standby ]]
  [[ "$(release_digest "$DC/.ha-releases/$commit/release.tgz")" == "$hash" &&
     "$(cat "$lab/db/backuptargets")" == "local-$self" &&
     "$(cat "$DC/.receive-replay-writer")" == "$commit $(cat "$lab/newimage")" ]]
  echo "PASS — данные, runtime и принятый архив на $self"
  reset_case "$self"
  ok call_peer apply data users=9 readonly
  [[ "$(cat "$DC/.ha-operation/owner")" == "peer-$id" && -f "$DC/.ha-operation/switch-ready" ]]
  [[ "$(cat "$lab/db/mode")" == readonly && "$(cat "$lab/db/users")" == 9 ]]
  release_operation_lock "$DC" "peer-$id"
  echo "PASS — квитанция readonly не ждёт завершения keeper на $self"
done
reset_case office; ok call_peer apply data
[[ "$(cat "$DC/.release-commit")" == "$old" && "$(cat "$lab/db/config")" == new &&
   "$(cat "$lab/db/runtime")" == '{"lastAttemptAt":"local"}' &&
   "$(cat "$DC/.receive-replay-writer")" == "$old $(cat "$lab/oldimage")" ]]
echo 'PASS — только данные'
for fault in domain role crm digest buildfail flock-busy; do
  reset_case office
  case "$fault" in domain) echo unknown > "$lab/domain";; role) echo main > "$lab/db/role";; crm) touch "$lab/crm";; digest) hash="$(printf '%064d' 1)";; buildfail|flock-busy) touch "$lab/$fault";; esac
  reject call_peer stage
  [[ "$(cat "$lab/db/config")" == old && "$(cat "$DC/.release-commit")" == "$old" ]]
  if grep -Eq 'docker stop| up -d ' "$lab/commands"; then exit 1; fi
  echo "PASS — отказ до остановки при $fault"
done
# На Linux используем реальный flock и тот же транспорт, что на сервере.
if [[ -n "$REAL_FLOCK" ]]; then
  start_watcher() {
    rm -f "$lab/watcher-held" "$lab/watcher-free"
    (
      exec 8<"$PD/switch/.lock"
      "$REAL_FLOCK" -n 8
      touch "$lab/watcher-held"
      until [[ -e "$lab/watcher-free" ]]; do /bin/sleep .02; done
    ) &
    watcher=$!
    for _ in {1..100}; do
      [[ ! -e "$lab/watcher-held" ]] || return 0
      /bin/sleep .02
    done
    return 1
  }
  wait_for_peer() {
    for _ in {1..100}; do
      [[ ! -f "$DC/.ha-operation/owner" ]] || return 0
      /bin/sleep .02
    done
    return 1
  }
  free_watcher() { touch "$lab/watcher-free"; wait "$watcher"; }

  for fault in none queue domain timeout watch-busy switch-ready watch-held; do
    reset_case home
    start_watcher
    call_peer stage & receiver=$!
    wait_for_peer
    [[ "$(cat "$DC/.ha-operation/owner")" == "peer-$id" ]]
    [[ ! -e "$DC/.ha-stage-$id/source" ]]
    case "$fault" in
      queue) printf keep > "$PD/switch/pending-terminal"; reject wait "$receiver"
        [[ "$(cat "$PD/switch/pending-terminal")" == keep ]]
        reject "$REAL_FLOCK" -n "$PD/switch/.lock" true
        free_watcher ;;
      domain) printf 'unknown\n' > "$lab/domain"; free_watcher; reject wait "$receiver" ;;
      timeout) reject wait "$receiver"
        grep -Eq '^HA-STAGE-LOCK result=busy seconds=20$' "$lab/result"
        reject "$REAL_FLOCK" -n "$PD/switch/.lock" true
        free_watcher ;;
      watch-busy|switch-ready|watch-held)
        printf preserve > "$DC/.ha-operation/$fault"
        reject wait "$receiver"
        [[ "$(cat "$DC/.ha-operation/$fault")" == preserve &&
           "$(cat "$DC/.ha-operation/owner")" == "peer-$id" ]]
        reject "$REAL_FLOCK" -n "$PD/switch/.lock" true
        free_watcher
        rm "$DC/.ha-operation/$fault"
        release_operation_lock "$DC" "peer-$id"
        ;;
      none) free_watcher; ok wait "$receiver"; [[ -f "$DC/.ha-stage-$id/prepared" ]] ;;
    esac
    [[ ! -e "$DC/.ha-operation" ]]
    if [[ "$fault" != none ]]; then
      [[ ! -e "$DC/.ha-stage-$id" ]]
      ! grep -q ' build ' "$lab/commands"
      ! grep -q '^HA-STANDBY-V1 ' "$lab/result"
    fi
    old_ok
  done

  for link in gate owner; do
    reset_case home
    start_watcher
    call_peer stage & receiver=$!
    wait_for_peer
    if [[ "$link" == gate ]]; then
      mv "$DC/.ha-operation" "$lab/saved-gate"
      ln -s "$lab/saved-gate" "$DC/.ha-operation"
    else
      mv "$DC/.ha-operation/owner" "$lab/saved-owner"
      ln -s "$lab/saved-owner" "$DC/.ha-operation/owner"
    fi
    reject wait "$receiver"
    [[ "$(cat "$DC/.ha-operation/owner")" == "peer-$id" && ! -e "$DC/.ha-stage-$id" ]]
    reject "$REAL_FLOCK" -n "$PD/switch/.lock" true
    free_watcher
    old_ok
  done

  reset_case home
  # Занимаем watch-held непосредственно перед стартом keeper под уже захваченным flock.
  export REAL_NOHUP="$(command -v nohup)"
  cat > "$HOME/bin/nohup" <<'STUB'
#!/usr/bin/env bash
printf foreign > "$DC/.ha-operation/watch-held"
exec "$REAL_NOHUP" "$@"
STUB
  chmod 700 "$HOME/bin/nohup"
  reject call_peer stage
  rm "$HOME/bin/nohup"
  [[ "$(cat "$DC/.ha-operation/watch-held")" == foreign && ! -e "$DC/.ha-stage-$id" ]]
  "$REAL_FLOCK" -n "$PD/switch/.lock" true
  old_ok

  reset_case home
  cat > "$lab/keeper-delay" <<'STUB'
delay_marker_write() {
  if [[ "$1" == *'>&8'* && ! -e "$LAB/keeper-delay-started" ]]; then
    touch "$LAB/keeper-delay-started"
    /bin/sleep .35
  fi
}
trap 'delay_marker_write "$BASH_COMMAND"' DEBUG
STUB
  cat > "$HOME/bin/nohup" <<'STUB'
#!/usr/bin/env bash
exec env BASH_ENV="$LAB/keeper-delay" "$REAL_NOHUP" "$@"
STUB
  chmod 700 "$HOME/bin/nohup"
  ok call_peer stage
  [[ -f "$lab/keeper-delay-started" && -f "$DC/.ha-stage-$id/prepared" ]]
  rm "$HOME/bin/nohup"
  old_ok

  reset_case home
  start_watcher
  cat "$HELPERS/release-artifact.sh" "$HELPERS/standby-release.sh" > "$lab/term-receiver.sh"
  bash "$lab/term-receiver.sh" stage "$id" both "$commit" "$hash" 2222 normal '' > "$lab/result" 2>&1 &
  receiver=$!
  wait_for_peer
  kill -TERM "$receiver"
  reject wait "$receiver"
  [[ ! -e "$DC/.ha-stage-$id" && ! -e "$DC/.ha-operation" ]]
  ! grep -q '^HA-STANDBY-V1 ' "$lab/result"
  reject "$REAL_FLOCK" -n "$PD/switch/.lock" true
  free_watcher
  old_ok

  for target in office home; do
    reset_case "$target"
    if [[ "$target" == home ]]; then ok call_peer stage; fi
    start_watcher
    started=$SECONDS
    if [[ "$target" == office ]]; then reject call_peer stage; else reject call_peer apply; fi
    (( SECONDS - started < 5 ))
    grep -q 'Мост запасного уже выполняет работу' "$lab/result"
    reject "$REAL_FLOCK" -n "$PD/switch/.lock" true
    free_watcher
    [[ ! -e "$DC/.ha-operation" ]]
    old_ok
  done
  echo 'PASS — режим подготовки Home ждёт watcher, очередь, маркеры, TERM, смена домена и таймаут останавливают приём, Office и apply отказывают сразу'
fi

reset_case office; rm "$DC/.receive-replay-writer"; reject call_peer stage
[[ "$(cat "$lab/db/config")" == old && ! -e "$DC/.receive-replay-writer" ]]
echo 'PASS — отсутствие текущей квитанции writer останавливает stage'
reset_case office; ok call_peer stage; cp "$lab/oldimage" "$lab/candidate"; reject call_peer apply
ok old_ok
echo 'PASS — смена подготовленного образа отклонена до остановки'
reset_case office; ok call_peer stage; echo "$commit" > "$DC/.release-commit"; reject call_peer apply
[[ "$(cat "$lab/db/config")" == old ]]; echo 'PASS — смена отметки между сборкой и активацией'
for fault in health counts targets wrong-image writer-publish-fail; do
  reset_case home; ok call_peer stage
  case "$fault" in
    health) touch "$lab/healthfail"; reject call_peer apply ;;
    targets) touch "$lab/targets-change"; reject call_peer apply ;;
    wrong-image|writer-publish-fail) touch "$lab/$fault"; reject call_peer apply ;;
    counts) reject call_peer apply both users=20 ;;
  esac
  ok old_ok
  [[ ! -e "$DC/.ha-operation" && "$(cat "$lab/db/backuptargets")" == local-home ]]
  saved_target="$(tar -xOzf "$(find "$PD/switch" -name 'before-switch-*.archive.gz' -print -quit)" ./backuptargets)"
  [[ "$saved_target" == local-home ]]
  echo "PASS — подтверждённый откат после $fault"
done
reset_case office; ok call_peer stage; touch "$lab/change-owner"; reject call_peer apply
[[ -d "$DC/.ha-operation" && "$(cat "$lab/running")" == stop ]]
echo 'PASS — неизвестный владелец запрещает запуск и мутацию для отката'
reset_case home; take_operation_lock "$DC" test-release
reject call_peer apply
[[ "$(cat "$DC/.ha-operation/owner")" == test-release && "$(cat "$lab/db/config")" == old ]]
echo 'PASS — взаимоисключение с выпуском'
