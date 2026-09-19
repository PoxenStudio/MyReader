# Sets the environment for OpenHarmony builds in the current PowerShell session.
# Dot-source it (note the leading dot):
#   . .\ops\harmony\env.ps1
#   . .\ops\harmony\env.ps1 -DevEco "E:\DevEcoStudio"
param([string]$DevEco = "D:\DevEcoStudio")

$repo = (Resolve-Path "$PSScriptRoot\..\..").Path
$env:OHOS_HOME = "$DevEco\sdk\default\openharmony"
$env:OHOS_SDK_HOME = $env:OHOS_HOME
$env:DEV_ECO_STUDIO_INSTALL_PATH = $DevEco
$env:JAVA_HOME = "$DevEco\jbr"
$cliDir = "$repo\packages\tauri\target\release"
$env:Path = "$DevEco\tools\hvigor\bin;$DevEco\tools\ohpm\bin;$DevEco\jbr\bin;$env:OHOS_HOME\toolchains;$cliDir;$env:Path"

if (-not (Test-Path "$cliDir\cargo-tauri.exe")) {
    Write-Warning "cargo-tauri.exe not found in $cliDir. Build it first: cd packages/tauri; cargo build --release -p tauri-cli"
}
Write-Host "OpenHarmony env ready (DevEco: $DevEco). Run cargo-tauri from the app/ directory."
