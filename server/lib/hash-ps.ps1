# hash-ps.ps1 —— 批量提取图片灰度网格（供 Node 计算 dHash）
#
# 为什么用 PowerShell：.NET 的 System.Drawing 能稳定解码 jpg/png/bmp/gif，
# 零 npm 依赖；webp 不支持，解码失败会以 E 行上报，由 Node 跳过。
#
# 输入：-ListJson  UTF-8 JSON 文件，形如 [{"i":0,"p":"D:\\a.jpg"}, ...]
# 输出：每张图一行  R <序号> <72字节灰度的base64>   （9 宽 x 8 高，行优先）
#       失败一行    E <序号> <错误信息>
#       结束一行    DONE

param([string]$ListJson)

$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Drawing | Out-Null

$list = [System.IO.File]::ReadAllText($ListJson, [System.Text.Encoding]::UTF8) | ConvertFrom-Json

foreach ($item in $list) {
    $img = $null
    $bmp = $null
    $g = $null
    try {
        $img = [System.Drawing.Image]::FromFile($item.p)
        $bmp = New-Object System.Drawing.Bitmap -ArgumentList 9, 8
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $rect = New-Object System.Drawing.Rectangle -ArgumentList 0, 0, 9, 8
        $g.DrawImage($img, $rect)

        $bytes = New-Object 'System.Collections.Generic.List[byte]'
        for ($y = 0; $y -lt 8; $y++) {
            for ($x = 0; $x -lt 9; $x++) {
                $c = $bmp.GetPixel($x, $y)
                $gray = [byte](($c.R * 299 + $c.G * 587 + $c.B * 114) / 1000)
                $bytes.Add($gray)
            }
        }
        Write-Output ("R {0} {1}" -f $item.i, [Convert]::ToBase64String($bytes.ToArray()))
    }
    catch {
        $msg = ($_.Exception.Message -replace '\r?\n', ' ')
        if ($msg.Length -gt 140) { $msg = $msg.Substring(0, 140) }
        Write-Output ("E {0} {1}" -f $item.i, $msg)
    }
    finally {
        if ($g) { $g.Dispose() }
        if ($bmp) { $bmp.Dispose() }
        if ($img) { $img.Dispose() }
    }
}

Write-Output "DONE"
