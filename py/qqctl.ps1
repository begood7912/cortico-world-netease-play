# -*- coding: utf-8 -*-
<#
QQ 音乐客户端的状态与音量（0.2.79）。

和酷狗那份（kugouctl.ps1）的分工一样：
  · 读状态走 Windows SMTC（WinRT，只能在 PowerShell 5.1 里调）；
  · 音量/静音走 Core Audio 的按进程音量（QQ 客户端不上报音量）；
  · **控制不在这里做** —— QQ 音乐有命令行（/playcontrol、/seekto、/playbysongid），
    比 SMTC 全，而且实测不抢焦点，控制统一由 src/qqclient.js 发。

实测（2026-12-01，QQMusic 2282.10.44.10）：
  · SMTC 会话 AUMID = Tencent.QQMusic，能读 标题/歌手/专辑/播放状态；
  · 播放中时间线可用（pos 在走、end=269.7），暂停时给了 pos=1 也保留；
  · IsPlaybackPositionEnabled 一直是 False，所以「能不能拖」别问 SMTC，问命令行；
  · 混音器里会话名就是 QQMusic，按进程名匹配即可。

用法：
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File py\qqctl.ps1 -Action state
  …-Action volume -Volume 45 | mute
输出：末行一个 JSON（proc.js 的 last 约定）。
#>
param(
  [string]$Action = 'state',
  [int]$Volume = -1,
  [int]$SeekSec = -1,
  [string]$ProcessName = 'QQMusic',
  [string]$AumidMatch = 'QQMusic'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }

function Out-Json($obj) { $obj | ConvertTo-Json -Compress -Depth 6 }

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$script:asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await($winRtTask, $resultType, [int]$WaitMs = 4000) {
  if ($null -eq $winRtTask) { return $null }
  try {
    $asTask = $script:asTaskGeneric.MakeGenericMethod($resultType)
    $netTask = $asTask.Invoke($null, @($winRtTask))
    if (-not $netTask.Wait($WaitMs)) { return $null }
    return $netTask.Result
  } catch { return $null }
}

function Get-SmtcSession {
  try {
    $mgrType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
    $mgr = Await ($mgrType::RequestAsync()) $mgrType 8000
    if (-not $mgr) { return $null }
    $cands = @()
    foreach ($s in $mgr.GetSessions()) {
      $id = [string]$s.SourceAppUserModelId
      if ($id -match $AumidMatch) { $cands += $s }
    }
    if ($cands.Count -eq 0) { return $null }
    # 同一进程可能挂多条会话（旧歌 / 广告），优先要正在放的那条
    foreach ($s in $cands) {
      try { if ([int]$s.GetPlaybackInfo().PlaybackStatus -eq 4) { return $s } } catch { }
    }
    return $cands[0]
  } catch { return $null }
}

