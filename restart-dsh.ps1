# 重启 DSH，让新插件生效（宿主侧 bundle 只在启动时装配，刷新页面不够）
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File restart-dsh.ps1 [-Exe "<DeepSeek.exe>"]
#
# 会强杀所有 DeepSeek 进程再拉起；两个窗口里的会话都靠 jsonl 落盘恢复，
# 但正在跑的智能体任务会被打断 —— 确认没有任务在跑再执行。
#
# 可执行文件位置按顺序找：-Exe 参数 → 正在跑的 DeepSeek 进程 → %LOCALAPPDATA% → %ProgramFiles%，
# 也可用环境变量 DSH_EXE 覆盖。

param([string]$Exe)

function Find-DeepSeekExe {
  $candidates = @(
    $env:DSH_EXE,
    (Get-Process -Name 'DeepSeek' -ErrorAction SilentlyContinue |
      Select-Object -First 1 -ExpandProperty Path -ErrorAction SilentlyContinue),
    (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek\DeepSeek.exe'),
    (Join-Path $env:ProgramFiles 'DeepSeek\DeepSeek.exe')
  )
  foreach ($c in $candidates) {
    if ($c -and (Test-Path $c)) { return $c }
  }
  return ''
}

$target = if ($Exe) { $Exe } else { Find-DeepSeekExe }
if (-not $target -or -not (Test-Path $target)) {
  throw '找不到 DeepSeek.exe：用 -Exe 指定，或设环境变量 DSH_EXE'
}

Get-Process -Name 'DeepSeek' -ErrorAction SilentlyContinue |
  ForEach-Object { Write-Host ("停掉 pid " + $_.Id) ; Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }

Start-Sleep -Seconds 3
Start-Process -FilePath $target
Write-Host '已重新拉起 DSH；打开 设置（Ctrl+,）应能看到「豆包网关」。'
