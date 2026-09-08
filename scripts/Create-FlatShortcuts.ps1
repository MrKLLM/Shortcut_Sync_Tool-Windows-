<#
.SYNOPSIS
    把一个多层级图片目录「扁平化」到一个目录里，只建链接、不复制原图。

.DESCRIPTION
    典型场景：D:\美图\鸣潮\官图和二创 下面按角色分了 38 个子目录，
    想在一个窗口里翻看全部 832 张图，但不想复制一份（浪费空间、又会有两份需要维护）。

    本脚本会为每个源文件在输出目录创建一个「快捷方式(.lnk)」或「硬链接」：
      · 快捷方式 .lnk —— 不需要管理员权限，跨盘也能用；资源管理器中显示为快捷方式图标。
      · 硬链接       —— 必须与源盘同一分区；它是真实文件，缩略图、图片查看器连翻、一切如常，
                        删除硬链接不会影响原文件（引用计数）。看图体验最好，推荐同盘时使用。

    原文件永远只读：脚本不会移动、重命名或删除任何原始图片。

.PARAMETER Source
    源目录，可传多个，用逗号分隔。默认 D:\美图\鸣潮\官图和二创

.PARAMETER Output
    输出目录（会自动创建）。默认在源目录同级建 "xxx(扁平视图)"

.PARAMETER Mode
    生成模式：Shortcut（默认，.lnk 快捷方式）或 HardLink（硬链接）

.PARAMETER Extensions
    要纳入的扩展名，默认 jpg,jpeg,png,gif,webp,bmp,mp4,webm

.PARAMETER Naming
    命名规则：
      Flat        沿用原文件名，重名自动加 (2)(3)
      Parent      「角色目录名_原文件名」（默认，最推荐，Explorer 里同一角色自然相邻）
      FullPath    「一级_二级_原文件名」
      ParentIndex 「角色目录名_原文件名_001」，带序号，完全按目录顺序排列

.PARAMETER MaxDepth
    最大递归层级，0 表示不限。默认 0

.PARAMETER MinSizeKB
    小于该体积(KB)的文件跳过（可用来过滤掉表情包/缩略图）。默认 0 不过滤

.PARAMETER Filter
    文件名关键字过滤，只处理包含该字串的文件。默认空

.PARAMETER Clean
    生成前先清空输出目录里的旧 .lnk

.PARAMETER Open
    完成后自动打开输出目录

.EXAMPLE
    # 最常用：把鸣潮官图和二创扁平到 "(扁平视图)" 目录，用快捷方式
    .\Create-FlatShortcuts.ps1

.EXAMPLE
    # 同盘推荐：用硬链接，缩略图和连翻体验最好
    .\Create-FlatShortcuts.ps1 -Mode HardLink -Clean

.EXAMPLE
    # 自定义：多个源目录 + 只看 png + 带序号命名
    .\Create-FlatShortcuts.ps1 -Source "D:\美图\鸣潮\官图和二创","D:\美图\鸣潮\AI" -Extensions png -Naming ParentIndex
