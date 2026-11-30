param(
    [Parameter(Mandatory)][string]$PlaywrightCore,
    [Parameter(Mandatory)][string]$Browser
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../../../../..')).Path
$work = Join-Path ([IO.Path]::GetTempPath()) ('datacore-c173-cad-' + [Guid]::NewGuid().ToString('N'))
$build = Join-Path $work 'native'
$site = Join-Path $work 'backend'
$container = 'c173-cad-' + [Guid]::NewGuid().ToString('N')
$owned = $null
try {
    python (Join-Path $PSScriptRoot 'prepare.py') $build
    if ($LASTEXITCODE) {throw 'Ошибка подготовки правила'}
    dotnet build (Join-Path $build 'Check.vbproj') --configfile (Join-Path $build 'NuGet.Config') -v quiet
    if ($LASTEXITCODE) {throw 'Ошибка сборки клиента'}
    [void][IO.Directory]::CreateDirectory($site)
    foreach ($name in @('src','test','pwa','assets','scripts','package.json','tsconfig.json')) {
        Copy-Item -LiteralPath (Join-Path $repo ('backend/' + $name)) -Destination $site -Recurse
    }
    New-Item -ItemType Junction (Join-Path $site 'node_modules') -Target (Join-Path $repo 'backend/node_modules') | Out-Null
    Copy-Item (Join-Path $PSScriptRoot 'cad.e2e-spec.ts') (Join-Path $site 'test/e2e')
    $owned = docker run --pull never --rm -d --name $container --mount type=tmpfs,destination=/data/db --mount type=tmpfs,destination=/data/configdb -p 127.0.0.1::27017 mongo:4.4 --replSet rs0 --bind_ip_all
    if ($LASTEXITCODE -or $owned -notmatch '^[0-9a-f]{64}$') { throw 'Не получен собственный контейнер' }
    for ($i=0; $i -lt 30; $i++) {
        $null = docker exec $owned mongo --quiet --eval 'db.adminCommand({ping:1}).ok' 2>$null
        if (!$LASTEXITCODE) {break}
        Start-Sleep -Seconds 1
    }
    docker exec $owned mongo --quiet --eval 'rs.initiate()' | Out-Null
    if ($LASTEXITCODE) {throw 'Ошибка rs.initiate'}
    $address = (docker port $owned 27017).Trim()
    if ($address -notmatch '^127\.0\.0\.1:\d+$') {throw 'Mongo должна слушать только 127.0.0.1'}
    $env:DC_NIGHT_E2E='1'
    $env:MONGO_DB_TEST='datacore-test-c173-cad'
    $env:MONGO_URI="mongodb://$address/datacore-test-c173-cad?replicaSet=rs0&directConnection=true"
    $env:UPLOAD_DIR=Join-Path $work 'uploads'
    $env:C173_OUTPUT=Join-Path $work 'results'
    $env:C173_DLL=Join-Path $build 'bin/Debug/net8.0-windows/Check.dll'
    $env:C173_PLAYWRIGHT=(Resolve-Path $PlaywrightCore).Path
    $env:C173_BROWSER=(Resolve-Path $Browser).Path
    $env:LOG_LEVEL='error'
    Push-Location $site
    try {
        node node_modules/jest/bin/jest.js --config ./test/jest-e2e.json --runInBand --forceExit --runTestsByPath test/e2e/cad.e2e-spec.ts
        if ($LASTEXITCODE) {throw 'Сценарий не прошёл'}
    } finally {Pop-Location}
} finally {
    if ($owned -match '^[0-9a-f]{64}$') {docker stop $owned | Out-Null}
    Write-Host "Папка проверки $work"
}
