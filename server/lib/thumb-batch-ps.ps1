# thumb-batch-ps.ps1 - batch-generate downscaled JPEG thumbnails.
# Input : JSON list file, items: { "i": <index>, "src": <path>, "dst": <path>, "maxSide": <int?> }
# Output: per item "R <i>" on success, "E <i> <message>" on failure, then "DONE".
# Pure ASCII on purpose: PS 5.1 misreads BOM-less UTF-8 comments as GBK and may
# silently swallow the statements that follow (zero stderr, exit 0).
param([string]$ListJson = '')
$ErrorActionPreference = 'Continue'
try { Add-Type -AssemblyName System.Drawing } catch { Write-Output ('E -1 ' + $_.Exception.Message); exit 1 }

$items = @()
try {
  $raw = [System.IO.File]::ReadAllText($ListJson, [System.Text.Encoding]::UTF8)
  $items = $raw | ConvertFrom-Json
} catch {
  Write-Output ('E -1 ' + $_.Exception.Message)
  Write-Output 'DONE'
  exit 0
}

foreach ($it in $items) {
  try {
    $bmp = [System.Drawing.Bitmap]::FromFile($it.src)
    try {
      $maxSide = 480
      if ($it.PSObject.Properties['maxSide'] -and $it.maxSide) { $maxSide = [int]$it.maxSide }
      $w = $bmp.Width
      $h = $bmp.Height
      $scale = [Math]::Min(1.0, $maxSide / [Math]::Max($w, $h))
      $tw = [Math]::Max(1, [int]([Math]::Round($w * $scale)))
      $th = [Math]::Max(1, [int]([Math]::Round($h * $scale)))
      $out = New-Object System.Drawing.Bitmap -ArgumentList $tw, $th
      try {
        $g = [System.Drawing.Graphics]::FromImage($out)
        try {
          $g.Clear([System.Drawing.Color]::White)
          $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
          $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
          $g.DrawImage($bmp, 0, 0, $tw, $th)
        } finally { $g.Dispose() }
        $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
        $ep = New-Object System.Drawing.Imaging.EncoderParameters -ArgumentList 1
        $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter -ArgumentList ([System.Drawing.Imaging.Encoder]::Quality), ([long]80)
        $out.Save($it.dst, $codec, $ep)
      } finally { $out.Dispose() }
      Write-Output ('R ' + $it.i)
    } finally { $bmp.Dispose() }
  } catch {
    $msg = $_.Exception.Message -replace "`r", ' ' -replace "`n", ' '
    Write-Output ('E ' + $it.i + ' ' + $msg)
  }
}
Write-Output 'DONE'
