#!/usr/bin/env bash
# Проверяем реальный Linux flock без выпуска и сети.
set -euo pipefail
[[ "$(uname -s)" == Linux ]] || exit 2
cd "$(dirname "$0")/../.."
. deploy/ha/switch/release-artifact.sh
lab="$(mktemp -d)"
trap 'for job in $(jobs -pr); do kill "$job" 2>/dev/null || true; done; rm -rf -- "$lab"' EXIT
dc="$lab/dc"; sw="$lab/switch"; owner=release-test
mkdir "$dc" "$sw"
touch "$sw/.lock"

deny() {
  if "$@"; then echo 'Неожиданный захват flock' >&2; exit 1; fi
}
fast_deny() {
  local elapsed=$SECONDS
  deny "$@"
  (( SECONDS - elapsed < 3 ))
}
assert_free() { flock -n "$sw/.lock" true; }
assert_busy() { deny flock -n "$sw/.lock" true; }
assert_no_claim() { [[ ! -e "$dc/.ha-operation" ]]; }
wait_for_file() {
  for _ in {1..100}; do
    [[ -e "$1" ]] && return 0
    sleep .02
  done
  return 1
}
start_holder() {
  rm -f "$lab/held" "$lab/free"
  (
    exec 8<"$sw/.lock"
    flock -n 8
    touch "$lab/held"
    until [[ -e "$lab/free" ]]; do sleep .02; done
  ) &
  holder=$!
  wait_for_file "$lab/held"
}
free_holder() { touch "$lab/free"; wait "$holder"; }

start_holder
hold_watch_lock "$dc" "$sw" "$owner" release &
release_pid=$!
sleep .35
assert_no_claim
kill -0 "$release_pid"
free_holder
wait "$release_pid"
[[ "$(cat "$dc/.ha-operation/owner")" == "$owner" ]]
assert_busy
release_operation_lock "$dc" "$owner"
assert_free
assert_no_claim
echo 'PASS — короткий опрос освобождает flock, keeper сохраняет захват до отмены owner'

start_holder
for name in request current; do
  printf keep > "$sw/$name"
  fast_deny hold_watch_lock "$dc" "$sw" "$owner" release
  [[ "$(cat "$sw/$name")" == keep ]]
  rm "$sw/$name"
done
assert_no_claim
hold_watch_lock "$dc" "$sw" "$owner" release &
release_pid=$!
sleep .2
kill -0 "$release_pid"
printf arriving > "$sw/request"
deny wait "$release_pid"
[[ "$(cat "$sw/request")" == arriving ]]
rm "$sw/request"
assert_no_claim
hold_watch_lock "$dc" "$sw" "$owner" release &
release_pid=$!
sleep .2
kill -0 "$release_pid"
assert_no_claim
take_operation_lock "$dc" bridge-abcdef
printf work > "$sw/current"
deny wait "$release_pid"
[[ "$(cat "$dc/.ha-operation/owner")" == bridge-abcdef && "$(cat "$sw/current")" == work ]]
free_holder
release_operation_lock "$dc" bridge-abcdef
rm "$sw/current"
assert_free
echo 'PASS — ожидающая и принятая заявка останавливают выпуск, owner HA сохраняется'

start_holder
take_operation_lock "$dc" peer-abcdef
fast_deny hold_watch_lock "$dc" "$sw" peer-abcdef
[[ "$(cat "$dc/.ha-operation/owner")" == peer-abcdef ]]
release_operation_lock "$dc" peer-abcdef
start=$SECONDS
deny hold_watch_lock "$dc" "$sw" "$owner" release
(( SECONDS - start >= 3 && SECONDS - start <= 7 ))
assert_no_claim
free_holder
sleep .2
assert_free
assert_no_claim
echo 'PASS — резерв отказывает сразу, выпуск ограничен по времени, позднего захвата нет'

start_holder
hold_watch_lock "$dc" "$sw" "$owner" release &
release_pid=$!
sleep .25
mv "$sw/.lock" "$lab/old-lock"
touch "$sw/.lock"
free_holder
deny wait "$release_pid"
assert_no_claim
assert_free
rm "$sw/.lock"
ln -s "$lab/old-lock" "$sw/.lock"
fast_deny hold_watch_lock "$dc" "$sw" "$owner" release
[[ -L "$sw/.lock" && -f "$lab/old-lock" ]]
rm "$sw/.lock"
fast_deny hold_watch_lock "$dc" "$sw" "$owner" release
[[ ! -e "$sw/.lock" ]]
echo 'PASS — подмена inode, ссылка и отсутствие штатного lock блокируют выпуск'

