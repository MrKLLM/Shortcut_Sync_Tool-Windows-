<#
.SYNOPSIS
    批量创建 .lnk 快捷方式（供 Node 后端调用，也可单独使用）

.DESCRIPTION
    从一个 JSON 文件读取「目标文件 → 快捷方式」配对表，用 WScript.Shell COM 逐个生成 .lnk。
    相比 Node 侧逐个启动 COM，单进程批量处理速度快一个数量级。
    全程只读原文件，不移动、不删除、不修改任何原始图片。

.PARAMETER PairsJson
    配对表 JSON 文件路径，内容形如：
    [ {"target":"D:\\美图\\鸣潮\\官图和二创\\西格莉卡\\a.jpg", "lnk":"D:\\扁平视图\\西格莉卡_a.jpg.lnk"} ]

.PARAMETER ReportEvery
    每生成 N 个输出一行 PROGRESS:<n>，供 Node 实时回传前端进度。默认 50。

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File create-shortcuts.ps1 -PairsJson pairs.json
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$PairsJson,

    [int]$ReportEvery = 50
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

# 读取配对表（UTF8，统一用 .NET 读取，避免 Get-Content 编码/空值坑）
if (-not [System.IO.File]::Exists($PairsJson)) {
    Write-Output ("RESULT:{""done"":0,""fail"":-1}")
    Write-Output ("ERR:配对文件不存在 " + $PairsJson)
    exit 1
}
$raw = [System.IO.File]::ReadAllText($PairsJson, [System.Text.Encoding]::UTF8)
$pairs = $raw | ConvertFrom-Json
if ($null -eq $pairs) { $pairs = @() }

$shell = New-Object -ComObject WScript.Shell
$done = 0
$fail = 0

foreach ($p in $pairs) {
    try {
        $lnkPath = [string]$p.lnk
        $target  = [string]$p.target

        # 目标不存在则跳过，避免生成指向空气的快捷方式
        if (-not [System.IO.File]::Exists($target)) {
            Write-Output ("ERR:MISSING " + $target)
            $fail++
            continue
        }

        # 目录不存在则创建（用 .NET 方法，避免 Split-Path / New-Item 的参数集问题）
        $dir = [System.IO.Path]::GetDirectoryName($lnkPath)
        if ($dir -and -not [System.IO.Directory]::Exists($dir)) {
            [void][System.IO.Directory]::CreateDirectory($dir)
        }

        # 已存在则先删除，保证重新生成时属性是最新的
        if ([System.IO.File]::Exists($lnkPath)) {
            [System.IO.File]::Delete($lnkPath)
        }

        $sc = $shell.CreateShortcut($lnkPath)
        $sc.TargetPath = $target
        $sc.WorkingDirectory = [System.IO.Path]::GetDirectoryName($target)
        $sc.Save()
        [void][System.Runtime.Interopservices.Marshal]::ReleaseComObject($sc)

        $done++
        if ($ReportEvery -gt 0 -and ($done % $ReportEvery) -eq 0) {
            Write-Output ("PROGRESS:" + $done)
        }
    }
    catch {
        $fail++
        $msg = $_.Exception.Message -replace "[\r\n]", ' '
        Write-Output ("ERR:" + $p.lnk + " :: " + $msg)
    }
}

[void][System.Runtime.Interopservices.Marshal]::ReleaseComObject($shell)

Write-Output ("RESULT:{""done"":$done,""fail"":$fail}")
