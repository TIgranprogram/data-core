#!/usr/bin/env bash
# Служебные функции штатного выпуска и моста. Архив может создать только release.sh.
release_digest() { sha256sum "$1" | cut -d ' ' -f1; }

# Команда SSH принимает только данные скрипта. Bash запускается после SHA и проверки синтаксиса.
receive_standby_payload() (
  set -euo pipefail
  umask 077
  local expected=$1 payload actual
  shift
  [[ "$expected" =~ ^[a-f0-9]{64}$ ]] || exit 73
  payload="$(mktemp -d)" || exit 73
  trap 'rm -f -- "$payload/script"; rmdir -- "$payload"' EXIT
  trap 'exit 72' HUP INT TERM
  cat > "$payload/script" || exit 73
  actual="$(sha256sum "$payload/script")" || exit 73
  [[ "${actual%% *}" == "$expected" ]] || { echo 'Сценарий запасного получен не полностью.' >&2; exit 73; }
  bash -n "$payload/script" || exit 73
  bash "$payload/script" "$@" </dev/null
)

# stdout операции резервируем для единственной квитанции, диагностика идёт в stderr.
standby_receipt() {
  printf 'HA-STANDBY-V1 %s %s %s %s %s %s %s\n' "$1" "$2" "$3" "$7" "${4:--}" "${5:--}" "${6:--}"
}

replicated_count_collections() {
  local required=(users salesorders incomes materials stockmovements supplyrequests storageitems productpassports)
  local -a configured result=()
  local collection
  local -A seen=()
  read -r -a configured <<< "$1"
  for collection in "${required[@]}" "${configured[@]}"; do
    [[ "$collection" =~ ^[a-zA-Z0-9_]+$ ]] || return 1
    case "$collection" in
      backuptargets|app_control_*|auditlogs|security_events|clienterrors|devlog_*|idempotency_records) continue ;;
    esac
    [[ -z "${seen[$collection]:-}" ]] || continue
    seen[$collection]=1
    result+=("$collection")
  done
  printf '%s\n' "${result[*]}"
}

valid_replicated_counts() {
  local counts=$2 i
  local -a names pairs
  [[ "$counts" =~ ^[a-zA-Z0-9_]+=[0-9]+(,[a-zA-Z0-9_]+=[0-9]+)*$ ]] || return 1
  read -r -a names <<< "$1"
  IFS=, read -r -a pairs <<< "$counts"
  [[ "${#names[@]}" -eq "${#pairs[@]}" ]] || return 1
  for i in "${!names[@]}"; do
    [[ "${pairs[i]}" =~ ^"${names[i]}"=[0-9]+$ ]] || return 1
  done
}

publish_artifact() (
  set -euo pipefail
  local dc="$1" archive="$2" commit="$3" hash="$4" version="$5"
  [[ "$commit" =~ ^[a-f0-9]{40}$ && "$hash" =~ ^[a-f0-9]{64}$ && "$version" =~ ^[a-f0-9]{4,40}$ ]] || exit 1
  [[ "$(release_digest "$archive")" == "$hash" ]] || exit 1
  local catalog="$dc/.ha-releases" tmp final
  mkdir -p "$catalog" || exit 1
  final="$catalog/$commit"
  if [[ -e "$final" ]]; then
    [[ "$(cat "$final/manifest")" == "$commit $hash $version" ]] || exit 1
    [[ "$(release_digest "$final/release.tgz")" == "$hash" ]] || exit 1
  else
    tmp="$(mktemp -d "$catalog/.publish-XXXXXXXX")" || exit 1
    trap 'rm -rf -- "$tmp"' EXIT
    cp -- "$archive" "$tmp/release.tgz" || exit 1
    [[ "$(release_digest "$tmp/release.tgz")" == "$hash" ]] || exit 1
    printf '%s %s %s\n' "$commit" "$hash" "$version" > "$tmp/manifest" || exit 1
    chmod 444 "$tmp/manifest" "$tmp/release.tgz" || exit 1
    mv -T "$tmp" "$final" || exit 1
  fi
  printf '%s\n' "$commit" > "$dc/.release-commit.tmp" && mv -f "$dc/.release-commit.tmp" "$dc/.release-commit"

)

