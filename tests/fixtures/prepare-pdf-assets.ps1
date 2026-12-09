# Run from Windows PowerShell on a disposable copy of tests/fixtures.
# Uses only Windows System.Drawing, no network or downloaded fonts.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$folder = Join-Path $PSScriptRoot 'pdf-assets'
New-Item -ItemType Directory -Force -Path $folder | Out-Null
$specs = @(@{ W=1600; H=900; Color='SteelBlue' }, @{ W=700; H=2200; Color='SeaGreen' }, @{ W=2400; H=500; Color='DarkOrange' })
for ($i=0; $i -lt $specs.Count; $i++) {
    $spec=$specs[$i]
    $path=Join-Path $folder ("image-"+($i+1)+".png")
    if (Test-Path $path) { throw "Existing fixture: $path" }
    $bitmap=New-Object System.Drawing.Bitmap($spec.W,$spec.H)
    $graphics=[System.Drawing.Graphics]::FromImage($bitmap)
    $font=New-Object System.Drawing.Font('Microsoft YaHei',36)
    try {
        $graphics.Clear([System.Drawing.Color]::FromName($spec.Color))
        $graphics.DrawString(("图片 "+($i+1)+" / "+$spec.W+" x "+$spec.H),$font,[System.Drawing.Brushes]::White,20,20)
        $bitmap.Save($path,[System.Drawing.Imaging.ImageFormat]::Png)
    } finally { $font.Dispose(); $graphics.Dispose(); $bitmap.Dispose() }
}
Get-FileHash (Join-Path $folder '*.png') -Algorithm SHA256
