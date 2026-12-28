param([string]$DesktopDir = [Environment]::GetFolderPath('Desktop'))
$ErrorActionPreference = 'Stop'
$trayDir = $PSScriptRoot
$tray = Join-Path $trayDir 'CCCC-Tray.exe'
if (-not (Test-Path -LiteralPath $tray)) {
    throw "找不到 CCCC-Tray.exe：$tray。请先运行 Build-CCCC-Tray.ps1 编译托盘程序。"
}
$ws = New-Object -ComObject WScript.Shell

function New-Link([string]$name, [string]$arg, [string]$icon, [string]$desc) {
    $path = Join-Path $DesktopDir $name
    $s = $ws.CreateShortcut($path)
    $s.TargetPath = $tray
    $s.Arguments = $arg
    $s.WorkingDirectory = $trayDir
    $s.IconLocation = (Join-Path $trayDir $icon) + ',0'
    $s.Description = $desc
    $s.Save()
    Write-Host "已创建：$path"
}

New-Link 'CCCC.lnk' '--start' 'CCCC-Open.ico' '启动或打开 CCCC 工作台，在系统托盘中管理服务'
New-Link 'CCCC 全部退出.lnk' '--stop' 'CCCC-Stop.ico' '退出本机 CCCC 工作台及其成员'
Write-Host '桌面快捷方式已创建。'
