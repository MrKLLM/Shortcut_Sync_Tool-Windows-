# thumb-ps.ps1 - decode one image and save a downscaled JPEG (max side 640, quality 80).
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File thumb-ps.ps1 -Src <path> -Dst <path>
# Pure ASCII on purpose: PS 5.1 misreads BOM-less UTF-8 comments as GBK and may
# silently swallow the statements that follow (zero stderr, exit 0).
param([string]$Src = '', [string]$Dst = '')
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Drawing
  $bmp = [System.Drawing.Bitmap]::FromFile($Src)
  try {
    $maxSide = 640
    $w = $bmp.Width
    $h = $bmp.Height
    $scale = [Math]::Min(1.0, $maxSide / [Math]::Max($w, $h))
    $tw = [Math]::Max(1, [int]([Math]::Round($w * $scale)))
    $th = [Math]::Max(1, [int]([Math]::Round($h * $scale)))
    $out = New-Object System.Drawing.Bitmap -ArgumentList $tw, $th
    try {
      $g = [System.Drawing.Graphics]::FromImage($out)
      try {
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
        $g.DrawImage($bmp, 0, 0, $tw, $th)
      } finally { $g.Dispose() }
      $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
      $ep = New-Object System.Drawing.Imaging.EncoderParameters -ArgumentList 1
      $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter -ArgumentList ([System.Drawing.Imaging.Encoder]::Quality), ([long]80)
      $out.Save($Dst, $codec, $ep)
    } finally { $out.Dispose() }
  } finally { $bmp.Dispose() }
  Write-Output 'THUMB-OK'
} catch {
  Write-Output ('THUMB-ERR ' + $_.Exception.Message)
  exit 1
}
