$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../../../../..')).Path
$rule = Join-Path $repo 'backend/pwa/ilogic/passport-images.iLogicVb'
$inventor = Get-ChildItem (Join-Path $env:ProgramFiles 'Autodesk') -Directory |
    Where-Object { $_.Name -match '^Inventor 20\d{2}$' } |
    Sort-Object Name -Descending | ForEach-Object { Join-Path $_.FullName 'Bin/Autodesk.Inventor.Interop.dll' } |
    Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (!$inventor) { throw 'Требуется установленный Autodesk Inventor с библиотекой Interop.' }
$work = Join-Path ([IO.Path]::GetTempPath()) ('datacore-cad-regression-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($work)
Copy-Item (Join-Path $PSScriptRoot 'Regression.vb') $work
$text = (Get-Content -LiteralPath $rule -Raw -Encoding utf8) -replace '(?m)^AddReference[^\r\n]+\r?\n',''
$text = $text.Replace('Class ThisRule',("Class ThisRule" + [Environment]::NewLine + "Public Property ThisApplication As Inventor.Application"))
$source = "Imports System.Windows.Forms" + [Environment]::NewLine + "Imports Inventor" + [Environment]::NewLine + $text
Set-Content (Join-Path $work 'Rule.vb') $source -Encoding utf8
Set-Content (Join-Path $work 'NuGet.Config') '<configuration><packageSources><clear /></packageSources></configuration>' -Encoding utf8
$library = [Security.SecurityElement]::Escape($inventor)
@"
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net8.0-windows</TargetFramework><UseWindowsForms>true</UseWindowsForms><OutputType>Exe</OutputType><StartupObject>Regression</StartupObject><RootNamespace></RootNamespace></PropertyGroup>
  <ItemGroup><Reference Include="Autodesk.Inventor.Interop"><HintPath>$library</HintPath></Reference></ItemGroup>
</Project>
"@ | Set-Content (Join-Path $work 'Check.vbproj') -Encoding utf8
Push-Location $work
try {
    Write-Output ("Доказательства: " + $work)
    Write-Output ("SHA256 правила: " + (Get-FileHash -LiteralPath $rule).Hash)
    dotnet build Check.vbproj --configfile NuGet.Config -v quiet
    if ($LASTEXITCODE) { throw 'Ошибка компиляции правила или проверки.' }
    dotnet bin/Debug/net8.0-windows/Check.dll $work | Tee-Object (Join-Path $work 'result.log')
    if ($LASTEXITCODE) { throw 'Проверка Inventor не прошла.' }
} finally { Pop-Location }
