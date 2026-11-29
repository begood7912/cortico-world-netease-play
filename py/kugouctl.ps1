# -*- coding: utf-8 -*-
<#
酷狗客户端的控制通道（0.1.37）。

为什么用 PowerShell 5.1 而不是 Node：
  · 播放/暂停/上下首走 Windows 的 SMTC（GlobalSystemMediaTransportControlsSession），
    这是 WinRT 接口，只能在 Windows PowerShell 5.1 里调；
  · 音量走 Core Audio 的按进程音量（IMMDeviceEnumerator → IAudioSessionManager2 → ISimpleAudioVolume），
    因为酷狗不上报音量、SMTC 也没音量接口。

实测结论（2026-11-25，见《酷狗控制协议备忘》第二十五节）：
  · SMTC 能控：TryPlayAsync / TryPauseAsync / TryTogglePlayPauseAsync / TrySkipNextAsync / TrySkipPreviousAsync 全回 True，状态真变；
  · 进度拿不到：GetTimelineProperties 全 0，IsPlaybackPositionEnabled=False；
  · 音量能控，但**会话会重建** —— 歌没起播时写的音量，起播后可能回到 100%，
    所以面板要在起播后再写一次、1~2 秒回读。

用法：
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File py\kugouctl.ps1 -Action state
  …-Action toggle | play | pause | next | prev | volume -Volume 45 | mute
输出：末行一个 JSON（proc.js 的 last 约定）。
#>
param(
  [string]$Action = 'state',
  [int]$Volume = -1,
  [string]$ProcessName = 'kugou'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# 管道另一头是 Node，按 UTF-8 读。不设这个，中文歌名会变成问号（nowplaying.ps1 同样这么干）。
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }

function Out-Json($obj) {
  $obj | ConvertTo-Json -Compress -Depth 6
}

# ---------- SMTC：拿酷狗那条会话 ----------
# 为什么写成反射而不是 `$op.Status`：PowerShell 5.1 里 WinRT 的 IAsyncOperation 只是个
# __ComObject，GetResults() 直接调会「找不到方法」。已验证能用的招式（见 smtc_watch.ps1）：
# 找 IAsyncOperation`1 那个 AsTask 泛型重载，按结果类型 MakeGenericMethod 之后 Wait。
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$script:asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await($winRtTask, $resultType) {
  if ($null -eq $winRtTask) { return $null }
  try {
    $asTask = $script:asTaskGeneric.MakeGenericMethod($resultType)
    $netTask = $asTask.Invoke($null, @($winRtTask))
    if (-not $netTask.Wait(4000)) { return $null }
    return $netTask.Result
  } catch { return $null }
}

function Get-SmtcSession {
  try {
    $mgrType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
    $mgr = Await ($mgrType::RequestAsync()) $mgrType
    if (-not $mgr) { return $null }
    $sessions = $mgr.GetSessions()
    # 0.1.39：酷狗会同时挂多条会话（旧歌/广告/真正的播放）——
    # 以前取第一条匹配的，可能拿到已暂停的幽灵会话，于是歌名对、playing=false。
    # 先找 PlaybackStatus=4（Playing）的那条；都没有再退回第一条。
    $cands = @()
    foreach ($s in $sessions) {
      $id = [string]$s.SourceAppUserModelId
      if ($id -match $ProcessName) { $cands += $s }
    }
    if ($cands.Count -eq 0) { return $null }
    foreach ($s in $cands) {
      try {
        $pb = $s.GetPlaybackInfo()
        if ($pb -and [int]$pb.PlaybackStatus -eq 4) { return $s }
      } catch { }
    }
    return $cands[0]
  } catch { return $null }
}

function Get-MediaProps($s) {
  try {
    $propsType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
    return Await ($s.TryGetMediaPropertiesAsync()) $propsType
  } catch { return $null }
}

