param([string]$OutDir = $PSScriptRoot)
$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
    $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    if (-not (Test-Path -LiteralPath $csc)) {
        throw "未找到 .NET Framework 4.8 编译器：$csc"
    }
    [void][IO.Directory]::CreateDirectory($OutDir)
    $opts = @(
        '/nologo', '/target:winexe', '/optimize+', '/codepage:65001',
        '/reference:System.Windows.Forms.dll',
        '/reference:System.Drawing.dll',
        '/reference:System.Web.Extensions.dll'
    )
    $art = Join-Path $OutDir 'CCCC-IconBuild.exe'
    & $csc @opts /define:MAKE_ICONS "/out:$art" CCCC-Icons.cs
    if ($LASTEXITCODE -ne 0) { throw 'Icon compiler failed.' }
    $proc = Start-Process -FilePath $art -WorkingDirectory $OutDir -WindowStyle Hidden -PassThru -Wait
    if ($proc.ExitCode -ne 0) { throw 'Icon generation failed.' }
    Remove-Item -LiteralPath $art -Force
    $iconPath = Join-Path $OutDir 'CCCC-Open.ico'
    $exePath = Join-Path $OutDir 'CCCC-Tray.exe'
    & $csc @opts "/win32icon:$iconPath" "/out:$exePath" CCCC-Icons.cs CCCC-Tray.cs CCCC-Service.cs
    if ($LASTEXITCODE -ne 0) { throw 'Tray compiler failed.' }
    Write-Host "Built $exePath"
} finally { Pop-Location }