#>
[CmdletBinding()]
param(
    [string[]]$Source = @("D:\美图\鸣潮\官图和二创"),
    [string]$Output = "",
    [ValidateSet('Shortcut', 'HardLink')]
    [string]$Mode = 'Shortcut',
    [string[]]$Extensions = @('jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'mp4', 'webm'),
    [ValidateSet('Flat', 'Parent', 'FullPath', 'ParentIndex')]
    [string]$Naming = 'Parent',
    [string]$Separator = '_',
    [int]$MaxDepth = 0,
    [int]$MinSizeKB = 0,
    [string]$Filter = "",
    [switch]$Clean,
    [switch]$Open
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

# ---------- 输出目录默认值 ----------
if (-not $Output) {
    $first = $Source[0].TrimEnd('\')
    $Output = "$first(扁平视图)"
}

# ---------- 前置检查 ----------
foreach ($s in $Source) {
    if (-not (Test-Path -LiteralPath $s)) { throw "源目录不存在：$s" }
}
if (-not (Test-Path -LiteralPath $Output)) {
    New-Item -ItemType Directory -Path $Output -Force | Out-Null
}
$outFull = (Resolve-Path -LiteralPath $Output).ProviderPath

Write-Host "源目录：$($Source -join ' | ')" -ForegroundColor Cyan
Write-Host "输出目录：$outFull" -ForegroundColor Cyan
Write-Host "模式：$Mode    命名：$Naming`n" -ForegroundColor Cyan

# ---------- 清空旧快捷方式 ----------
if ($Clean) {
    $old = Get-ChildItem -LiteralPath $outFull -Filter *.lnk -File -ErrorAction SilentlyContinue
    if ($old) {
        Write-Host "清理旧快捷方式 $($old.Count) 个..." -ForegroundColor Yellow
        $old | Remove-Item -Force
    }
}

# ---------- 收集文件 ----------
$extSet = @{}
foreach ($e in $Extensions) { $extSet[$e.Trim('.').ToLower()] = $true }

$files = @()
foreach ($s in $Source) {
    $rootFull = (Resolve-Path -LiteralPath $s).ProviderPath
    # 源根目录名：即使源就是「西格莉卡」这样的角色目录，也能拼出有意义的前缀
    $rootName = Split-Path -LiteralPath $rootFull -Leaf
    # 是否叶子目录（下面没有子目录）：决定根层散图要不要带目录名前缀
    $topIsLeaf = -not (@(Get-ChildItem -LiteralPath $rootFull -Directory -ErrorAction SilentlyContinue).Count -gt 0)
    $all = Get-ChildItem -LiteralPath $rootFull -Recurse -File -ErrorAction SilentlyContinue
    foreach ($f in $all) {
        # 排除输出目录自身（防止递归套娃）
        if ($f.DirectoryName.StartsWith($outFull)) { continue }
        if ($extSet.Count -gt 0 -and -not $extSet.ContainsKey($f.Extension.Trim('.').ToLower())) { continue }
        if ($MinSizeKB -gt 0 -and $f.Length -lt ($MinSizeKB * 1024)) { continue }
        if ($Filter -and -not $f.Name.ToLower().Contains($Filter.ToLower())) { continue }

        $rel = [System.IO.Path]::GetRelativePath($rootFull, $f.FullName)
        $depth = ($rel -split '\\').Count
        if ($MaxDepth -gt 0 -and $depth -gt $MaxDepth) { continue }

        $dir = if ($rel -match '\\') { $rel.Substring(0, $rel.LastIndexOf('\')) } else { '' }
        $group = if ($dir) { "$rootName\$dir" } else { $rootName }

        $files += [pscustomobject]@{
            FullName = $f.FullName
            Rel       = $rel
            Dir       = $dir
            Group     = $group
            TopIsLeaf = $topIsLeaf
            Base     = [System.IO.Path]::GetFileNameWithoutExtension($f.Name)
            Ext      = $f.Extension
        }
    }
}

Write-Host "共找到 $($files.Count) 个文件，开始生成..." -ForegroundColor Green

# ---------- 生成 ----------
$used = @{}          # 目标名去重（Windows 文件名不区分大小写）
$seq  = @{}          # ParentIndex 模式下的目录内序号
$created = 0; $skipped = 0; $failed = 0
$shell = $null
if ($Mode -eq 'Shortcut') { $shell = New-Object -ComObject WScript.Shell }

$sw = [System.Diagnostics.Stopwatch]::StartNew()

foreach ($f in $files) {
    # 计算目标文件名：以 Group「源根名\子目录」为基础，任何选源方式都不会丢前缀
    $baseName = $f.Base
    $segs = @($f.Group -split '\\' | Where-Object { $_ })
    $rest = if ($segs.Count -gt 1) { $segs[1..($segs.Count - 1)] } else { @() }

    # 前缀：优先取源内第一层目录名（角色名）；源是叶子目录时用源根名；源根层散图不加前缀
    $prefix = ''
    if ($rest.Count -gt 0) { $prefix = $rest[0] }
    elseif ($f.TopIsLeaf) { $prefix = $segs[0] }

    switch ($Naming) {
        'Parent' {
            if ($prefix) { $baseName = "$prefix$Separator$($f.Base)" }
        }
        'FullPath' {
            if ($segs.Count -gt 0) { $baseName = "$(($segs -join $Separator))$Separator$($f.Base)" }
        }
        'ParentIndex' {
            if ($prefix) { $baseName = "$prefix$Separator$($f.Base)" }
            $key = $f.Group
            $n = if ($seq.ContainsKey($key)) { $seq[$key] + 1 } else { 1 }
            $seq[$key] = $n
            $baseName = "${baseName}$Separator$($n.ToString('000'))"
        }
    }

    $name = "$baseName$($f.Ext)"
    if ($Mode -eq 'Shortcut') { $name = "$name.lnk" }
    $name = $name -replace '[\\/:*?"<>|]', '_'

    # 重名规避
    if ($used.ContainsKey($name.ToLower())) {
        $i = 2
        while ($used.ContainsKey("$baseName ($i)$($f.Ext)$(if($Mode -eq 'Shortcut'){'.lnk'})".ToLower())) { $i++ }
        $name = "$baseName ($i)$($f.Ext)$(if($Mode -eq 'Shortcut'){'.lnk'})"
    }
    $used[$name.ToLower()] = $true

    $dst = Join-Path $outFull $name

    if (Test-Path -LiteralPath $dst) { $skipped++; continue }

    try {
        if ($Mode -eq 'Shortcut') {
            $sc = $shell.CreateShortcut($dst)
            $sc.TargetPath = $f.FullName
            $sc.WorkingDirectory = $f.DirectoryName
            $sc.Save()
            [void][System.Runtime.Interopservices.Marshal]::ReleaseComObject($sc)
        }
        else {
            # 硬链接：调用 mklink /H，兼容各版本 PowerShell
            $out = & cmd.exe /c mklink /H "`"$dst`"" "`"$($f.FullName)`"" 2>&1
            if ($LASTEXITCODE -ne 0) { throw ($out -join ' ') }
        }
        $created++
        if ($created % 100 -eq 0) { Write-Host "  已生成 $created / $($files.Count)..." -ForegroundColor DarkGray }
    }
    catch {
        $failed++
        Write-Host "  失败：$name —— $($_.Exception.Message)" -ForegroundColor Red
    }
}

if ($shell) { [void][System.Runtime.Interopservices.Marshal]::ReleaseComObject($shell) }
$sw.Stop()

Write-Host "`n完成！耗时 $($sw.Elapsed.TotalSeconds.ToString('0.0')) 秒" -ForegroundColor Green
Write-Host "  生成 $created 个，跳过(已存在) $skipped 个，失败 $failed 个" -ForegroundColor Green
Write-Host "  输出目录：$outFull" -ForegroundColor Green

if ($Open) { Start-Process explorer.exe -ArgumentList $outFull }