# ---------- 混音器 ----------
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
namespace QqMix {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] internal class MMDeviceEnumeratorComObject { }
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, [MarshalAs(UnmanagedType.Interface)] out IMMDevice device);
    int GetDevice(string id, [MarshalAs(UnmanagedType.Interface)] out IMMDevice device);
    int RegisterEndpointNotificationCallback(IntPtr client);
    int UnregisterEndpointNotificationCallback(IntPtr client);
  }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IMMDevice {
    int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    int OpenPropertyStore(int access, out IntPtr props);
    int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    int GetState(out int state);
  }
  [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IAudioSessionManager2 {
    int GetAudioSessionControl(ref Guid guid, int flags, out IntPtr ctl);
    int GetSimpleAudioVolume(ref Guid guid, int flags, out IntPtr vol);
    int GetSessionEnumerator([MarshalAs(UnmanagedType.Interface)] out IAudioSessionEnumerator enumerator);
    int RegisterSessionNotification(IntPtr client);
    int UnregisterSessionNotification(IntPtr client);
    int RegisterDuckNotification(string id, IntPtr client);
    int UnregisterDuckNotification(string id, IntPtr client);
  }
  [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IAudioSessionEnumerator {
    int GetCount(out int count);
    int GetSession(int index, [MarshalAs(UnmanagedType.Interface)] out IAudioSessionControl2 session);
  }
  [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IAudioSessionControl2 {
    int GetState(out int state);
    int GetDisplayName(out IntPtr name);
    int SetDisplayName(IntPtr name, ref Guid ctx);
    int GetIconPath(out IntPtr path);
    int SetIconPath(IntPtr path, ref Guid ctx);
    int GetGroupingParam(out Guid param);
    int SetGroupingParam(ref Guid param, ref Guid ctx);
    int RegisterAudioSessionNotification(IntPtr client);
    int UnregisterAudioSessionNotification(IntPtr client);
    int GetSessionIdentifier(out IntPtr id);
    int GetSessionInstanceIdentifier(out IntPtr id);
    int GetProcessId(out uint pid);
    int IsSystemSoundsSession();
    int SetDuckingPreference(bool enable);
  }
  [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface ISimpleAudioVolume {
    int SetMasterVolume(float level, ref Guid ctx);
    int GetMasterVolume(out float level);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);
    int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
  }
  public class Session {
    public string Process; public uint Pid; public int State; public float Volume; public bool Mute;
    internal ISimpleAudioVolume Vol;
    public bool SetVolume(float v) { if (v < 0) v = 0; if (v > 1) v = 1; Guid g = Guid.Empty; return Vol.SetMasterVolume(v, ref g) == 0; }
    public bool SetMute(bool m) { Guid g = Guid.Empty; return Vol.SetMute(m, ref g) == 0; }
  }
  public static class Mixer {
    public static Session[] List() {
      var list = new System.Collections.Generic.List<Session>();
      var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
      IMMDevice device;
      if (enumerator.GetDefaultAudioEndpoint(0, 1, out device) != 0) throw new Exception("no device");
      Guid iidMgr = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");
      object o; device.Activate(ref iidMgr, 23, IntPtr.Zero, out o);
      var mgr = (IAudioSessionManager2)o;
      IAudioSessionEnumerator en; mgr.GetSessionEnumerator(out en);
      int count; en.GetCount(out count);
      for (int i = 0; i < count; i++) {
        IAudioSessionControl2 ctl; if (en.GetSession(i, out ctl) != 0) continue;
        uint pid = 0; ctl.GetProcessId(out pid);
        int state = 0; ctl.GetState(out state);
        var sv = (ISimpleAudioVolume)ctl;
        float v = -1; sv.GetMasterVolume(out v);
        bool m = false; sv.GetMute(out m);
        string name; try { name = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch { name = "pid" + pid; }
        list.Add(new Session { Process = name, Pid = pid, State = state, Volume = v, Mute = m, Vol = sv });
      }
      return list.ToArray();
    }
  }
}
"@ -ErrorAction SilentlyContinue

function Get-QqSessions {
  try { return @([QqMix.Mixer]::List() | Where-Object { $_.Process -and $_.Process -match $ProcessName }) } catch { return @() }
}

$result = [ordered]@{
  ok = $true; action = $Action; process = $ProcessName; at = (Get-Date).ToString('s')
  running = $false; smtc = $false
  playing = $false; title = ''; artist = ''; album = ''; status = -1
  pos = -1; dur = -1
  volume = -1; muted = $false; volumeSet = $false
  error = ''
}

try { $result.running = (@(Get-Process $ProcessName -ErrorAction SilentlyContinue).Count -gt 0) } catch { }

try {
  $s = Get-SmtcSession
  if ($s) {
    $result.smtc = $true
    $propsType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
    $info = Await ($s.TryGetMediaPropertiesAsync()) $propsType
    if ($info) {
      $result.title = [string]$info.Title
      $result.artist = [string]$info.Artist
      $result.album = [string]$info.AlbumTitle
    }
    $pb = $s.GetPlaybackInfo()
    if ($pb) { $result.status = [int]$pb.PlaybackStatus }
    $result.playing = ($result.status -eq 4)
    try {
      $tl = $s.GetTimelineProperties()
      if ($tl) {
        $result.pos = [double]$tl.Position.TotalSeconds
        $result.dur = [double]([TimeSpan]($tl.EndTime - $tl.StartTime)).TotalSeconds
      }
    } catch { }
  }
} catch {
  $result.ok = $false
  $result.error = "SMTC: $($_.Exception.Message)"
}

# 4.0.30：SMTC 控制（汽水这类没有命令行的客户端走这里；QQ 仍用 /playcontrol 更稳）。
# 实测汽水：play / pause / next / prev / seek 全返回 True，位置与歌名也确实跟着动。
if ($Action -in @('play', 'pause', 'next', 'prev', 'seek')) {
  try {
    $s2 = Get-SmtcSession
    if (-not $s2) {
      $result.ok = $false
      $result.error = 'SMTC 里没有这个播放器（要先放一首才有）'
    } else {
      switch ($Action) {
        'play' { $result.ok = [bool](Await ($s2.TryPlayAsync()) ([bool]) 5000) }
        'pause' { $result.ok = [bool](Await ($s2.TryPauseAsync()) ([bool]) 5000) }
        'next' { $result.ok = [bool](Await ($s2.TrySkipNextAsync()) ([bool]) 5000) }
        'prev' { $result.ok = [bool](Await ($s2.TrySkipPreviousAsync()) ([bool]) 5000) }
        'seek' {
          if ($SeekSec -lt 0) { $result.ok = $false; $result.error = '没给秒数' }
          else { $result.ok = [bool](Await ($s2.TryChangePlaybackPositionAsync([int64]($SeekSec * 10000000)) ) ([bool]) 5000) }
        }
      }
      $result.control = $Action
      if (-not $result.ok -and -not $result.error) { $result.error = '客户端没接这个动作' }
      # 客户端的状态回报有一小段延迟，等一下再读，免得把「刚按下的那一刻」当结果
      Start-Sleep -Milliseconds 500
      # 动作之后顺手再读一遍，调用方不用多跑一次
      $pb2 = $s2.GetPlaybackInfo()
      if ($pb2) { $result.status = [int]$pb2.PlaybackStatus; $result.playing = ($result.status -eq 4) }
      try {
        $tl2 = $s2.GetTimelineProperties()
        if ($tl2) {
          $result.pos = [double]$tl2.Position.TotalSeconds
          $result.dur = [double]([TimeSpan]($tl2.EndTime - $tl2.StartTime)).TotalSeconds
        }
      } catch { }
    }
  } catch {
    $result.ok = $false
    $result.error = "SMTC 控制: $($_.Exception.Message)"
  }
}

$sessions = Get-QqSessions
if ($sessions.Count -gt 0) {
  $first = $sessions[0]
  $result.volume = [int][Math]::Round($first.Volume * 100)
  $result.muted = [bool]$first.Mute
  try {
    if ($Action -eq 'volume' -and $Volume -ge 0 -and $Volume -le 100) {
      $lvl = [float]($Volume / 100.0)
      foreach ($x in $sessions) { [void]$x.SetVolume($lvl) }
      Start-Sleep -Milliseconds 120
      $after = Get-QqSessions
      if ($after.Count -gt 0) { $result.volume = [int][Math]::Round($after[0].Volume * 100) }
      $result.volumeSet = $true
    }
    elseif ($Action -eq 'mute') {
      $target = -not [bool]$first.Mute
      foreach ($x in $sessions) { [void]$x.SetMute($target) }
      Start-Sleep -Milliseconds 120
      $after = Get-QqSessions
      if ($after.Count -gt 0) { $result.muted = [bool]$after[0].Mute }
      $result.volumeSet = $true
    }
  } catch {
    $result.ok = $false
    $result.error = "mixer: $($_.Exception.Message)"
  }
}
elseif ($Action -in @('volume', 'mute')) {
  $result.ok = $false
  $result.error = '混音器里没有 QQ 音乐的会话（要先放一首才有）'
}

Out-Json $result
exit 0
