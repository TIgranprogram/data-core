#!/usr/bin/env bash
# Используется только под замком выпуска. Образы и каталоги связываются до замены.
receive_screens_digest() (
  set -euo pipefail
  cd "$1"
  [[ -d pwa && -d admin ]]
  [[ -f pwa/version.json && -f admin/index.html ]]
  test -z "$(find pwa admin -type l -print -quit)"
  find pwa admin -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -d ' ' -f1
)

prepare_receive_reserve() (
  set -euo pipefail
  local ts="$1" old="$2" commit="$3" image="$4" digest="$5" release_archive="$6" reserve_archive="$7"
  [[ "$ts" =~ ^[0-9]{14}$ && "$old" =~ ^[a-f0-9]{40}$ && "$commit" =~ ^[a-f0-9]{40}$ ]]
  [[ "$image" =~ ^sha256:[a-f0-9]{64}$ && "$digest" =~ ^[a-f0-9]{64}$ && "$old" != "$commit" ]]
  [[ "$(cat .release-commit)" == "$old" ]]
  local original
  original="$(docker inspect -f '{{.Image}}' datacore-backend)"
  [[ "$original" =~ ^sha256:[a-f0-9]{64}$ && "$original" != "$image" ]]
  docker image inspect "$original" >/dev/null
  [[ "$(docker image inspect -f '{{.Id}}' "$image")" == "$image" ]]
  [[ "$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")" == "$commit" ]]
  printf '%s  %s\n' "$digest" "$reserve_archive" | sha256sum -c -
  local folder
  for folder in backend.prev deploy.prev docker-compose.prod.yml.prev backend.original deploy.original docker-compose.prod.yml.original .rollback .release-original; do
    [[ ! -e "$folder-$ts" && ! -L "$folder-$ts" ]]
  done
  local work
  work="$(mktemp -d .ha-operation/receive-XXXXXXXX)"
  trap 'rm -rf -- "$work"' EXIT
  mkdir "$work/reserve" "$work/tooling"
  tar -xzf "$reserve_archive" -C "$work/reserve" backend
  tar -xzf "$release_archive" -C "$work/tooling" deploy/synology/rollback.sh deploy/synology/receive-reserve.sh
  local screens version admin
  screens="$(receive_screens_digest "$work/reserve/backend")"
  version="$(sha256sum "$work/reserve/backend/pwa/version.json" | cut -d ' ' -f1)"
  admin="$(sha256sum "$work/reserve/backend/admin/index.html" | cut -d ' ' -f1)"
  test -f "$work/reserve/backend/package.json"
  # Сохранённая копия deploy нужна в том числе для локальных параметров узла.
  cp -a deploy "$work/deploy.prev"
  cp "$work/tooling/deploy/synology/"{rollback,receive-reserve}.sh "$work/deploy.prev/synology/"
  cp -a backend "$work/backend.original"
  cp -a deploy "$work/deploy.original"
  cp -p docker-compose.prod.yml "$work/compose"
  local compose tooling
  compose="$(sha256sum "$work/compose" | cut -d ' ' -f1)"
  tooling="$(cd "$work/deploy.prev/synology" && sha256sum rollback.sh receive-reserve.sh | sha256sum | cut -d ' ' -f1)"
  docker tag "$original" "datacore-backend:receive-original-$ts"
  docker tag "$image" "datacore-backend:receive-reserve-$ts"
  printf 'image=%s\nrelease=%s\nmode=full\nreceive_replay=1\nrecovery_state=1\nreserve_format=1\nscreens=%s\nversion=%s\nadmin=%s\ncompose=%s\ntooling=%s\n' \
    "$image" "$commit" "$screens" "$version" "$admin" "$compose" "$tooling" > "$work/rollback"
  printf 'image=%s\nrelease=%s\n' "$original" "$old" > "$work/original"
  mv "$work/reserve/backend" "backend.prev-$ts"
  mv "$work/deploy.prev" "deploy.prev-$ts"
  cp -p "$work/compose" "docker-compose.prod.yml.prev-$ts"
  mv "$work/backend.original" "backend.original-$ts"
  mv "$work/deploy.original" "deploy.original-$ts"
  mv "$work/compose" "docker-compose.prod.yml.original-$ts"
  mv "$work/original" ".release-original-$ts"
  mv "$work/rollback" ".rollback-$ts"
  touch .receive-replay-epoch
)
