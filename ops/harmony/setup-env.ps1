<#
.SYNOPSIS
  Checks (and optionally installs) the parts of the HarmonyOS/OpenHarmony
  toolchain that can be automated on Windows, and reports what still
  requires manual setup (Huawei developer account, SDK download, signing
  certs). This is environment bootstrap only -- it does not build an app.

  See document/HarmonyOS_适配可行性评估.md for the feasibility context and
  ops/harmony/README.md for the full manual checklist.

.PARAMETER InstallRustTargets
  Run `rustup target add` for the OpenHarmony targets.

.PARAMETER InstallOhrs
  Run `cargo install ohrs` (cargo helper for cross-compiling to OHOS).

.EXAMPLE
  ./ops/harmony/setup-env.ps1
  ./ops/harmony/setup-env.ps1 -InstallRustTargets -InstallOhrs
#>

[CmdletBinding()]
param(
    [switch]$InstallRustTargets,
    [switch]$InstallOhrs
)

$ErrorActionPreference = 'Stop'

$ohosTargets = @(
    'aarch64-unknown-linux-ohos',
    'armv7-unknown-linux-ohos',
    'x86_64-unknown-linux-ohos'
)

$results = New-Object System.Collections.Generic.List[object]

function Add-Result {
    param(
        [string]$Name,
        [bool]$Ok,
        [string]$Detail,
        [string]$ManualHint = ''
    )
    $results.Add([pscustomobject]@{
        Name       = $Name
        Ok         = $Ok
        Detail     = $Detail
        ManualHint = $ManualHint
    }) | Out-Null
}

