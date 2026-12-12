# Копирует свежий архив Data Core на Windows. Задание создаёт register-task.ps1.
# Старые копии удаляются после проверки архива нужного снимка.
param(
    [string]$Dest = "D:\datacore-backups",
    [int]$KeepDays = 0  # сохранён для совместимости со старым заданием
)

$ErrorActionPreference = 'Stop'
$stampFormat = 'yyyy-MM-dd_HHmmss'
$stampPattern = '[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{6}'
$stage = 'destination'
$logPath = $null
$failure = 'local-error'
$exitCode = 0
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'

function Stop-Pull([string]$code) {
    $script:failure = $code
    throw 'Backup pull failed.'
}

function Protected-Item([string]$path) {
    try {
        $item = Get-Item -LiteralPath $path -Force
    } catch [System.Management.Automation.ItemNotFoundException] {
        return $null
    }
    if ($item -and (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType)) {
        Stop-Pull 'link'
    }
    return $item
}

function Assert-Destination {
    for ($dir = [IO.DirectoryInfo]::new($Dest); $dir; $dir = $dir.Parent) {
        $item = Protected-Item $dir.FullName
        if ($item -and -not $item.PSIsContainer) { Stop-Pull 'not-directory' }
    }
}

function Log([string]$message) {
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $message"
    Write-Host $line
    if ($logPath) {
        Assert-Destination
        $logItem = Protected-Item $logPath
        if ($logItem -and $logItem.PSIsContainer) { Stop-Pull 'not-file' }
        Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8
    }
}

function Get-Cfg([string]$key) {
    $line = Get-Content -LiteralPath $configFile | Where-Object { $_ -match ("^" + $key + "=") } | Select-Object -First 1
    if ($line) { return ($line -replace ("^" + $key + "="), "").Trim().Trim('"').Trim("'") }
}

function Invoke-Native([string]$program, [string[]]$arguments) {
    $ErrorActionPreference = 'Continue'
    if (-not (Get-Command $program -ErrorAction SilentlyContinue)) { return @{ Code = $null; Lines = @() } }
    $lines = @(& $program @arguments 2>$null)
    return @{ Code = $LASTEXITCODE; Lines = $lines }
}

function Invoke-Remote([string]$command) {
    Invoke-Native 'ssh.exe' ($sshOpts + @($target, $command))
}

function Get-RemoteFailure($result) {
    if ($null -eq $result.Code) { return 'ssh-unavailable' }
    if ($result.Code -eq 255) { return 'ssh-exit-255' }
    if ($result.Code -ne 0) { return "remote-exit-$($result.Code)" }
}

function Assert-Remote($result) {
    $code = Get-RemoteFailure $result
    if ($code) { Stop-Pull $code }
}

function Test-Stamp([string]$stamp) {
    $timestamp = [datetime]::MinValue
    return [datetime]::TryParseExact($stamp, $stampFormat, [Globalization.CultureInfo]::InvariantCulture,
        [Globalization.DateTimeStyles]::None, [ref]$timestamp)
}

function Get-LocalArchives {
    Assert-Destination
    foreach ($item in Get-ChildItem -LiteralPath $Dest -File -Force -Filter 'datacore-*.tgz') {
        if ($item.Name -cmatch ("^datacore-($stampPattern)\.tgz\z") -and (Test-Stamp $Matches[1]) -and
            -not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -and -not $item.LinkType) {
            $item
        }
    }
}

function Test-Gzip([string]$path) {
    $fileStream = [IO.File]::OpenRead($path)
    try {
        if ($fileStream.Length -lt 18 -or $fileStream.ReadByte() -ne 31 -or
            $fileStream.ReadByte() -ne 139 -or $fileStream.ReadByte() -ne 8) { return $false }
        $fileStream.Position = $fileStream.Length - 4
        $footerSize = [IO.BinaryReader]::new($fileStream, [Text.Encoding]::UTF8, $true).ReadUInt32()
        $fileStream.Position = 0
        # GZipStream проверяет CRC полного потока. Размер из конца файла
        # выявляет обрыв, при котором чтение может закончиться без исключения.
        $gzip = [IO.Compression.GZipStream]::new($fileStream, [IO.Compression.CompressionMode]::Decompress, $true)
        try {
            $buffer = New-Object byte[] (1MB)
            $total = 0L
            while (($read = $gzip.Read($buffer, 0, $buffer.Length)) -gt 0) { $total += $read }
            return $total -gt 0 -and ($total % 4294967296L) -eq $footerSize
        } catch [IO.InvalidDataException] {
            return $false
        } finally {
            $gzip.Dispose()
        }
    } finally {
        $fileStream.Dispose()
    }
}

