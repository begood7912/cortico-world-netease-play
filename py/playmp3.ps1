param([Parameter(Mandatory = $true)][string]$Path)
$ErrorActionPreference = 'Stop'
# 0.1.09：播 mp3（微软在线语音只能出 mp3，本机没 ffmpeg 就不转 wav）。
# WPF MediaPlayer 自带解码，不依赖任何外部工具；不播完就退出 ——
# 主程序那边会 kill 这个进程来「打断」，所以这里只管开播、守着时长。
Add-Type -AssemblyName PresentationCore
$m = New-Object System.Windows.Media.MediaPlayer
# 4.0.29：显式把音量推到 100 —— MediaPlayer 默认不是满音量，
# 少数机器上默认音量被记成 0，脚本照旧「放完退出」，人却一点声都听不到。
$m.Volume = 1.0
$m.Open([Uri]$Path)
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 100
  if ($m.NaturalDuration.HasTimeSpan) { break }
}
if (-not $m.NaturalDuration.HasTimeSpan) { throw "解不开口令：$Path" }
$ms = [int]$m.NaturalDuration.TimeSpan.TotalMilliseconds
$m.Play()
# 起播核对：1 秒后进度还在 0 就是没真放（设备没醒 / 句柄失效），重开一次
Start-Sleep -Milliseconds 1000
if ($m.Position.TotalMilliseconds -lt 50) {
  $m.Stop(); $m.Close()
  $m = New-Object System.Windows.Media.MediaPlayer
  $m.Volume = 1.0
  $m.Open([Uri]$Path)
  for ($i = 0; $i -lt 30; $i++) { Start-Sleep -Milliseconds 100; if ($m.NaturalDuration.HasTimeSpan) { break } }
  $m.Play()
  Start-Sleep -Milliseconds 1000
}
Start-Sleep -Milliseconds ([Math]::Max(0, $ms - [int]$m.Position.TotalMilliseconds + 120))
$m.Stop()
$m.Close()