function Test-Command {
    param([string]$Name)
    return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

# --- Node.js / pnpm (already required by the rest of the project) ---
if (Test-Command node) {
    $nodeVersion = (node --version) -replace '^v', ''
    $major = [int]($nodeVersion.Split('.')[0])
    Add-Result -Name 'Node.js >= 22 (required by hvigor)' -Ok ($major -ge 22) -Detail "found v$nodeVersion"
} else {
    Add-Result -Name 'Node.js >= 22 (required by hvigor)' -Ok $false -Detail 'not found' -ManualHint 'Install Node.js 22+ (already a project prerequisite).'
}

if (Test-Command pnpm) {
    Add-Result -Name 'pnpm' -Ok $true -Detail (pnpm --version)
} else {
    Add-Result -Name 'pnpm' -Ok $false -Detail 'not found' -ManualHint 'Install pnpm (already a project prerequisite).'
}

# --- JDK 17+ (hvigor dependency) ---
$javaOk = $false
$javaDetail = 'not found'
if (Test-Command java) {
    $prevEAP = $ErrorActionPreference
    try {
        # java -version writes to stderr; under $ErrorActionPreference = 'Stop'
        # a redirected native stderr line becomes a terminating error, so relax
        # it just for this call.
        $ErrorActionPreference = 'Continue'
        $javaVersionRaw = (& java -version 2>&1 | Select-Object -First 1) -join ''
        $ErrorActionPreference = $prevEAP
        if ($javaVersionRaw -match '"(\d+)(\.\d+)*') {
            $javaMajor = [int]$Matches[1]
            if ($javaMajor -eq 1) { $javaMajor = 8 } # legacy "1.8" style versioning
            $javaOk = $javaMajor -ge 17
        }
        $javaDetail = $javaVersionRaw
    } catch {
        $javaDetail = "java found but version check failed: $_"
    } finally {
        $ErrorActionPreference = $prevEAP
    }
}
Add-Result -Name 'JDK >= 17 (hvigor dependency)' -Ok $javaOk -Detail $javaDetail `
    -ManualHint 'Install a JDK 17+, or use the one bundled with DevEco Studio (Studio\jbr).'

# --- Rust + rustup ---
$rustupOk = Test-Command rustup
$rustupDetail = if ($rustupOk) { (rustup --version | Select-Object -First 1) } else { 'not found' }
Add-Result -Name 'rustup' -Ok $rustupOk -Detail $rustupDetail `
    -ManualHint 'Install rustup: https://rustup.rs'

if ($rustupOk) {
    $installedTargets = (rustup target list --installed) -join "`n"
    foreach ($target in $ohosTargets) {
        $has = $installedTargets -match [regex]::Escape($target)
        if (-not $has -and $InstallRustTargets) {
            Write-Host "Installing rust target $target ..." -ForegroundColor Cyan
            rustup target add $target
            $has = $true
        }
        Add-Result -Name "rust target: $target" -Ok $has -Detail $(if ($has) { 'installed' } else { 'missing' }) `
            -ManualHint "Run: rustup target add $target  (or re-run this script with -InstallRustTargets)"
    }
}

# --- ohrs (cargo helper for OHOS cross-compilation/packaging) ---
$ohrsOk = Test-Command ohrs
if (-not $ohrsOk -and $InstallOhrs -and (Test-Command cargo)) {
    Write-Host 'Installing ohrs via cargo ...' -ForegroundColor Cyan
    cargo install ohrs
    $ohrsOk = Test-Command ohrs
}
Add-Result -Name 'ohrs (cargo OHOS helper)' -Ok $ohrsOk -Detail $(if ($ohrsOk) { 'installed' } else { 'missing' }) `
    -ManualHint 'Run: cargo install ohrs  (or re-run this script with -InstallOhrs)'

# --- OpenHarmony SDK / DevEco command line tools ---
# The Command Line Tools download requires signing in with a Huawei developer
# account, so that path can't be automated. But a full DevEco Studio install
# already bundles the SDK + hvigorw/ohpm under its own install dir, on
# whichever drive it was installed to -- search for that too, not just env
# vars and a hardcoded C:\ path.
$sdkEnvCandidates = @('OHOS_SDK_HOME', 'DEVECO_SDK_HOME', 'HOS_SDK_HOME')
$sdkPath = $null
foreach ($envName in $sdkEnvCandidates) {
    $value = [System.Environment]::GetEnvironmentVariable($envName)
    if ($value -and (Test-Path $value)) {
        $sdkPath = $value
        break
    }
}

$devEcoRoot = $null
if (-not $sdkPath) {
    $commonSdkPaths = @(
        "$env:LOCALAPPDATA\Huawei\Sdk",
        "$env:USERPROFILE\AppData\Local\OpenHarmony\Sdk"
    )
    foreach ($p in $commonSdkPaths) {
        if (Test-Path $p) { $sdkPath = $p; break }
    }
}
if (-not $sdkPath) {
    # DevEco Studio can be installed on any drive letter; probe each fixed
    # drive's "Program Files\Huawei\DevEco Studio" rather than assuming C:.
    $driveRoots = (Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Root -match '^[A-Za-z]:\\$' }).Root
    foreach ($drive in $driveRoots) {
        foreach ($pf in @('Program Files', 'Program Files (x86)')) {
            $candidate = Join-Path $drive "$pf\Huawei\DevEco Studio"
            if (Test-Path $candidate) {
                $devEcoRoot = $candidate
                $sdkCandidate = Join-Path $candidate 'sdk\default\openharmony'
                if (Test-Path $sdkCandidate) { $sdkPath = $sdkCandidate }
                break
            }
        }
        if ($devEcoRoot) { break }
    }
}
$sdkApiVersion = $null
if ($sdkPath) {
    $pkgJsonPath = Join-Path (Split-Path $sdkPath -Parent) 'sdk-pkg.json'
    if (Test-Path $pkgJsonPath) {
        try { $sdkApiVersion = (Get-Content $pkgJsonPath -Raw | ConvertFrom-Json).data.displayName } catch {}
    }
}
$sdkDetail = if ($sdkPath) { "$sdkPath$(if ($sdkApiVersion) { " ($sdkApiVersion)" })" } else { 'not found' }
Add-Result -Name 'OpenHarmony SDK' -Ok ([bool]$sdkPath) -Detail $sdkDetail `
    -ManualHint 'Requires a Huawei developer account. Download "Command Line Tools for HarmonyOS" (or install via DevEco Studio), then set OHOS_SDK_HOME to the sdk directory. See ops/harmony/README.md.'

# --- hvigorw / ohpm on PATH (or found inside a detected DevEco Studio install) ---
foreach ($tool in @(
    @{ Name = 'hvigorw'; SubPath = 'tools\hvigor\bin\hvigorw.bat' },
    @{ Name = 'ohpm'; SubPath = 'tools\ohpm\bin\ohpm.bat' }
)) {
    $ok = Test-Command $tool.Name
    $detail = if ($ok) { 'found on PATH' } else { 'not found' }
    $hint = "Add the OpenHarmony command line tools' bin directory to PATH. See ops/harmony/README.md."
    if (-not $ok -and $devEcoRoot) {
        $bundled = Join-Path $devEcoRoot $tool.SubPath
        if (Test-Path $bundled) {
            $detail = "not on PATH, but bundled with DevEco Studio at $bundled"
            $hint = "Add '$(Split-Path $bundled -Parent)' to PATH."
        }
    }
    Add-Result -Name "$($tool.Name) on PATH" -Ok $ok -Detail $detail -ManualHint $hint
}

# --- sdkmgr: only ships with the standalone Command Line Tools, not with a
# full DevEco Studio install (which manages SDK components through its own
# UI instead). Not having it is expected -- and harmless -- when the SDK
# above was already found via a DevEco Studio install.
$sdkmgrOk = Test-Command sdkmgr
if ($sdkmgrOk) {
    Add-Result -Name 'sdkmgr on PATH' -Ok $true -Detail 'found on PATH'
} elseif ($devEcoRoot) {
    Add-Result -Name 'sdkmgr on PATH' -Ok $true `
        -Detail 'not present, but not needed: SDK was found via a full DevEco Studio install, which manages components through its own UI instead of sdkmgr'
} else {
    Add-Result -Name 'sdkmgr on PATH' -Ok $false -Detail 'not found' `
        -ManualHint "Only needed if you installed the standalone Command Line Tools (no DevEco Studio). Add the command line tools' bin directory to PATH. See ops/harmony/README.md."
}

# --- Report ---
Write-Host ''
Write-Host '=== HarmonyOS toolchain check ===' -ForegroundColor Yellow
foreach ($r in $results) {
    $mark = if ($r.Ok) { '[OK]  ' } else { '[MISS]' }
    $color = if ($r.Ok) { 'Green' } else { 'Red' }
    Write-Host "$mark $($r.Name) - $($r.Detail)" -ForegroundColor $color
    if (-not $r.Ok -and $r.ManualHint) {
        Write-Host "       -> $($r.ManualHint)" -ForegroundColor DarkYellow
    }
}

$missing = $results | Where-Object { -not $_.Ok }
Write-Host ''
if ($missing.Count -eq 0) {
    Write-Host 'All automatable checks passed. This only covers the toolchain -- see document/HarmonyOS_适配可行性评估.md before starting real integration work.' -ForegroundColor Green
} else {
    Write-Host "$($missing.Count) item(s) need attention (see -> hints above). Manual steps (Huawei account, SDK download, certs) are documented in ops/harmony/README.md." -ForegroundColor Yellow
}