function Get-ArchiveKind([string]$path, [string]$snapshot) {
    Assert-Destination
    $item = Protected-Item $path
    if (-not $item -or $item.PSIsContainer -or -not (Test-Gzip $path)) { return 'invalid' }
    $memberFound = $false
    $hasUploads = $false
    $unexpected = $false
    $rootPattern = "^(mongo|uploads)-$snapshot(?:/|\z)"
    $uploadsPattern = "^uploads-$snapshot/"
    $mongoPattern = "^mongo-$snapshot/[^/]+/[^/]+\.bson\z"
    $ErrorActionPreference = 'Continue'
    & $tar -tvzf $path 2>$null | ForEach-Object {
        # Windows bsdtar выводит тип, права, число ссылок, владельца, группу,
        # размер и три поля даты перед именем, в котором возможны пробелы.
        if ($_ -cnotmatch '^([dh-])\S{9}(?:\s+\S+){3}\s+([0-9]+)(?:\s+\S+){3}\s+(.*)\z') {
            $unexpected = $true
            return
        }
        $type = $Matches[1]
        $member = $Matches[3]
        $regularWithData = $type -eq '-' -and $Matches[2] -match '[1-9]'
        if ($type -eq 'h') {
            # После cp -al в архиве uploads могут сохраняться жёсткие ссылки.
            $paths = $member -csplit ' link to '
            if ($paths.Count -ne 2 -or $paths[0] -cnotmatch $uploadsPattern -or
                $paths[1] -cnotmatch $uploadsPattern -or $paths[1] -match '(?:^|/)\.\.(?:/|\z)') {
                $unexpected = $true
                return
            }
            $member = $paths[0]
        }
        if ($member -cnotmatch $rootPattern -or $member -match '(?:^|/)\.\.(?:/|\z)') { $unexpected = $true }
        if ($regularWithData -and $member -cmatch $uploadsPattern) { $hasUploads = $true }
        if ($regularWithData -and $member -cmatch $mongoPattern) { $memberFound = $true }
    }
    if ($LASTEXITCODE -ne 0 -or -not $memberFound -or $unexpected) { return 'invalid' }
    if ($hasUploads) { return 'full' }
    return 'mongo'
}

function Assert-ArchiveCoverage([string]$kind) {
    if ($kind -eq 'full') { return }
    foreach ($old in Get-LocalArchives) {
        if ([string]::CompareOrdinal($old.Name, $name) -ge 0) { continue }
        $oldStamp = $old.Name.Substring(9, $stampFormat.Length)
        $oldKind = Get-ArchiveKind $old.FullName $oldStamp
        if ($oldKind -eq 'full') { Stop-Pull 'would-lose-uploads' }
        if ($oldKind -ne 'mongo') { Stop-Pull 'older-archive-unconfirmed' }
    }
}