touch "$sw/.lock"
stage_owner=peer-abc001
take_operation_lock "$dc" "$stage_owner"
start_holder
start=$SECONDS
deny hold_watch_lock "$dc" "$sw" "$stage_owner" peer-stage 2>"$lab/stage-log"
grep -Eq '^HA-STAGE-LOCK result=busy seconds=20$' "$lab/stage-log"
(( SECONDS - start >= 19 && SECONDS - start <= 23 ))
[[ "$(cat "$dc/.ha-operation/owner")" == "$stage_owner" && ! -e "$dc/.ha-operation/watch-held" ]]
assert_busy
free_holder
assert_free
release_operation_lock "$dc" "$stage_owner"
assert_no_claim
echo 'PASS — подготовка не захватывает чужой flock после истечения 20 секунд'

# Моделируем вытеснение после захвата: ядро взяло настоящий flock, но ответ пришёл поздно.
real_flock="$(command -v flock)"
mkdir "$lab/delayed"
cat > "$lab/delayed/flock" <<'STUB'
#!/usr/bin/env bash
"$REAL_FLOCK" "$@" || exit "$?"
/bin/sleep 21
STUB
chmod 700 "$lab/delayed/flock"
take_operation_lock "$dc" "$stage_owner"
deny env PATH="$lab/delayed:$PATH" REAL_FLOCK="$real_flock" bash -c '
  . deploy/ha/switch/release-artifact.sh
  hold_watch_lock "$1" "$2" "$3" peer-stage
' _ "$dc" "$sw" "$stage_owner" 2>"$lab/stage-log"
grep -Eq '^HA-STAGE-LOCK result=busy seconds=2[0-9]$' "$lab/stage-log"
[[ ! -e "$dc/.ha-operation/watch-held" ]]
assert_free
release_operation_lock "$dc" "$stage_owner"
assert_no_claim
echo 'PASS — поздний успех flock не запускает keeper и освобождает только собственный fd'

for fault in request current pending-terminal owner inode term; do
  take_operation_lock "$dc" "$stage_owner"
  start_holder
  hold_watch_lock "$dc" "$sw" "$stage_owner" peer-stage 2>"$lab/stage-log" &
  stage_pid=$!
  /bin/sleep .25
  kill -0 "$stage_pid"
  case "$fault" in
    request|current|pending-terminal)
      ln -s "$lab/absent" "$sw/$fault"
      deny wait "$stage_pid"
      [[ -L "$sw/$fault" ]]
      rm "$sw/$fault"
      ;;
    owner)
      printf 'peer-abc002\n' > "$dc/.ha-operation/owner"
      deny wait "$stage_pid"
      [[ "$(cat "$dc/.ha-operation/owner")" == peer-abc002 ]]
      release_operation_lock "$dc" peer-abc002
      ;;
    inode)
      mv "$sw/.lock" "$lab/stage-old-lock"
      touch "$sw/.lock"
      deny wait "$stage_pid"
      assert_free
      deny flock -n "$lab/stage-old-lock" true
      ;;
    term)
      kill -TERM "$stage_pid"
      deny wait "$stage_pid"
      ;;
  esac
  [[ ! -e "$dc/.ha-operation/watch-held" ]]
  if [[ "$fault" != inode ]]; then assert_busy; fi
  free_holder
  assert_free
  if [[ "$fault" != owner ]]; then release_operation_lock "$dc" "$stage_owner"; fi
  assert_no_claim
done
echo 'PASS — очередь, чужой owner, замена inode и TERM прекращают ожидание без снятия чужого flock'

mkdir "$lab/bin"
cat > "$lab/bin/nohup" <<'STUB'
#!/usr/bin/env bash
exec /bin/sleep 30
STUB
chmod 700 "$lab/bin/nohup"
deny env PATH="$lab/bin:$PATH" bash -c '. deploy/ha/switch/release-artifact.sh; hold_watch_lock "$1" "$2" "$3" release' _ "$dc" "$sw" "$owner"
assert_no_claim
assert_free
echo 'PASS — отсутствие подтверждения keeper завершает дочерний процесс и освобождает flock'