# Под общей блокировкой хоста. Оставляем текущий, три последних и версии доступных откатов.
rotate_artifacts() (
  local dc="$1" current path commit old meta
  current="$(cat "$dc/.release-commit")" || exit 1
  while read -r path; do
    commit="${path##*/}"
    [[ "$commit" =~ ^[0-9a-f]{40}$ && "$commit" != "$current" ]] || continue
    for old in "$dc"/backend.prev-*; do
      [[ -d "$old" ]] || continue
      meta="$dc/.rollback-${old##*prev-}"
      if [[ -f "$meta" ]] && grep -Fqx "release=$commit" "$meta"; then continue 2; fi
    done
    rm -f -- "$path/manifest" "$path/release.tgz" && rmdir -- "$path"
  done < <(find "$dc/.ha-releases" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' | sort -rn | tail -n +4 | cut -d ' ' -f2-)
)

owns_switch_cron() {
  local watcher='(^|[[:blank:]])(/(usr/)?bin/)?bash[[:blank:]]+/opt/data-core/deploy/ha/switch/switch-watch\.sh([[:blank:]]|$)'
  crontab -l 2>/dev/null | awk '!/^[[:blank:]]*#/' | grep -E "$watcher" >/dev/null
}

# На Linux только владелец sticky-каталога, владелец файла или root может снять заявку.
# UID и первичная группа берутся на хосте в контексте пользователя, которому ставится cron.
switch_queue_dir() (
  local dir="$1" action="$2" owner actual
  [[ "$action" == setup || "$action" == repair || "$action" == check ]] || exit 1
  owner="$(id -u):$(id -g)"
  [[ "$owner" =~ ^[0-9]+:[0-9]+$ && ! -L "$dir" ]] || exit 1
  if [[ "$action" == setup && ! -e "$dir" ]]; then
    mkdir -m 1777 -- "$dir" 2>/dev/null ||
      sudo -n install -d -m 1777 -o "${owner%:*}" -g "${owner#*:}" -- "$dir" || exit 1
  fi
  [[ -d "$dir" ]] || { echo "Нет каталога заявок $dir" >&2; exit 1; }
  if [[ "$action" == setup ]]; then
    if [[ -e "$dir/alive" && "$(stat -c %u -- "$dir/alive")" != "${owner%:*}" ]] && ! owns_switch_cron; then
      echo "Уже работающий мост следует настраивать от владельца его crontab." >&2; exit 1
    fi
    [[ ! -L "$dir/.lock" ]] || exit 1
    # Docker мог впервые создать bind-каталог root:root 0755 до установки cron и его .lock.
    if [[ ! -e "$dir/.lock" && ! -w "$dir" ]]; then switch_queue_dir "$dir" repair || exit 1; fi
    if [[ -f "$dir/.lock" ]]; then exec 9<"$dir/.lock" || exit 1; else exec 9>>"$dir/.lock" || exit 1; fi
    flock -n 9 || { echo "Мост выполняет работу. Настройка каталога отложена." >&2; exit 1; }
  fi
  actual="$(stat -c '%u:%g:%a' -- "$dir")" || exit 1
  [[ "$actual" != "$owner:1777" ]] || exit 0
  if [[ "$action" == check ]]; then
    echo "Каталог заявок $dir имеет $actual. Для пользователя cron требуется $owner:1777." >&2
    exit 1
  fi
  if [[ "${actual%:*}" != "$owner" ]]; then
    if [[ "$EUID" == 0 || "${actual%%:*}" == "${owner%:*}" ]]; then
      chown -h -- "$owner" "$dir" || exit 1
    else
      sudo -n chown -h -- "$owner" "$dir" || {
        echo "Нужны права администратора для смены владельца каталога $dir на $owner." >&2; exit 1;
      }
    fi
  fi
  chmod 1777 -- "$dir" && [[ "$(stat -c '%u:%g:%a' -- "$dir")" == "$owner:1777" ]]
)

# При обновлении роль учётной записи подтверждает активная запись в её crontab.
# Другому пользователю выпуска каталог не переназначается.
check_upgrade_queue() {
  if owns_switch_cron; then switch_queue_dir "$1" check; fi
}

# Маркер на диске остаётся при SIGKILL/потере связи. До проверки незаконченной операции
# никакой второй процесс не начинает выкладку или восстановление на этом хосте.
take_operation_lock() {
  mkdir "$1/.ha-operation" 2>/dev/null || { echo 'Сервер занят выкладкой или переключением.' >&2; return 1; }
  if ! printf '%s\n' "$2" > "$1/.ha-operation/owner"; then
    rmdir "$1/.ha-operation" 2>/dev/null || echo 'Владелец операции не записан. Каталог замка требует проверки.' >&2
    return 1
  fi
}
# Выпуск уступает очереди и текущей работе моста. Включая висячие ссылки.
watch_release_idle() {
  [[ ! -e "$1/request" && ! -L "$1/request" && ! -e "$1/current" && ! -L "$1/current" ]]
}
# Эти маркеры принадлежат другим фазам HA: при обнаружении сохраняем операцию для сверки.
peer_stage_markers_clear() {
  [[ ! -e "$1/watch-busy" && ! -L "$1/watch-busy" &&
     ! -e "$1/switch-ready" && ! -L "$1/switch-ready" ]]
}
peer_stage_owns_gate() {
  [[ -d "$1" && ! -L "$1" && -f "$1/owner" && ! -L "$1/owner" &&
     "$(cat "$1/owner" 2>/dev/null)" == "$2" ]]
}
# Для подготовки кода на Дом проверяем очередь и свой маркер вместе с открытым inode.
watch_peer_stage_idle() {
  local sw=$1 gate=$2 owner=$3
  watch_release_idle "$sw" && peer_stage_owns_gate "$gate" "$owner" &&
    peer_stage_markers_clear "$gate" &&
    [[ ! -L "$sw" && -f "$sw/.lock" && ! -L "$sw/.lock" && /proc/self/fd/9 -ef "$sw/.lock" &&
       ! -e "$sw/pending-terminal" && ! -L "$sw/pending-terminal" ]]
}
# Keeper наследует уже захваченный fd. Он сохраняет замок при потере SSH до снятия owner.
hold_watch_lock() (
  local dc=$1 switch_dir=$2 owner=$3 mode=${4:-immediate}
  local gate="$1/.ha-operation" keeper='' created=0 i rc start deadline held
  [[ "$switch_dir" == /* && -d "$switch_dir" && ! -L "$switch_dir" && ! -L "$switch_dir/.lock" ]] || return 1
  case "$mode" in
    release)
      [[ "$owner" == release-* && ! -e "$gate" && ! -L "$gate" && -f "$switch_dir/.lock" ]] || return 1
      watch_release_idle "$switch_dir" && check_upgrade_queue "$switch_dir" || return 1
      exec 9<"$switch_dir/.lock" || return 1
      for i in {1..41}; do
        watch_release_idle "$switch_dir" && [[ ! -e "$gate" && ! -L "$gate" ]] || return 1
        if flock -n -E 75 9; then break; else rc=$?; fi
        [[ "$rc" == 75 && "$i" != 41 ]] || return 1
        /bin/sleep 0.1
      done
      [[ ! -L "$switch_dir/.lock" && /proc/self/fd/9 -ef "$switch_dir/.lock" ]] || return 1
      watch_release_idle "$switch_dir" || return 1
      ;;
    peer-stage)
      [[ "$owner" =~ ^peer-[a-f0-9]{6,32}$ && -f "$switch_dir/.lock" ]] || return 1
      exec 9<"$switch_dir/.lock" || return 1
      start=$SECONDS
      deadline=$((start + 20))
      while :; do
        if ! watch_peer_stage_idle "$switch_dir" "$gate" "$owner" ||
            [[ -e "$gate/watch-held" || -L "$gate/watch-held" ]]; then
          printf 'HA-STAGE-LOCK result=changed seconds=%s\n' "$((SECONDS - start))" >&2
          return 1
        fi
        if (( SECONDS >= deadline )); then
          printf 'HA-STAGE-LOCK result=busy seconds=%s\n' "$((SECONDS - start))" >&2
          return 1
        fi
        if flock -n -E 75 9; then
          if (( SECONDS < deadline )); then break; fi
          printf 'HA-STAGE-LOCK result=busy seconds=%s\n' "$((SECONDS - start))" >&2
          return 1
        else
          rc=$?
        fi
        if [[ "$rc" != 75 ]]; then
          printf 'HA-STAGE-LOCK result=error seconds=%s\n' "$((SECONDS - start))" >&2
          return 1
        fi
        /bin/sleep 0.1 || return 1
      done
      watch_peer_stage_idle "$switch_dir" "$gate" "$owner" || return 1
      ;;
    immediate)
      [[ "$(cat "$gate/owner" 2>/dev/null)" == "$owner" ]] || return 1
      exec 9>>"$switch_dir/.lock" || return 1
      flock -n 9 || return 1
      ;;
    *) return 1 ;;
  esac
  trap '
    if [[ -n "$keeper" ]]; then kill "$keeper" 2>/dev/null || true; wait "$keeper" 2>/dev/null || true; fi
    if (( created )); then release_operation_lock "$dc" "$owner"; fi
  ' EXIT
  trap 'exit 1' HUP INT TERM
  if [[ "$mode" == release ]]; then
    # Пока watcher держит flock, он может принять заявку. Не ставим owner раньше.
    take_operation_lock "$dc" "$owner" || return 1
    created=1
    watch_release_idle "$switch_dir" || return 1
  fi
  [[ "$(cat "$gate/owner" 2>/dev/null)" == "$owner" ]] && check_upgrade_queue "$switch_dir" || return 1
  nohup bash -c '
    cd -- "$1" || exit 1
    expected=$2
    [[ "$(cat owner 2>/dev/null)" == "$expected" ]] || exit 1
    trap '\''exit 1'\'' HUP INT TERM
    if [[ "$3" == peer-stage ]]; then
      [[ ! -L watch-held && ! -e watch-held ]] || exit 1
      set -o noclobber
      exec 8>watch-held || exit 1
      set +o noclobber
      trap '\''if [[ ! -L watch-held && /proc/self/fd/8 -ef watch-held ]]; then rm -f -- watch-held; fi'\'' EXIT
      printf "%s\n" "$$" >&8 || exit 1
    else
      trap '\''rm -f -- watch-held'\'' EXIT
      touch watch-held || exit 1
    fi
    while [[ "$(cat owner 2>/dev/null)" == "$expected" ]]; do /bin/sleep 1 9>&-; done
  ' hold-watch "$gate" "$owner" "$mode" </dev/null >/dev/null 2>&1 &
  keeper=$!
  for i in {1..50}; do
    kill -0 "$keeper" 2>/dev/null || return 1
    if [[ -f "$gate/watch-held" ]]; then
      if [[ "$mode" == peer-stage ]]; then
        [[ ! -L "$gate/watch-held" ]] || return 1
        held="$(cat "$gate/watch-held" 2>/dev/null)" || return 1
        # Между созданием маркера и записью PID он может быть пустым.
        if [[ -z "$held" ]]; then /bin/sleep 0.1; continue; fi
        [[ "$held" == "$keeper" ]] || return 1
      fi
      [[ "$(cat "$gate/owner" 2>/dev/null)" == "$owner" ]] || return 1
      if [[ "$mode" == release ]]; then watch_release_idle "$switch_dir" || return 1; fi
      if [[ "$mode" == peer-stage ]]; then
        watch_peer_stage_idle "$switch_dir" "$gate" "$owner" || return 1
        printf 'HA-STAGE-LOCK result=acquired seconds=%s\n' "$((SECONDS - start))" >&2
      fi
      trap - EXIT HUP INT TERM
      return 0
    fi
    /bin/sleep 0.1
  done
  return 1
)
release_operation_lock() {
  local gate="$1/.ha-operation" owner="$2" mode=${3:-normal} i
  if [[ "$mode" == peer-stage ]]; then
    peer_stage_owns_gate "$gate" "$owner" && peer_stage_markers_clear "$gate" || return 1
  else
    [[ "$(cat "$gate/owner" 2>/dev/null)" == "$owner" ]] || return 1
  fi
  rm -f "$gate/owner" || return 1
  for i in {1..50}; do
    [[ -e "$gate/watch-held" ]] || break
    /bin/sleep 0.1
  done
  if [[ "$mode" != peer-stage ]]; then rm -f "$gate/watch-busy" "$gate/switch-ready"; fi
  rmdir "$gate"
}
