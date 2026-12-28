param([Parameter(Mandatory=$true)][string]$Source,[switch]$Probe,[switch]$CoreOnly)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$t = if ($env:CCCC_TOOLCHAIN) { $env:CCCC_TOOLCHAIN } else { Join-Path $repo 'toolchain' }
$env:CCCC_CORE_ONLY = if ($CoreOnly) { '1' } else { '0' }
$nodeBin = if ($env:CCCC_NODE_EXE) { Split-Path -Parent $env:CCCC_NODE_EXE } elseif ($env:CCCC_NODE_HOME) { $env:CCCC_NODE_HOME } else { Join-Path $repo 'bin' }

$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not $env:VCToolsInstallDir -and (Test-Path $vswhere)) {
    $vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if (-not $vs) {
        $vs = & $vswhere -latest -products '*' -property installationPath
    }
    if ($vs) {
        $vcvars = Join-Path $vs 'VC\Auxiliary\Build\vcvars64.bat'
        if (Test-Path $vcvars) {
            $tmpBat = Join-Path $env:TEMP ("cccc-vcvars-" + [guid]::NewGuid().ToString('N') + '.cmd')
            try {
                "@echo off`r`ncall `"$vcvars`" >nul && set" | Set-Content -LiteralPath $tmpBat -Encoding ASCII
                $variables = & cmd.exe /c $tmpBat
                if ($LASTEXITCODE -ne 0) { throw 'Cannot initialize the MSVC environment' }
                foreach ($line in $variables) {
                    if ($line -match '^([^=]+)=(.*)$') {
                        [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process')
                    }
                }
            } finally { Remove-Item -LiteralPath $tmpBat -Force -ErrorAction SilentlyContinue }
        }
        $cmake = Join-Path $vs 'Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin'
        if (Test-Path $cmake) { $env:Path = "$cmake;$env:Path" }
    }
}

$extraPaths = @()
if (Test-Path "$t\rust\cargo\cargo\bin") { $extraPaths += "$t\rust\cargo\cargo\bin" }
if (Test-Path "$t\rust\rustc\rustc\bin") { $extraPaths += "$t\rust\rustc\rustc\bin" }
if (Test-Path $nodeBin) { $extraPaths += $nodeBin }
if ($extraPaths.Count -gt 0) { $env:Path = ($extraPaths -join ';') + ';' + $env:Path }

$extraLib = Get-ChildItem -Path "$t\msvc\Contents\VC\Tools\MSVC\*\lib\x64" -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
if ($extraLib) { $env:LIB = "$($extraLib.FullName);$env:LIB" }
if (Test-Path "$t\cargo-home") { $env:CARGO_HOME = Join-Path $t 'cargo-home' }
if (-not $env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR = Join-Path $repo 'cccc\target' }
$env:CARGO_PROFILE_RELEASE_OPT_LEVEL = '0'
$env:CARGO_PROFILE_RELEASE_LTO = 'false'
$env:CARGO_PROFILE_RELEASE_CODEGEN_UNITS = '128'
$env:CARGO_PROFILE_RELEASE_DEBUG = '0'
$env:CARGO_BUILD_JOBS = '2'
$env:CARGO_HTTP_MULTIPLEXING = 'false'
$env:CCCC_FORCE_WEB_BUILD = '1'
if ((Test-Path $t) -and (Select-String -LiteralPath (Join-Path $Source 'crates\third-party\sherpa-onnx-sys\build.rs') -SimpleMatch 'UPSTREAM_VERSION: &str = "1.13.4"' -Quiet)) {
    $env:SHERPA_ONNX_ARCHIVE_DIR = $t
}
$env:CCCC_HOME = Join-Path $Source '.test-home'
Set-Location -LiteralPath $Source

function Run-Checked([string]$Program, [string[]]$Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program failed ($LASTEXITCODE)" }
}

Run-Checked rustc.exe @('-V')
Run-Checked cargo.exe @('-V')
Run-Checked npm.cmd @('--version')
Run-Checked cargo.exe @('metadata', '--locked', '--format-version', '1', '--no-deps') | Out-Null
if ($Probe) { exit 0 }

Run-Checked npm.cmd @('ci', '--prefix', 'web', '--no-audit', '--no-fund')
Run-Checked npm.cmd @('-C', 'web', 'run', 'typecheck')
$tests = @(
    'src/components/modals/settings/ExtensionCenter.test.tsx',
    'src/extensions.runtimeSwitches.test.tsx',
    'src/components/ContextModal/projects/ProjectBoardPanel.test.tsx',
    'src/components/ContextModal/ContextModal.projectBoard.test.tsx',
    'src/components/headless/LiveModelPicker.test.tsx',
    'src/components/headless/ModelApproval.test.tsx',
    'src/components/headless/AntigravityUsageCard.test.tsx',
    'src/pages/chat/RuntimeDock.modelTooltip.test.tsx',
    'src/hooks/chat/chatVisibility.test.ts',
    'src/hooks/useChatTab.recipientMemory.test.tsx',
    'src/hooks/useChatTab.retrySend.test.tsx',
    'src/stores/composerDraftKeep.test.ts',
    'src/pages/chat/ChatComposer.mobile.test.tsx',
    'src/components/messageBubble/CodexChat.test.tsx',
    'src/utils/privateChatRecord.test.ts',
    'src/components/AppModals.relay.test.tsx',
    'src/components/modals/RelayMessageModal.test.tsx',
    'src/components/headless/CodexPermissions.test.tsx',
    'src/components/AgentTab.dots.test.tsx',
    'src/components/modals/ActorConfigModal.scope.test.tsx'
) | Where-Object { Test-Path (Join-Path 'web' $_) }

Run-Checked npm.cmd (@('-C', 'web', 'test', '--') + $tests)
Run-Checked cargo.exe @(
    'test', '--release', '--locked', '--target', 'x86_64-pc-windows-msvc',
    '-p', 'cccc-pair-core', '-p', 'cccc-pair-web', '-p', 'cccc-pair-daemon',
    '-p', 'cccc-pair-mcp', '-p', 'cccc-pair-contracts', '--lib', '--',
    'extensions::', 'actor_listing::', 'project_board', 'ops::messaging::visibility_tests',
    'ops::messaging_inbox::tests', 'ops::local_headless::codex_chat::tests',
    'ops::local_headless::chat_permissions::tests', 'ops::local_headless::team_effort::',
    'mapping::tests::message_', 'message_args::', 'ops::magpie::',
    'ops::keeper_route::reuse::', 'antigravity_usage::', 'codex_voice_analyst::tests::unit::'
)
Run-Checked cargo.exe @('build', '--release', '--locked', '--features', 'standalone', '--target', 'x86_64-pc-windows-msvc', '-p', 'cccc', '--bin', 'cccc')
