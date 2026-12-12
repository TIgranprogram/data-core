param([string]$Case, [string]$Fixture, [string]$Dest, [string]$Candidate)

$ErrorActionPreference = 'Stop'
$older = '2026-11-27_092201'
$latest = '2026-12-12_100000'
$newer = '2026-12-13_100000'
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

function Get-TransferFixture([string]$caseName) {
    switch ($caseName) {
        'download-invalid' { return 'wrong.tgz' }
        'protect-empty-uploads' { return 'empty-uploads.tgz' }
        'protect-zero-uploads' { return 'zero-uploads.tgz' }
        { $_ -in @('historical-mongo', 'protect-full', 'protect-unconfirmed') } { return 'mongo-only.tgz' }
        default { return 'valid.tgz' }
    }
}

if ($Case) {
    $env:VM = 'example.invalid'
    $env:KEY = ''
    # Учебные функции подменяют внешние процессы только в дочернем сеансе.
    function ssh.exe {
        $command = $args[-1]
        $stage = switch -Regex ($command) {
            '^(ls |find )' { 'list' }
            '^(umask 077 && )?cd ' { 'pack' }
            '^stat ' { 'size' }
            '^rm -f ' { 'cleanup' }
            default { throw 'Unexpected mocked SSH command.' }
        }
        Add-Content -LiteralPath (Join-Path $Fixture 'trace') -Value $stage
        $code = 0
        if ($Case -eq "$stage-ssh") { $code = 255 }
        if ($Case -eq "$stage-remote") { $code = 3 }
        Set-Variable LASTEXITCODE $code -Scope 1
        switch ($stage) {
            list {
                if ($Case -eq 'list-empty') { return }
                if ($Case -eq 'list-invalid') { '/var/lib/datacore/backups/mongo-2026-02-31_100000'; return }
                if ($Case -eq 'list-foreign') { "/elsewhere/mongo-$latest"; return }
                if ($Case -eq 'unsorted') { "/var/lib/datacore/backups/mongo-$newer" }
                "/var/lib/datacore/backups/mongo-$latest"
            }
            pack {
                if ((Split-Path -Leaf $Candidate) -ne 'original.ps1' -and -not $command.StartsWith('umask 077 && ')) {
                    throw 'Remote pack was not private.'
                }
                if ($Case -eq 'pack-invalid') { 'PRIVATE_FIXTURE_STDOUT PACKED'; return }
                'PACKED'
            }
            size {
                switch ($Case) {
                    'size-ssh' { return }
                    'size-empty' { return }
                    'size-zero' { '0'; return }
                    'size-overflow' { '9223372036854775808'; return }
                    'size-extra' { '198'; 'PRIVATE_FIXTURE_STDOUT'; return }
                }
                (Get-Item -LiteralPath (Join-Path $Fixture (Get-TransferFixture $Case))).Length
            }
        }
    }

    function scp.exe {
        if ($args[0] -ne '-q' -or -not $args[-2].StartsWith('example.invalid:/tmp/datacore-pull-') -or
            -not $args[-1].StartsWith($Dest + '\')) { throw 'Unexpected mocked SCP arguments.' }
        Add-Content -LiteralPath (Join-Path $Fixture 'trace') -Value 'download'
        $code = 0
        switch ($Case) {
            'download-ssh' { $code = 255 }
            'download-short' { [IO.File]::WriteAllText($args[-1], 'short') }
            'download-link' { New-Item -ItemType HardLink -Path $args[-1] -Target (Join-Path $Fixture 'valid.tgz') | Out-Null }
            default { [IO.File]::Copy((Join-Path $Fixture (Get-TransferFixture $Case)), $args[-1]) }
        }
        Set-Variable LASTEXITCODE $code -Scope 1
    }

    function Start-Sleep { param([int]$Seconds) }
    if ($Case -eq 'relative-dest') {
        Set-Location -LiteralPath $Fixture
        & $Candidate -Dest (Split-Path -Leaf $Dest) -KeepDays 30
    } else {
        & $Candidate -Dest $Dest -KeepDays 30
    }
    exit $LASTEXITCODE
}

function Assert([bool]$ok, [string]$message) {
    if (-not $ok) { throw $message }
}

function New-Archive([string]$stamp, [string]$name, [string[]]$extra = @()) {
    $collection = Join-Path $fixtureRoot "mongo-$stamp\sample\example.bson"
    [IO.Directory]::CreateDirectory((Split-Path $collection)) | Out-Null
    [IO.File]::WriteAllText($collection, 'Fixture only')
    & $tar -czf (Join-Path $fixtureRoot $name) -C $fixtureRoot "mongo-$stamp" @extra
    Assert ($LASTEXITCODE -eq 0) 'Could not create fixture.'
}

function New-TarSymlink([string]$member, [string]$archivePath) {
    # Заголовок USTAR создаёт ссылку без привилегий для ссылок в Windows.
    $header = New-Object byte[] 1536
    function Put-Field([int]$offset, [string]$value) {
        [Text.Encoding]::ASCII.GetBytes($value).CopyTo($header, $offset)
    }
    Put-Field 0 $member
    Put-Field 100 '0000777'
    Put-Field 108 '0000000'
    Put-Field 116 '0000000'
    Put-Field 124 '00000000000'
    Put-Field 136 '00000000000'
    Put-Field 148 '        '
    Put-Field 156 '2'
    Put-Field 157 'not-a-dump.bson'
    Put-Field 257 'ustar'
    Put-Field 263 '00'
    $sum = ($header | Measure-Object -Sum).Sum
    Put-Field 148 ([Convert]::ToString([int]$sum, 8).PadLeft(6, '0'))
    $stream = [IO.File]::Create($archivePath)
    try {
        $gzip = [IO.Compression.GZipStream]::new($stream, [IO.Compression.CompressionMode]::Compress)
        try { $gzip.Write($header, 0, $header.Length) } finally { $gzip.Dispose() }
    } finally { $stream.Dispose() }
}

function Run-Case([string]$caseName, [string]$script, [string]$expected, [string]$existing = '', [int]$downloads = 0, [bool]$success = $false) {
    $baseline = $script -ne $candidateScript
    $destPath = Join-Path $fixtureRoot 'dest[ ]'
    if ($baseline -or $caseName -in @('parent-link', 'local-link', 'rotate-links', 'download-link')) { $destPath = Join-Path $fixtureRoot 'plain-dest' }
    $oldPath = Join-Path $destPath "datacore-$older.tgz"
    $latestPath = Join-Path $destPath "datacore-$latest.tgz"
    $newestPath = Join-Path $destPath "datacore-$newer.tgz"
    $foreignPath = Join-Path $destPath 'datacore-foreign.tgz'
    $invalidDate = Join-Path $destPath 'datacore-2026-02-31_100000.tgz'
    $oldLink = Join-Path $destPath 'datacore-2026-11-26_100000.tgz'
    $trace = Join-Path $fixtureRoot 'trace'
    [IO.Directory]::CreateDirectory($destPath) | Out-Null
    $oldFixture = switch ($caseName) {
        { $_ -in @('protect-full', 'protect-empty-uploads', 'protect-zero-uploads', 'repeat-mongo-with-full') } { 'full-old.tgz' }
        'protect-unconfirmed' { 'plain.tgz' }
        default { 'old.tgz' }
    }
    [IO.File]::Copy((Join-Path $fixtureRoot $oldFixture), $oldPath)
    [IO.File]::WriteAllText($foreignPath, 'Foreign')
    [IO.File]::WriteAllText($invalidDate, 'Invalid date')
    if ($caseName -in @('rotate-links', 'local-link')) {
        New-Item -ItemType HardLink -Path $oldLink -Target $foreignPath | Out-Null
    }
    if ($caseName -eq 'local-link') { New-Item -ItemType HardLink -Path $latestPath -Target $foreignPath | Out-Null }
    if ($existing) { [IO.File]::Copy((Join-Path $fixtureRoot $existing), $latestPath) }
    if ($caseName -in @('stale-local', 'unsorted')) { [IO.File]::Copy((Join-Path $fixtureRoot 'newest.tgz'), $newestPath) }
    $launchDest = $destPath
    $junction = Join-Path $fixtureRoot 'junction'
    if ($caseName -eq 'wrong-provider') { $launchDest = 'Env:VM' }
    if ($caseName -eq 'parent-link') {
        New-Item -ItemType Junction -Path $junction -Target $destPath | Out-Null
        $launchDest = Join-Path $junction 'child'
    }
    $oldHash = (Get-FileHash -LiteralPath $oldPath).Hash
    $fixtureHash = (Get-FileHash -LiteralPath (Join-Path $fixtureRoot 'valid.tgz')).Hash
    try {
        $output = @(& $ps -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $PSCommandPath -Case $caseName -Fixture $fixtureRoot -Dest $launchDest -Candidate $script)
        $exitCode = $LASTEXITCODE
        Assert ((($output -join [Environment]::NewLine) -match $expected)) "Unexpected diagnostic in $caseName (exit $exitCode): $output"
        Assert ((($output -join [Environment]::NewLine) -notmatch 'PRIVATE_FIXTURE|example\.invalid')) "Leaked fixture data: $caseName"
        Assert (($exitCode -eq 0) -eq $success) "Unexpected exit in $caseName ($exitCode)"
        $events = @()
        if ([IO.File]::Exists($trace)) { $events = @(Get-Content -LiteralPath $trace) }
        Assert (@($events | Where-Object { $_ -eq 'download' }).Count -eq $downloads) "Wrong download count: $caseName ($events)"
        if ($caseName -in @('repeat', 'repeat-mongo', 'repeat-mongo-with-full', 'rotate-links', 'stale-local', 'unsorted')) {
            Assert ("$events" -eq 'list') "Unexpected network stages: $caseName ($events)"
        }
        if ($caseName -eq 'wrong-provider') { Assert ($events.Count -eq 0) 'Wrong provider reached SSH.' }
        if ($caseName -eq 'parent-link') {
            Assert ($events.Count -eq 0) 'Parent link was not rejected before SSH.'
            Assert (-not [IO.Directory]::Exists((Join-Path $destPath 'child'))) 'Created a directory through the junction.'
        }
        if ($caseName -eq 'unsorted') {
            Assert ([IO.File]::Exists($newestPath)) 'Did not select newest from unsorted listing.'
            Assert (-not [IO.File]::Exists($latestPath)) 'Selected the last row, not the newest.'
        } elseif ($success -and -not $baseline) {
            $expectedFixture = Get-TransferFixture $caseName
            if ($downloads -eq 0) { $expectedFixture = $existing }
            $expectedHash = (Get-FileHash -LiteralPath (Join-Path $fixtureRoot $expectedFixture)).Hash
            Assert ((Get-FileHash -LiteralPath $latestPath).Hash -eq $expectedHash) "Published bytes differ: $caseName"
        }
        if ($success) {
            Assert (-not [IO.File]::Exists($oldPath)) "Old archive retained on success: $caseName"
        } else {
            Assert ((Get-FileHash -LiteralPath $oldPath).Hash -eq $oldHash) "Old archive changed on failure: $caseName"
            if ($caseName -like 'protect-*') {
                Assert (-not [IO.File]::Exists($latestPath)) "Published downgrade: $caseName"
            }
            if ($existing) {
                Assert ((Get-FileHash -LiteralPath $latestPath).Hash -eq (Get-FileHash -LiteralPath (Join-Path $fixtureRoot $existing)).Hash) "Existing archive changed on failure: $caseName"
            }
        }
        if (-not $baseline) {
            Assert ([IO.File]::Exists($foreignPath) -and [IO.File]::Exists($invalidDate)) "Rotated foreign file: $caseName"
        }
        if ($caseName -in @('rotate-links', 'local-link')) {
            Assert ([IO.File]::Exists($oldLink) -and [IO.File]::ReadAllText($foreignPath) -eq 'Foreign') "Touched linked file: $caseName"
        }
        if ($caseName -eq 'stale-local') {
            Assert ((Get-FileHash -LiteralPath $newestPath).Hash -eq (Get-FileHash -LiteralPath (Join-Path $fixtureRoot 'newest.tgz')).Hash) 'Newer file changed on stale listing.'
        }
        if ($caseName -ne 'download-link') {
            Assert (@(Get-ChildItem -LiteralPath $destPath -Filter '*.part').Count -eq 0) "Temporary archive left: $caseName"
        }
        Assert ((Get-FileHash -LiteralPath (Join-Path $fixtureRoot 'valid.tgz')).Hash -eq $fixtureHash) 'Fixture changed through a link.'
        if ($baseline) { Write-Output "PASS baseline $caseName (exit $exitCode): $output" }
        else { Write-Output "PASS $caseName (exit $exitCode)" }
    } finally {
        if ([IO.Directory]::Exists($junction)) { [IO.Directory]::Delete($junction) }
        foreach ($file in Get-ChildItem -LiteralPath $destPath -File -Force) { [IO.File]::Delete($file.FullName) }
        [IO.Directory]::Delete($destPath)
        [IO.File]::Delete($trace)
    }
}

$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) "dc-pull-test-$([guid]::NewGuid().ToString('N'))"
[IO.Directory]::CreateDirectory($fixtureRoot) | Out-Null
try {
    Write-Output "Windows PowerShell $($PSVersionTable.PSVersion)"
    & $tar --version
    [IO.Directory]::CreateDirectory((Join-Path $fixtureRoot "uploads-$latest")) | Out-Null
    $upload = Join-Path $fixtureRoot "uploads-$latest\file with spaces"
    [IO.File]::WriteAllText($upload, 'Fixture only')
    New-Item -ItemType HardLink -Path (Join-Path $fixtureRoot "uploads-$latest\another-name") -Target $upload | Out-Null
    [IO.Directory]::CreateDirectory((Join-Path $fixtureRoot "uploads-$older")) | Out-Null
    [IO.File]::WriteAllText((Join-Path $fixtureRoot "uploads-$older\previous-upload"), 'Prior fixture')
    New-Archive $older 'full-old.tgz' @("uploads-$older")
    New-Archive $older 'old.tgz'
    New-Archive $latest 'mongo-only.tgz'
    $zeroTree = Join-Path $fixtureRoot 'zero-tree'
    [IO.Directory]::CreateDirectory((Join-Path $zeroTree "mongo-$latest/sample")) | Out-Null
    [IO.Directory]::CreateDirectory((Join-Path $zeroTree "uploads-$latest")) | Out-Null
    $relativeBson = "mongo-$latest/sample/example.bson"
    [IO.File]::Copy((Join-Path $fixtureRoot $relativeBson), (Join-Path $zeroTree $relativeBson))
    & $tar -czf (Join-Path $fixtureRoot 'empty-uploads.tgz') -C $zeroTree "mongo-$latest" "uploads-$latest"
    Assert ($LASTEXITCODE -eq 0) 'Could not create fixture with empty uploads.'
    [IO.File]::WriteAllBytes((Join-Path $zeroTree "uploads-$latest/placeholder"), [byte[]]@())
    & $tar -czf (Join-Path $fixtureRoot 'zero-uploads.tgz') -C $zeroTree "mongo-$latest" "uploads-$latest"
    Assert ($LASTEXITCODE -eq 0) 'Could not create fixture with zero-byte uploads.'
    New-Archive $latest 'valid.tgz' @("uploads-$latest")
    New-Archive $older 'wrong.tgz'
    New-Archive $newer 'newest.tgz'
    [IO.File]::WriteAllBytes((Join-Path $fixtureRoot 'empty.tgz'), [byte[]]@())
    $bytes = [IO.File]::ReadAllBytes((Join-Path $fixtureRoot 'valid.tgz'))
    [IO.File]::WriteAllBytes((Join-Path $fixtureRoot 'short.tgz'), [byte[]]$bytes[0..([int]($bytes.Length / 2))])
    [IO.File]::WriteAllBytes((Join-Path $fixtureRoot 'no-footer.tgz'), [byte[]]$bytes[0..($bytes.Length - 9)])
    $bytes[$bytes.Length - 8] = $bytes[$bytes.Length - 8] -bxor 1
    [IO.File]::WriteAllBytes((Join-Path $fixtureRoot 'bad-crc.tgz'), $bytes)
    & $tar -cf (Join-Path $fixtureRoot 'plain.tgz') -C $fixtureRoot "mongo-$latest"
    & $tar -czf (Join-Path $fixtureRoot 'foreign-entry.tgz') -C $fixtureRoot "mongo-$latest" "mongo-$older"
    $aliasPath = Join-Path $fixtureRoot "mongo-$latest\sample\alias.bson"
    New-Item -ItemType HardLink -Path $aliasPath -Target (Join-Path $fixtureRoot "mongo-$latest\sample\example.bson") | Out-Null
    & $tar -czf (Join-Path $fixtureRoot 'mongo-hardlink.tgz') -C $fixtureRoot "mongo-$latest"
    $metadata = "mongo-$latest/sample/metadata.metadata.json"
    $emptyBson = "mongo-$latest/sample/empty.bson"
    [IO.File]::WriteAllText((Join-Path $fixtureRoot $metadata), '{}')
    [IO.File]::WriteAllBytes((Join-Path $fixtureRoot $emptyBson), [byte[]]@())
    & $tar -czf (Join-Path $fixtureRoot 'metadata-only.tgz') -C $fixtureRoot $metadata
    Assert ($LASTEXITCODE -eq 0) 'Could not create metadata-only fixture.'
    & $tar -czf (Join-Path $fixtureRoot 'zero-bson.tgz') -C $fixtureRoot $metadata $emptyBson
    Assert ($LASTEXITCODE -eq 0) 'Could not create zero-byte BSON fixture.'
    New-TarSymlink "mongo-$latest/sample/link.bson" (Join-Path $fixtureRoot 'mongo-symlink.tgz')
    $candidateScript = Join-Path $PSScriptRoot 'pull-backup.ps1'

    $original = Join-Path $fixtureRoot 'original.ps1'
    $baselineLines = @(git -C $PSScriptRoot show fb527e42:deploy/backup-pull/pull-backup.ps1)
    Assert ($LASTEXITCODE -eq 0 -and $baselineLines.Count -gt 0) 'Baseline fb527e42 missing.'
    [IO.File]::WriteAllLines($original, [string[]]$baselineLines)
    Run-Case 'list-empty' $original 'null-valued expression'
    Run-Case 'size-empty' $original 'null-valued expression'
    Run-Case 'baseline-empty' $original 'already present' 'empty.tgz' 0 $true

    foreach ($row in @(
        @('list-empty', 'list code=empty'), @('list-ssh', 'list code=ssh-exit-255'),
        @('list-remote', 'list code=remote-exit-3'), @('list-invalid', 'list code=invalid-snapshot'),
        @('list-foreign', 'list code=invalid-snapshot'), @('pack-remote', 'pack code=remote-exit-3'),
        @('pack-invalid', 'pack code=no-confirmation'), @('size-empty', 'size code=unconfirmed'),
        @('size-zero', 'size code=unconfirmed'), @('size-overflow', 'size code=unconfirmed'),
        @('size-extra', 'size code=unconfirmed'), @('size-ssh', 'size code=ssh-exit-255'),
        @('stale-local', 'local-archive code=newer-local-snapshot'), @('parent-link', 'destination code=link'),
        @('local-link', 'local-archive code=link')
    )) {
        Run-Case $row[0] $candidateScript $row[1]
    }
    foreach ($row in @(
        @('download-short', 'download code=size-mismatch'), @('download-invalid', 'download code=invalid-archive'),
        @('download-ssh', 'download code=scp-exit-255')
    )) {
        Run-Case $row[0] $candidateScript $row[1] 'empty.tgz' 3
    }
    Run-Case 'download-link' $candidateScript 'download code=link' '' 1
    Run-Case 'cleanup-ssh' $candidateScript 'remote-cleanup code=ssh-exit-255' '' 1
    Run-Case 'protect-full' $candidateScript 'publish code=would-lose-uploads' '' 1
    Run-Case 'protect-empty-uploads' $candidateScript 'publish code=would-lose-uploads' '' 1
    Run-Case 'protect-zero-uploads' $candidateScript 'publish code=would-lose-uploads' '' 1
    Run-Case 'protect-unconfirmed' $candidateScript 'publish code=older-archive-unconfirmed' '' 1
    Run-Case 'repeat-mongo-with-full' $candidateScript 'local-archive code=would-lose-uploads' 'mongo-only.tgz'
    Run-Case 'historical-mongo' $candidateScript 'downloaded and verified' '' 1 $true
    Run-Case 'repeat-mongo' $candidateScript 'verified existing' 'mongo-only.tgz' 0 $true
    Run-Case 'wrong-provider' $candidateScript 'destination code=not-filesystem'
    Run-Case 'relative-dest' $candidateScript 'downloaded and verified' '' 1 $true
    Run-Case 'clean' $candidateScript 'downloaded and verified' '' 1 $true
    Run-Case 'repeat' $candidateScript 'verified existing' 'valid.tgz' 0 $true
    Run-Case 'rotate-links' $candidateScript 'verified existing' 'valid.tgz' 0 $true
    Run-Case 'unsorted' $candidateScript 'verified existing' '' 0 $true
    foreach ($bad in @('empty', 'short', 'no-footer', 'bad-crc', 'wrong', 'plain', 'foreign-entry', 'mongo-hardlink', 'mongo-symlink', 'metadata-only', 'zero-bson')) {
        Run-Case "repair-$bad" $candidateScript 'existing archive invalid' "$bad.tgz" 1 $true
    }
} finally {
    $temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
    $root = [IO.Path]::GetFullPath($fixtureRoot)
    if ($root.StartsWith($temp + 'dc-pull-test-', [StringComparison]::OrdinalIgnoreCase)) {
        Remove-Item -LiteralPath $root -Force -Recurse
    }
}