# ---------- 混音器：按进程音量 ----------
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
namespace AudMix {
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
    int UnregisterDuckNotification(IntPtr client);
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

function Get-KugouSessions {
  try {
    return @([AudMix.Mixer]::List() | Where-Object { $_.Process -and $_.Process -match $ProcessName })
  } catch { return @() }
}

# ---------- 动手 ----------
$result = [ordered]@{
  ok = $true; action = $Action; process = $ProcessName; at = (Get-Date).ToString('s')
  playing = $false; title = ''; artist = ''; status = -1
  smtc = $false; volume = -1; muted = $false; volumeSet = $false
  pos = -1; dur = -1
  error = ''
}

try {
  $s = Get-SmtcSession
  if ($s) {
    $result.smtc = $true
    $info = Get-MediaProps $s
    if ($info) {
      $result.title = [string]$info.Title
      $result.artist = [string]$info.Artist
    }
    $pb = $s.GetPlaybackInfo()
    if ($pb) { $result.status = [int]$pb.PlaybackStatus }
    $result.playing = ($result.status -eq 4)   # 4 = Playing
    # 0.1.39（测试1）：报个进度，Node 侧用「进度有没有往前走」兜底判断
    # 酷狗 SMTC 偶尔歌在响、PlaybackStatus 仍是 Paused 的情况。
    try {
      $tl = $s.GetTimelineProperties()
      if ($tl) {
        $result.pos = [double]$tl.Position.TotalSeconds
        $result.dur = [double]([TimeSpan]($tl.EndTime - $tl.StartTime)).TotalSeconds
      }
    } catch { }

    switch ($Action) {
      'toggle' { [void]$s.TryTogglePlayPauseAsync().GetResults() }
      'play'   { if ($result.status -ne 4) { [void]$s.TryPlayAsync().GetResults() } }
      'pause'  { if ($result.status -eq 4) { [void]$s.TryPauseAsync().GetResults() } }
      'next'   { [void]$s.TrySkipNextAsync().GetResults() }
      'prev'   { [void]$s.TrySkipPreviousAsync().GetResults() }
      default  { }
    }
  }
  elseif ($Action -in @('toggle', 'play', 'pause', 'next', 'prev')) {
    $result.ok = $false
    $result.error = '没找到酷狗的播放会话（客户端没开、或者还没放过歌）'
  }
} catch {
  $result.ok = $false
  $result.error = "SMTC: $($_.Exception.Message)"
}

# 音量：客户端音量走混音器
$sessions = Get-KugouSessions
if ($sessions.Count -gt 0) {
  $first = $sessions[0]
  $result.volume = [int][Math]::Round($first.Volume * 100)
  $result.muted = [bool]$first.Mute
  try {
    if ($Action -eq 'volume' -and $Volume -ge 0 -and $Volume -le 100) {
      $lvl = [float]($Volume / 100.0)
      foreach ($x in $sessions) { [void]$x.SetVolume($lvl) }
      Start-Sleep -Milliseconds 120
      $after = Get-KugouSessions
      if ($after.Count -gt 0) { $result.volume = [int][Math]::Round($after[0].Volume * 100) }
      $result.volumeSet = $true
    }
    elseif ($Action -eq 'mute') {
      $target = -not [bool]$first.Mute
      foreach ($x in $sessions) { [void]$x.SetMute($target) }
      Start-Sleep -Milliseconds 120
      $after = Get-KugouSessions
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
  $result.error = '混音器里没有酷狗的会话（要先放一首才有）'
}

# 动完再读一次状态（切歌/播放会立刻变）
if ($Action -in @('toggle', 'play', 'pause', 'next', 'prev')) {
  try {
    $s2 = Get-SmtcSession
    if ($s2) {
      $info2 = Get-MediaProps $s2
      if ($info2) { $result.title = [string]$info2.Title; $result.artist = [string]$info2.Artist }
      $pb2 = $s2.GetPlaybackInfo()
      if ($pb2) { $result.status = [int]$pb2.PlaybackStatus }
      $result.playing = ($result.status -eq 4)
    }
  } catch { }
}

Out-Json $result
exit 0