try {
    $provider = $null
    $drive = $null
    $Dest = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Dest, [ref]$provider, [ref]$drive)
    if ($provider.Name -ne 'FileSystem') { Stop-Pull 'not-filesystem' }
    $Dest = [IO.Path]::GetFullPath($Dest)
    Assert-Destination
    [IO.Directory]::CreateDirectory($Dest) | Out-Null
    Assert-Destination
    $logPath = Join-Path $Dest 'pull.log'

    $stage = 'configuration'
    if ($env:VM) {
        $target = $env:VM
        $key = $env:KEY
    } else {
        $configFile = Join-Path $PSScriptRoot '..\..\deploy\synology\config.env'
        if (-not (Test-Path -LiteralPath $configFile -PathType Leaf)) { Stop-Pull 'missing-config' }
        $vmHost = Get-Cfg 'DEPLOY_HOST'
        $vmUser = Get-Cfg 'DEPLOY_USER'
        $key = Get-Cfg 'DEPLOY_SSH_KEY'
        if ($key -like '~*') { $key = $key -replace '^~', $env:USERPROFILE }
        if (-not $vmHost -or -not $vmUser) { Stop-Pull 'missing-target' }
        $target = "$vmUser@$vmHost"
    }

    $sshOpts = @('-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'StrictHostKeyChecking=accept-new')
    if ($key) { $sshOpts += @('-i', $key) }

    $stage = 'list'
    $list = Invoke-Remote "find /var/lib/datacore/backups -mindepth 1 -maxdepth 1 -type d -name 'mongo-*' -printf '%p\n'"
    Assert-Remote $list
    if ($list.Lines.Count -eq 0) { Stop-Pull 'empty' }
    $ts = ''
    foreach ($directory in $list.Lines) {
        if ($directory -cnotmatch ("^/var/lib/datacore/backups/mongo-($stampPattern)\z") -or
            -not (Test-Stamp $Matches[1])) { Stop-Pull 'invalid-snapshot' }
        if ([string]::CompareOrdinal($Matches[1], $ts) -gt 0) { $ts = $Matches[1] }
    }

    $stage = 'local-archive'
    $name = "datacore-$ts.tgz"
    $archive = Join-Path $Dest $name
    if (@(Get-LocalArchives | Where-Object { [string]::CompareOrdinal($_.Name, $name) -gt 0 }).Count -gt 0) {
        Stop-Pull 'newer-local-snapshot'
    }
    $current = Protected-Item $archive
    if ($current -and ($current.PSIsContainer -or $current.Name -cne $name)) { Stop-Pull 'unexpected-file' }
    if (-not (Test-Path -LiteralPath $tar -PathType Leaf)) { Stop-Pull 'tar-unavailable' }

    $kind = Get-ArchiveKind $archive $ts
    if ($kind -ne 'invalid') {
        Assert-ArchiveCoverage $kind
        Log "verified existing $name"
    } else {
        if ($current) { Log "existing archive invalid: $name" }
        $nonce = [guid]::NewGuid().ToString('N')
        $remotePart = "/tmp/datacore-pull-$ts-$nonce.tgz"
        $localPart = Join-Path $Dest "$name.$nonce.part"
        try {
            $stage = 'pack'
            $pack = ('umask 077 && cd /var/lib/datacore/backups && tar -czf {0} mongo-{1} $(test -d uploads-{1} && echo uploads-{1}) && echo PACKED' -f $remotePart, $ts)
            $packed = Invoke-Remote $pack
            Assert-Remote $packed
            if ($packed.Lines.Count -ne 1 -or $packed.Lines[0] -cne 'PACKED') { Stop-Pull 'no-confirmation' }

            $stage = 'size'
            $size = Invoke-Remote "stat -c %s $remotePart"
            Assert-Remote $size
            $expected = 0L
            if ($size.Lines.Count -ne 1 -or $size.Lines[0] -cnotmatch '\A[0-9]+\z' -or
                -not [long]::TryParse($size.Lines[0], [ref]$expected) -or $expected -le 0) { Stop-Pull 'unconfirmed' }

            $stage = 'download'
            $verified = $false
            for ($attempt = 1; $attempt -le 3; $attempt++) {
                Assert-Destination
                if (Protected-Item $localPart) { Remove-Item -LiteralPath $localPart -Force }
                $download = Invoke-Native 'scp.exe' (@('-q') + $sshOpts + @(($target + ':' + $remotePart), $localPart))
                $part = Protected-Item $localPart
                if ($null -eq $download.Code) { Stop-Pull 'scp-unavailable' }
                if ($download.Code -ne 0) {
                    $reason = "scp-exit-$($download.Code)"
                } elseif (-not $part -or $part.PSIsContainer -or $part.Length -ne $expected) {
                    $reason = 'size-mismatch'
                } else {
                    $kind = Get-ArchiveKind $localPart $ts
                    if ($kind -ne 'invalid') {
                        $verified = $true
                        break
                    }
                    $reason = 'invalid-archive'
                }
                Log "download attempt=$attempt code=$reason"
                if ($attempt -lt 3) { Start-Sleep -Seconds 5 }
            }
            if (-not $verified) { Stop-Pull $reason }
        } finally {
            $cleaned = Invoke-Remote "rm -f $remotePart"
            $cleanupFailure = Get-RemoteFailure $cleaned
            if ($cleanupFailure) {
                if ($verified) {
                    $stage = 'remote-cleanup'
                    Stop-Pull $cleanupFailure
                } else {
                    $note = "ERROR stage=remote-cleanup code=$cleanupFailure"
                    try { Log $note } catch { Write-Host $note }
                }
            }
        }

        $stage = 'publish'
        Assert-ArchiveCoverage $kind
        Assert-Destination
        $part = Protected-Item $localPart
        if (-not $part -or $part.PSIsContainer) { Stop-Pull 'missing-part' }
        $current = Protected-Item $archive
        if ($current) {
            if ($current.PSIsContainer -or $current.Name -cne $name) { Stop-Pull 'unexpected-file' }
            [IO.File]::Replace($localPart, $archive, [NullString]::Value)
        } else {
            [IO.File]::Move($localPart, $archive)
        }
        Log "downloaded and verified $name"
    }

    $stage = 'rotation'
    $current = Protected-Item $archive
    if (-not $current -or $current.PSIsContainer -or $current.Name -cne $name) { Stop-Pull 'missing-verified-archive' }
    foreach ($old in Get-LocalArchives) {
        if ([string]::CompareOrdinal($old.Name, $name) -ge 0) { continue }
        Assert-Destination
        $item = Protected-Item $old.FullName
        if ($item -and -not $item.PSIsContainer) {
            Remove-Item -LiteralPath $item.FullName -Force
            Log "rotated out $($item.Name)"
        }
    }
} catch {
    $message = "ERROR stage=$stage code=$failure"
    try { Log $message } catch { Write-Host $message }
    $exitCode = 1
} finally {
    if ($localPart) {
        try {
            Assert-Destination
            $part = Protected-Item $localPart
            if ($part -and -not $part.PSIsContainer) { Remove-Item -LiteralPath $localPart -Force }
        } catch {
            Write-Host 'ERROR stage=local-cleanup code=local-error'
            $exitCode = 1
        }
    }
}
exit $exitCode
