#!/bin/bash
# backup.sh — MongoDB + uploads (Personal Data Core)
# Контур: datacore-mongo / БД datacore (адаптировано из kppdf 2026-10-17).
# Запуск на VM: cd /opt/data-core && bash deploy/synology/backup.sh
set -euo pipefail

OFFICE_RELEASE=0
case "$#:${1:-}" in
  0:) SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)" ;;
  2:--office-release)
    [[ "$2" == /* && -d "$2/deploy/synology" ]] || exit 1
    OFFICE_RELEASE=1
    SCRIPT_DIR="$2/deploy/synology" ;;
  *) echo "СТОП: неверный режим резервного копирования" >&2; exit 1 ;;
esac
readonly OFFICE_RELEASE
if [[ "$OFFICE_RELEASE" == 1 ]]; then umask 077; fi
# .env: сначала рядом со скриптом (как исторически настроено на VM), иначе — корневой .env,
# который пишет deploy.py (/opt/data-core/.env). T17.
ENV_FILE="${SCRIPT_DIR}/.env"
[[ -f "$ENV_FILE" ]] || ENV_FILE="${SCRIPT_DIR}/../../.env"
if [[ "$OFFICE_RELEASE" == 1 ]]; then
  # Учитываем только параметры копирования. Не исполняем конфигурацию
  # и не выводим строки с ошибками или закрытыми настройками.
  read_office_config() {
    local line key value
    local -A seen=()
    [[ -f "$ENV_FILE" && ! -L "$ENV_FILE" && -r "$ENV_FILE" ]] || return 1
    while IFS= read -r line || [[ -n "$line" ]]; do
      if [[ ! "$line" =~ ^[[:blank:]]*(export[[:blank:]]+)?(DATA_DIR|MONGO_CONTAINER|MONGO_DB|DOCKER_CMD|BACKUP_RETENTION_DAYS|BACKUP_KEEP)([[:blank:]]|=|$) ]]; then
        continue
      fi
      key="${BASH_REMATCH[2]}"
      [[ ! -v seen[$key] && "$line" =~ ^[[:blank:]]*(export[[:blank:]]+)?$key[[:blank:]]*=[[:blank:]]*([^[:blank:]]+)[[:blank:]]*(#.*)?$ ]] || return 1
      value="${BASH_REMATCH[2]}"
      if [[ "$value" == \"*\" || "$value" == \'*\' ]]; then value="${value:1:-1}"; fi
      case "$key" in
        DATA_DIR) [[ "$value" =~ ^/[a-zA-Z0-9._/-]+$ ]] || return 1 ;;
        DOCKER_CMD) [[ "$value" =~ ^[a-zA-Z0-9._/-]+$ && "$value" != -* ]] || return 1 ;;
        BACKUP_*) [[ "$value" =~ ^(0|[1-9][0-9]{0,5})$ ]] || return 1 ;;
        *) [[ "$value" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*$ ]] || return 1 ;;
      esac
      printf -v "$key" '%s' "$value"
      seen[$key]=1
    done < "$ENV_FILE"
  }
  read_office_config 2>/dev/null || { echo "СТОП: параметры офисного бэкапа не подтверждены"; exit 1; }
  unset MONGO_ROOT_PASSWORD MONGO_INITDB_ROOT_PASSWORD
else
  [[ -f "$ENV_FILE" ]] && set -a && source "$ENV_FILE" && set +a
fi

# data-core defaults (можно переопределить в deploy/synology/.env)
DATA_DIR="${DATA_DIR:-/var/lib/datacore}"
MONGO_CONTAINER="${MONGO_CONTAINER:-datacore-mongo}"
MONGO_DB="${MONGO_DB:-datacore}"

# Mongo с --auth (задача B): дамп берём от root-пользователя.
# Пароль приходит из .env (MONGO_ROOT_PASSWORD) — в скрипте не хранится.
MONGO_ROOT_USER="${MONGO_ROOT_USER:-root}"
if [[ "$OFFICE_RELEASE" == 0 && -z "${MONGO_ROOT_PASSWORD:-}" ]]; then
  echo "ERROR: MONGO_ROOT_PASSWORD is not set (deploy/synology/.env или корневой .env)" >&2
  exit 1
fi

DOCKER="${DOCKER_CMD:-docker}"
# Секунды в имени: два запуска в одну минуту не пишут в одну папку (T19).
DATE="$(date +%Y-%m-%d_%H%M%S)"
# Авторизация из окружения самого Mongo-контейнера. На хост передаём
# только имя инструмента и параметры проверки, без значений учётных данных.
office_mongo() {
  local tool="$1"; shift
  local -a input=()
  if [[ "$tool" == mongorestore ]]; then input=(-i); fi
  $DOCKER exec "${input[@]}" "$MONGO_CONTAINER" bash -c '
    set -euo pipefail
    tool="$1"; shift
    [[ -n "${MONGO_INITDB_ROOT_PASSWORD:-}" && -n "${MONGO_INITDB_ROOT_USERNAME:-}" ]]
    if [[ "$tool" == backup-probe ]]; then
      C332_BACKUP_DB="$1" mongo --nodb --quiet --norc --eval "$2"
    else
      "$tool" --config <(mongo --nodb --quiet --norc --eval "$1") \
        --username "$MONGO_INITDB_ROOT_USERNAME" --authenticationDatabase admin "${@:2}"
    fi
  ' bash "$tool" "$@"
}

office_release_backup() (
  set -euo pipefail
  umask 077
  local root="$DATA_DIR/backups/release-office" stage final bad dir mode manifest_sha first_upload owner collection
  local -a required=(users salesorders incomes materials stockmovements supplyrequests storageitems productpassports)
  local retention="${BACKUP_RETENTION_DAYS:-14}" keep="${BACKUP_KEEP:-10}"
  [[ "$retention" =~ ^(0|[1-9][0-9]{0,5})$ && "$keep" =~ ^[1-9][0-9]{0,5}$ ]]
  [[ -d "$DATA_DIR/uploads" && ! -L "$DATA_DIR/uploads" ]]
  for dir in "$DATA_DIR" "$DATA_DIR/backups"; do
    [[ -d "$dir" && ! -L "$dir" ]] || exit 1
    read -r owner mode < <(stat -c '%u %a' -- "$dir")
    [[ "$owner" == 0 || "$owner" == "$EUID" ]] ||
      { echo "СТОП: не подтверждён владелец родительского каталога"; exit 1; }
    (( (8#$mode & 0022) == 0 )) ||
      { echo "СТОП: родитель закрытой области доступен для записи другим пользователям"; exit 1; }
  done
  if [[ ! -e "$root" && ! -L "$root" ]]; then mkdir -m 0700 -- "$root"; fi
  [[ -d "$root" && ! -L "$root" && "$(stat -c '%u:%a' -- "$root")" == "$EUID:700" ]] ||
    { echo "СТОП: закрытая область резервных копий недоступна"; exit 1; }
  exec 8<"$root"
  flock -n 8 || { echo "СТОП: уже создаётся офисная копия"; exit 1; }
  stage="$(mktemp -d "$root/.partial-$DATE-XXXXXXXX")"
  trap 'rm -rf -- "$stage"' EXIT
  trap 'exit 1' HUP INT TERM
  final="$root/snapshot-${stage##*/.partial-}"
  local password_config='print(JSON.stringify({password:_getEnv("MONGO_INITDB_ROOT_PASSWORD")}));'
  # dryRun проверяет структуру и namespace. Отдельная проверка не
  # принимает БД, в которой нет ни одной непустой коллекции.
  office_mongo backup-probe "$MONGO_DB" '
    var connection=new Mongo("127.0.0.1:27017");
    var admin=connection.getDB("admin");
    if (!admin.auth(_getEnv("MONGO_INITDB_ROOT_USERNAME"),_getEnv("MONGO_INITDB_ROOT_PASSWORD"))) quit(1);
    var db=connection.getDB(_getEnv("C332_BACKUP_DB"));
    var nonempty=db.getCollectionInfos({type:"collection"}).some(function(c) {
      return !/^system[.]/.test(c.name) && db.getCollection(c.name).findOne({}, {_id:1})!==null;
    });
    quit(nonempty ? 0 : 1);
  ' >/dev/null 2>&1 || { echo "СТОП: не подтверждена непустая MongoDB"; exit 1; }
  # Во временных каталогах приёмника HA ещё могут быть неполные вложения.
  first_upload="$(find "$DATA_DIR/uploads" -path "$DATA_DIR/uploads/.ha-upload-*" -prune -o -type f -print -quit)"
  bad="$(find "$DATA_DIR/uploads" -path "$DATA_DIR/uploads/.ha-upload-*" -prune -o ! -type d ! -type f -print -quit)"
  [[ -n "$first_upload" && -z "$bad" ]] ||
    { echo "СТОП: нет обычных вложений или найден неподдерживаемый тип"; exit 1; }
  echo "БЭКАП: создание закрытой офисной копии"
  office_mongo mongodump "$password_config" --db "$MONGO_DB" --archive --gzip > "$stage/mongo.archive.gz" 2>/dev/null ||
    { echo "СТОП: не удалось снять дамп MongoDB"; exit 1; }
  gzip -t -- "$stage/mongo.archive.gz"
  office_mongo mongorestore "$password_config" --dryRun --verbose --stopOnError --archive --gzip \
    --nsInclude "$MONGO_DB.*" < "$stage/mongo.archive.gz" >"$stage/mongo-check.log" 2>&1 ||
    { echo "СТОП: проверка структуры дампа MongoDB не прошла"; exit 1; }
  # Database Tools из комплекта MongoDB 4.4 печатает имя каждой BSON-коллекции
  # после разбора prelude. Одного кода 0 в dryRun недостаточно.
  for collection in "${required[@]}"; do
    grep -Fq "found collection $MONGO_DB.$collection bson to restore to $MONGO_DB.$collection" "$stage/mongo-check.log" ||
      { echo "СТОП: в дампе не подтверждены обязательные коллекции"; exit 1; }
  done
  rm -- "$stage/mongo-check.log"
  tar --anchored --wildcards --no-wildcards-match-slash --exclude='uploads/.ha-upload-*' \
    -czf "$stage/uploads.tgz" -C "$DATA_DIR" uploads
  gzip -t -- "$stage/uploads.tgz"
  tar --quoting-style=escape -tvzf "$stage/uploads.tgz" | awk 'substr($0,1,1) == "-" { file=1 } substr($0,1,1) !~ /^[-d]$/ { bad=1 } END { exit bad || !file }'
  tar -dzf "$stage/uploads.tgz" -C "$DATA_DIR" >/dev/null
  (cd "$stage" && sha256sum mongo.archive.gz uploads.tgz > SHA256SUMS && sha256sum -c SHA256SUMS >/dev/null)
  [[ ! -e "$final" && ! -L "$final" ]]
  manifest_sha="$(sha256sum "$stage/SHA256SUMS")"
  mv -T -- "$stage" "$final"

  if (( retention > 0 )); then
    local entry day i=0
    local snapshots
    local -A days=()
    snapshots="$(find "$root" -mindepth 1 -maxdepth 1 -type d -name 'snapshot-*' -printf '%f\n' | LC_ALL=C sort -r)"
    while IFS= read -r entry; do
      [[ "$entry" =~ ^snapshot-20[0-9]{2}-[0-9]{2}-[0-9]{2}_[0-9]{6}-[a-zA-Z0-9]{8}$ ]] || continue
      [[ "$root/$entry" != "$final" ]] || { ((i+=1)); days["${entry:9:10}"]=1; continue; }
      ((i+=1))
      day="${entry:9:10}"
      if [[ -n "$(find "$root/$entry" -maxdepth 0 -mtime "+$retention" -print)" ]] ||
         { (( i > keep )) && [[ -v days[$day] ]]; }; then
        rm -rf -- "$root/$entry"
      fi
      days["$day"]=1
    done <<< "$snapshots"
  fi
  printf 'DC-OFFICE-BACKUP %s %s\n' "${final##*/}" "${manifest_sha%% *}"
)

