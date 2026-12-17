# Build separate NSIS installers from one checkout. Never publish directly.
param([string]$OutputDir = 'release-assets', [switch]$StandardOnly)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$version = (Get-Content -LiteralPath 'package.json' -Raw | ConvertFrom-Json).version
$config = Get-Content -LiteralPath 'src-tauri/tauri.conf.json' -Raw | ConvertFrom-Json
$offline = Get-Content -LiteralPath 'src-tauri/tauri.offline.conf.json' -Raw | ConvertFrom-Json
if ($version -ne $config.version -or $config.bundle.windows.webviewInstallMode.type -ne 'downloadBootstrapper' -or $offline.bundle.windows.webviewInstallMode.type -ne 'offlineInstaller') { throw 'Version or WebView2 installation configuration mismatch.' }
$bundle = 'src-tauri/target/release/bundle/nsis'
if (Test-Path -LiteralPath $OutputDir) { throw 'Output directory already exists; use a fresh directory.' }
New-Item -ItemType Directory -Path $OutputDir | Out-Null
function Build-Installer([string]$flavor, [string]$overlay) {
    if (Test-Path -LiteralPath $bundle) {
        $stale = @(Get-ChildItem -LiteralPath $bundle -Filter '*.exe' -File)
        if ($stale.Count -ne 0) { throw 'Stale NSIS installers found; move them out before building.' }
    }
    $cliArgs = @('--yes', '@tauri-apps/cli@2.12.6', 'build', '--bundles', 'nsis')
    if ($overlay) { $cliArgs += @('--config', $overlay) }
    & npx.cmd @cliArgs | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Tauri $flavor build failed ($LASTEXITCODE)." }
    $installers = @(Get-ChildItem -LiteralPath $bundle -Filter '*.exe' -File)
    if ($installers.Count -ne 1 -or $installers[0].Name -notmatch ('^SuperMarkdown_' + [regex]::Escape($version) + '_x64-setup\.exe$')) { throw "Expected one versioned Windows x64 NSIS installer for $flavor." }
    $name = if ($flavor -eq 'offline') { "SuperMarkdown-$version-windows-x64-offline-setup.exe" } else { "SuperMarkdown-$version-windows-x64-setup.exe" }
    $dest = Join-Path $OutputDir $name
    Move-Item -LiteralPath $installers[0].FullName -Destination $dest
    return Get-Item -LiteralPath $dest
}
$standard = Build-Installer 'standard' ''
$installers = @($standard)
if (-not $StandardOnly) {
    $embedded = Build-Installer 'offline' 'src-tauri/tauri.offline.conf.json'
    # Size gate catches obvious packaging regressions.
    if ($embedded.Length -lt 50MB -or ($embedded.Length - $standard.Length) -lt 50MB) { throw 'Offline installer unexpectedly small; check embedded WebView2 payload.' }
    $installers += $embedded
}
$checksums = foreach ($installer in $installers) {
    $digest = (Get-FileHash -LiteralPath $installer.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    Write-Host "$($installer.Name): $($installer.Length) bytes, SHA256 $digest"
    "$digest  $($installer.Name)"
}
$checksums | Set-Content -LiteralPath (Join-Path $OutputDir 'SHA256SUMS.txt') -Encoding utf8NoBOM
if ($env:GITHUB_STEP_SUMMARY) {
    foreach ($installer in $installers) {
        "$($installer.Name) ($($installer.Length) bytes)" | Out-File -FilePath $env:GITHUB_STEP_SUMMARY -Append -Encoding utf8
    }
    $checksums | Out-File -FilePath $env:GITHUB_STEP_SUMMARY -Append -Encoding utf8
}
