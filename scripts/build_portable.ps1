<#
.SYNOPSIS
    Build a self-contained Windows portable package for QArchive (zero Python/Node required on target PC).
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\build_portable.ps1
#>
param(
    [switch]$SkipWebBuild,
    [switch]$SkipZip
)

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$VenvPy = Join-Path $Root ".venv\Scripts\python.exe"
$WebDir = Join-Path $Root "web"
$DistAppDir = Join-Path $Root "dist\QArchive"

if (-not (Test-Path $VenvPy)) {
    throw "Python virtualenv not found at $VenvPy. Create .venv first."
}

$Version = & $VenvPy -c "import qarchive; print(qarchive.__version__)"
$Version = $Version.Trim()
Write-Host "=== Building QArchive v$Version Portable (Windows x64) ===" -ForegroundColor Cyan

# 1. Build production frontend
if (-not $SkipWebBuild) {
    Write-Host "[1/4] Building web frontend (web/dist)..." -ForegroundColor Yellow
    Push-Location $WebDir
    try {
        npm run build
        if ($LASTEXITCODE -ne 0) { throw "Frontend build failed" }
    } finally {
        Pop-Location
    }
}

if (-not (Test-Path (Join-Path $WebDir "dist\index.html"))) {
    throw "web/dist/index.html not found. Run npm run build in web/ first."
}

# 2. Ensure PyInstaller is available
Write-Host "[2/4] Checking PyInstaller..." -ForegroundColor Yellow
& $VenvPy -m PyInstaller --version | Out-Null
if ($LASTEXITCODE -ne 0) {
    Write-Host "Installing PyInstaller into .venv..."
    & $VenvPy -m pip install --quiet pyinstaller
}

# 3. Package frozen onedir executable
Write-Host "[3/4] Running PyInstaller (QArchive.spec)..." -ForegroundColor Yellow
Push-Location $Root
try {
    & $VenvPy -m PyInstaller --clean --noconfirm QArchive.spec
    if ($LASTEXITCODE -ne 0) { throw "PyInstaller build failed" }
} finally {
    Pop-Location
}

# 4. Drop demo launcher & quick guide into dist/QArchive (single main entry: QArchive.exe)
Write-Host "[4/4] Adding demo launcher & README..." -ForegroundColor Yellow

$DemoBat = @"
@echo off
chcp 65001 >nul
cd /d "%~dp0"
QArchive.exe --demo
"@
[System.IO.File]::WriteAllText((Join-Path $DistAppDir "体验演示模式.bat"), $DemoBat, (New-Object System.Text.UTF8Encoding $false))

$QuickGuideLines = @(
    "QArchive v$Version · QQ 群聊记忆档案馆（Windows 便携版）"
    "作者：地橘子不爱吃橘子（QQ：318578587）"
    "开源协议：MIT License"
    ""
    "【快速开始】"
    "1. 直接双击「QArchive.exe」即可启动，浏览器会自动打开本地页面。"
    "2. 首次想先体验界面？双击「体验演示模式.bat」，会自动生成一个虚构的演示群聊。"
    "3. 所有导入的聊天归档、图片视频、头像与导出包都保存在本文件夹的 data\ 目录中；"
    "   整个文件夹可直接拷贝到 U 盘或其他 Windows 电脑继续使用，无需安装 Python 或 Node.js。"
    ""
    "【从电脑 QQ 导入群聊】"
    "- 先在电脑上登录并保持 PC 版 QQ 打开。"
    "  （如果记录在手机上，或群已被停用/封禁，可先在电脑 QQ「设置 -> 通用 -> 聊天记录管理 -> 导入手机QQ聊天记录」把该群导入电脑。）"
    "- 在网页左侧点击「导入与导出 -> 从本机 QQ 导入」，按提示 4 步即可完成归档。"
    "- 程序全程只读，绝不修改原 QQ 聊天文件，且仅监听本机 127.0.0.1，数据绝不上传云端。"
    ""
    "【与朋友互传归档 / 换电脑迁移】"
    "- 在「导入与导出 -> 导出分享归档包」中将任意群聊打包为单个 .qarchive.zip 文件发给朋友。"
    "- 朋友在「导入他人归档包」中选中该文件即可直接查看，或与本地已有记录智能去重合并。"
    ""
    "【退出程序】"
    "- 直接关闭弹出的黑色控制台窗口，或在窗口内按 Ctrl+C 即可安全退出。"
)
$QuickGuide = $QuickGuideLines -join "`r`n"
[System.IO.File]::WriteAllText((Join-Path $DistAppDir "使用说明.txt"), $QuickGuide, (New-Object System.Text.UTF8Encoding $true))

# Copy LICENSE into portable bundle
Copy-Item (Join-Path $Root "LICENSE") (Join-Path $DistAppDir "LICENSE.txt") -Force

if (-not $SkipZip) {
    $ZipPath = Join-Path $Root "dist\QArchive-v$Version-win64-portable.zip"
    if (Test-Path $ZipPath) { Remove-Item $ZipPath -Force }
    Write-Host "Creating portable ZIP archive: $ZipPath" -ForegroundColor Yellow
    Compress-Archive -Path $DistAppDir -DestinationPath $ZipPath -CompressionLevel Optimal
    $ZipMB = [math]::Round((Get-Item $ZipPath).Length / 1MB, 1)
    Write-Host "=== Done! Portable ZIP ready: $ZipPath ($ZipMB MB) ===" -ForegroundColor Green
} else {
    Write-Host "=== Done! Portable folder ready: $DistAppDir ===" -ForegroundColor Green
}