if [[ "$OFFICE_RELEASE" == 1 ]]; then office_release_backup; exit; fi

BACKUP_ROOT="${DATA_DIR}/backups"

copy_backup_uploads() (
  cd -- "$DATA_DIR" || exit 1
  unset GLOBIGNORE
  shopt -s dotglob nullglob
  local entry
  local -a entries=()
  for entry in uploads/*; do
    [[ "$entry" == uploads/.ha-upload-* ]] || entries+=("$entry")
  done
  if (( ${#entries[@]} == 0 )); then
    mkdir -- "$TMP_UPLOADS/uploads" && chmod --reference=uploads -- "$TMP_UPLOADS/uploads"
  else
    cp -a "$@" --parents -t "$TMP_UPLOADS" -- "${entries[@]}"
  fi
)

mkdir -p "$BACKUP_ROOT"
# Сбой посреди копии не оставляет обрезанную папку: пишем в .tmp-*, готовое переносим под настоящее имя.
TMP_MONGO="${BACKUP_ROOT}/.tmp-mongo-${DATE}"; TMP_UPLOADS="${BACKUP_ROOT}/.tmp-uploads-${DATE}"
cleanup() { rm -rf "$TMP_MONGO" "$TMP_UPLOADS"; $DOCKER exec "$MONGO_CONTAINER" rm -rf "/tmp/dump-${DATE}" 2>/dev/null || true; }
trap cleanup EXIT

echo "=== Data Core backup ($(date)) ==="
echo "    mongo container: ${MONGO_CONTAINER}, db: ${MONGO_DB}"

# mongodump внутри контейнера → копия на хост
$DOCKER exec "$MONGO_CONTAINER" mongodump \
  --username "$MONGO_ROOT_USER" \
  --password "$MONGO_ROOT_PASSWORD" \
  --authenticationDatabase admin \
  --db "$MONGO_DB" \
  --out "/tmp/dump-${DATE}"
$DOCKER cp "${MONGO_CONTAINER}:/tmp/dump-${DATE}" "$TMP_MONGO"

if [[ -d "${DATA_DIR}/uploads" ]]; then
  # фото не перезаписываются на месте (новые имена uuid) — копия жёсткими ссылками: мгновенно и без места; другая ФС или ошибка — обычная копия
  mkdir -- "$TMP_UPLOADS"
  copy_backup_uploads -l 2>/dev/null || { rm -rf -- "$TMP_UPLOADS"; mkdir -- "$TMP_UPLOADS"; copy_backup_uploads; }
  mv -T -- "$TMP_UPLOADS/uploads" "${BACKUP_ROOT}/uploads-${DATE}"
  rmdir -- "$TMP_UPLOADS"
fi
mv "$TMP_MONGO" "${BACKUP_ROOT}/mongo-${DATE}"
# Дата папки бэкапа = момент бэкапа. Иначе cp -a переносит старую mtime исходной папки
# (после переноса фото kppdf она старше 14 дней) и ротация ниже сразу удаляет свежую копию.
touch "${BACKUP_ROOT}/mongo-${DATE}"
[[ -d "${BACKUP_ROOT}/uploads-${DATE}" ]] && touch "${BACKUP_ROOT}/uploads-${DATE}"

# --- Rotation: remove backups older than BACKUP_RETENTION_DAYS ---
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
if [[ "$RETENTION_DAYS" -gt 0 ]]; then
  echo "=== Rotation: removing backups older than ${RETENTION_DAYS} days ==="
  DELETED=0
  while IFS= read -r dir; do
    echo "  removing: $(basename "$dir")"
    rm -rf "$dir"
    DELETED=$((DELETED + 1))
  done < <(find "$BACKUP_ROOT" -maxdepth 1 -type d \( -name 'mongo-*' -o -name 'uploads-*' \) -mtime "+${RETENTION_DAYS}")
  echo "  removed ${DELETED} old backup(s)"
  # 2026-10-24: не больше BACKUP_KEEP последних копий каждого вида (выкладка тоже делает бэкап — копии копились десятками)
  KEEP="${BACKUP_KEEP:-10}"
  for kind in mongo uploads; do
    # выкладки делают по несколько копий в день: новейшая копия каждого дня живёт весь срок хранения
    i=0; SEEN=" "
    while IFS= read -r dir; do
      i=$((i + 1)); day="$(basename "$dir" | sed -E 's/^[a-z]+-([0-9-]{10}).*/\1/')"
      case "$SEEN" in *" $day "*) first=0 ;; *) first=1; SEEN="$SEEN$day " ;; esac
      if [[ "$i" -gt "$KEEP" && "$first" == 0 ]]; then echo "  removing (сверх ${KEEP}): $(basename "$dir")"; rm -rf "$dir"; fi
    done < <(ls -1dt "$BACKUP_ROOT"/${kind}-20* 2>/dev/null)
  done
else
  echo "=== Rotation disabled (BACKUP_RETENTION_DAYS=0) ==="
fi

echo "Done: ${BACKUP_ROOT}"
