param(
  [string]$TextFile,
  [string]$ConfigFile
)

$ErrorActionPreference = 'Stop'

$here = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$pkg = Split-Path -Parent $here
if (-not $TextFile) { $TextFile = Join-Path $pkg 'data\lyric-line.txt' }
if (-not $ConfigFile) { $ConfigFile = Join-Path $pkg 'data\lyricwin.json' }
$logPath = Join-Path $pkg 'data\lyricwin.log'
$geomPath = Join-Path $pkg 'data\lyricwin.geom.json'
$cmdPath = Join-Path $pkg 'data\lyricwin.cmd'

function Write-Log([string]$m) {
  try {
    $line = (Get-Date).ToString('HH:mm:ss.fff') + '  ' + $m
    Add-Content -LiteralPath $logPath -Value $line -Encoding utf8
  } catch { }
}

function Read-Json([string]$p) {
  try {
    if (-not (Test-Path -LiteralPath $p)) { return $null }
    $raw = [System.IO.File]::ReadAllText($p, [System.Text.Encoding]::UTF8)
    if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
    return ($raw | ConvertFrom-Json)
  } catch { return $null }
}

function New-Defaults {
  $d = [ordered]@{
    on           = $true
    layout       = 'bar'      # bar 横条 | column 竖排
    source       = 'netease'  # netease | kugou | qq
    zorder       = 'top'      # top | normal | bottom
    clickThrough = $true
    centerH      = $true      # 水平居中屏幕：上下不管，纵坐标按拖动位置，中心点始终在屏幕中间
    x            = $null
    y            = $null
    width        = 0
    height       = 0
    background   = '#99000000'
    radius       = 16
    padding      = 20
    shadowBlur   = 12
    showSpeak    = $true
    lyricRows    = 'double'
    scrollAni    = $false     # 换句上滑动画：false 原地换字
    showAi       = $true
    showLyric    = $true
    showBg       = $true
    showBar      = $true
    textBg       = $false     # 不显示整体背景时，给每行文字垫一小块半透明深色底
    textOpacity  = 100        # 歌词浓淡：0 完全看不见，100 满色
    aiOpacity    = 100        # AI 那一行的浓淡，和歌词分开
    themeFollow  = $false     # 跟随宿主主题（取客户端 theme.json 的当前配色）
    themeMap     = [ordered]@{ outline = 'ink'; bg = 'sheet'; lyric = 'accent'; speak = 'chart-2'; ai = 'accent-2' }
    label        = '陪听'
    opacity      = 1.0
    # 全局唯一一套样式（不跟随主题时才用这些颜色）
    lyricSize    = 44
    lyricColor   = '#7FE7FF'
    speakSize    = 22
    speakColor   = '#B9F6CA'
    aiSize       = 20
    aiColor      = '#FFE9A8'
  }
  return $d
}

function Get-Style($conf) {
  # 只有一套样式：三行共用同一批值（不再按音源分）
  return [pscustomobject]@{
    lyricSize  = [double]$conf.lyricSize
    lyricColor = [string]$conf.lyricColor
    speakSize  = [double]$conf.speakSize
    speakColor = [string]$conf.speakColor
    aiSize     = [double]$conf.aiSize
    aiColor    = [string]$conf.aiColor
  }
}

function Get-Conf {
  $d = New-Defaults
  $p = Read-Json $ConfigFile
  if ($p) {
    foreach ($prop in $p.PSObject.Properties) {
      $name = $prop.Name
      if ($name -eq 'sources') {
        # 旧配置的按音源三套：并成平铺那一套（当前音源优先），平铺键写了就不覆盖
        if ($prop.Value) {
          $legacy = $null
          foreach ($s in $prop.Value.PSObject.Properties) {
            if ([string]$s.Name -eq [string]$d.source) { $legacy = $s.Value }
          }
          if (-not $legacy) { $legacy = $prop.Value.netease }
          if ($legacy) {
            foreach ($k in @('lyricSize', 'lyricColor', 'speakSize', 'speakColor', 'aiSize', 'aiColor')) {
              if ($null -ne $legacy.$k -and -not $p.PSObject.Properties[$k]) { $d[$k] = $legacy.$k }
            }
          }
        }
      } elseif ($name -eq 'themeMap') {
        if ($prop.Value -and $d.themeMap) {
          foreach ($q in $prop.Value.PSObject.Properties) {
            if ($d.themeMap.Contains($q.Name) -and -not [string]::IsNullOrWhiteSpace([string]$q.Value)) { $d.themeMap[$q.Name] = [string]$q.Value }
          }
        }
      } elseif ($d.Contains($name)) { $d[$name] = $prop.Value }
    }
  }
  return $d
}

function Has-Key($o, $k) {
  if (-not $o) { return $false }
  return ([bool]($o.PSObject.Properties.Name -contains $k))
}

# 配置里的 themeMap 可能是 JSON 反序列化出的 PSCustomObject，也可能被 Get-Conf 换成有序字典；
# 两种都要能逐条取出。以前只按 PSCustomObject 枚举，读字典时一条都读不到，导致改了映射也不生效。
function Get-MapPairs($m) {
  $out = @()
  if ($null -eq $m) { return $out }
  if ($m -is [System.Collections.IDictionary]) {
    foreach ($k in @($m.Keys)) { $out += ,@([string]$k, [string]$m[$k]) }
  } else {
    foreach ($q in @($m.PSObject.Properties)) { $out += ,@([string]$q.Name, [string]$q.Value) }
  }
  return $out
}

function Read-GeomOf($layout) {
  $all = Read-Json $geomPath
  if (-not $all) { return $null }
  if (Has-Key $all ([string]$layout)) { return $all.([string]$layout) }
  # 旧格式（顶层 x/y/w/h）只当 bar 用，column 不继承，避免两套互相污染
  if ([string]$layout -eq 'bar' -and (Has-Key $all 'x')) { return $all }
  return $null
}

# 横条与竖排各存一套位置和尺寸：切过来照旧位置，切回去还是原来那套
function Get-BgColor([string]$bg, [bool]$on) {
  # 实际背景色：总开关关着 → 没有背景；
  # 开着但颜色写成 transparent/空 → 回落到默认深色，否则「显示背景」永远看不出效果
  if (-not $on) { return $null }
  $t = [string]$bg
  if ([string]::IsNullOrWhiteSpace($t) -or $t.Trim().ToLower() -eq 'transparent') { return '#99000000' }
  return $t
}
function Save-Geom($layout, $x, $y, $w, $h) {
  try {
    if ([string]::IsNullOrWhiteSpace([string]$layout)) { return }
    if ([double]$w -lt 96 -or [double]$h -lt 60) { return }
    Write-Log ('geom save [' + [string]$layout + '] ' + [int]$w + 'x' + [int]$h + ' at ' + [int]$x + ',' + [int]$y)
    $old = Read-Json $geomPath
    $o = [ordered]@{}
    foreach ($k in @('bar', 'column')) {
      if ($k -eq [string]$layout) {
        $o[$k] = [ordered]@{ x = [int]$x; y = [int]$y; w = [int]$w; h = [int]$h }
      } elseif (Has-Key $old $k) {
        $v = $old.$k
        $o[$k] = [ordered]@{ x = [int]$v.x; y = [int]$v.y; w = [int]$v.w; h = [int]$v.h }
      }
    }
    if (-not $o.Contains('bar') -and (Has-Key $old 'x')) {
      $o['bar'] = [ordered]@{ x = [int]$old.x; y = [int]$old.y; w = [int]$old.w; h = [int]$old.h }
    }
    ($o | ConvertTo-Json -Compress -Depth 4) | Set-Content -LiteralPath $geomPath -Encoding utf8
  } catch { Write-Log ('geom save error: ' + $_.Exception.Message) }
}
# 尺寸/位置兜底：小了撑到能看，跑到屏幕外拉回来
function Fit-Geom($x, $y, $w, $h, $bar) {
  if (-not $bar) { $w = [Math]::Max(96, $w); $h = [Math]::Max(320, $h) }
  else { $w = [Math]::Max(320, $w); $h = [Math]::Max(76, $h) }
  $maxW = [double]$script:work.Width - 20
  $maxH = [double]$script:work.Height - 20
  if ($w -gt $maxW) { $w = $maxW }
  if ($h -gt $maxH) { $h = $maxH }
  $minX = [double]$script:work.Left - 20
  $maxX = [double]$script:work.Left + [double]$script:work.Width - 60
  $minY = [double]$script:work.Top - 20
  $maxY = [double]$script:work.Top + [double]$script:work.Height - 40
  if ($null -eq $x -or [double]::IsNaN([double]$x)) { $x = [double]$script:work.Left + (([double]$script:work.Width - $w) / 2) }
  if ($null -eq $y -or [double]::IsNaN([double]$y)) { $y = [double]$script:work.Top + [double]$script:work.Height - $h - 150 }
  if ($x -lt $minX) { $x = $minX }
  if ($x -gt $maxX) { $x = $maxX }
  if ($y -lt $minY) { $y = $minY }
  if ($y -gt $maxY) { $y = $maxY }
  return @{ x = [int]$x; y = [int]$y; w = [int]$w; h = [int]$h }
}

try {
  Write-Log '--- start (v4) ---'
  Add-Type -AssemblyName PresentationFramework
  Add-Type -AssemblyName PresentationCore
  Add-Type -AssemblyName WindowsBase

  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public class LyricWin32 {
  const int GWL_EXSTYLE = -20;
  const int WS_EX_TRANSPARENT = 0x00000020;
  const int WS_EX_TOOLWINDOW = 0x00000080;
  const int WS_EX_TOPMOST = 0x00000008;
  const int WS_EX_LAYERED = 0x00080000;
  const int WS_EX_NOACTIVATE = 0x08000000;

  [DllImport("user32.dll", SetLastError = true)]
  public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")]
  public static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint flags);
  [DllImport("user32.dll")]
  public static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO info);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetClassName(IntPtr hWnd, System.Text.StringBuilder sb, int max);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)]
  public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }

  delegate void WinEventDelegate(IntPtr hHook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time);
  static WinEventDelegate gHookDel = null;
  static IntPtr gHook = IntPtr.Zero;
  static IntPtr gSelf = IntPtr.Zero;
  static int gMode = 0; // 0 沉底，1 普通，2 置顶

  [DllImport("user32.dll")]
  static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr hmod, WinEventDelegate proc, uint pid, uint tid, uint flags);
  [DllImport("user32.dll")]
  static extern bool UnhookWinEvent(IntPtr hHook);

  /* 层级用固定值定死，不做轮询、不判断全屏：
       HWND_TOPMOST = -1  → 进置顶带（在一切非置顶窗口之上），并排在带内最上
       HWND_BOTTOM  =  1  → 沉到所有窗口下面（桌面层）
     普通 = 固定 -1，插进去一次就不再动。
     置顶 = 固定 -1 之外，再挂一个“前台换窗口”的系统事件：事件来了就用同一个 -1 重插一次，
            把窗口重新顶到置顶带最上（压过别的置顶窗口）。事件驱动，空闲时一次都不调用。 */
  public static string ApplyStyle(IntPtr h, bool clickThrough, bool noActivate) {
    int ex = GetWindowLong(h, GWL_EXSTYLE);
    ex |= WS_EX_LAYERED;
    ex |= WS_EX_TOOLWINDOW;
    if (clickThrough) ex |= WS_EX_TRANSPARENT; else ex &= ~WS_EX_TRANSPARENT;
    if (noActivate) ex |= WS_EX_NOACTIVATE; else ex &= ~WS_EX_NOACTIVATE;
    SetWindowLong(h, GWL_EXSTYLE, ex);
    return "0x" + GetWindowLong(h, GWL_EXSTYLE).ToString("X8");
  }

  static void Put(IntPtr h, bool topmost) {
    int ex = GetWindowLong(h, GWL_EXSTYLE);
    if (topmost) ex |= WS_EX_TOPMOST; else ex &= ~WS_EX_TOPMOST;
    SetWindowLong(h, GWL_EXSTYLE, ex);
    SetWindowPos(h, topmost ? (IntPtr)(-1) : (IntPtr)1, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
  }

  public static void ApplyLevel(IntPtr h, string zorder) {
    gSelf = h;
    if (zorder == "bottom") {
      gMode = 0;
      if (gHook != IntPtr.Zero) { UnhookWinEvent(gHook); gHook = IntPtr.Zero; }
      Put(h, false);
      return;
    }
    gMode = (zorder == "top") ? 2 : 1;
    Put(h, true);
    if (gMode == 2) {
      if (gHook == IntPtr.Zero) {
        gHookDel = new WinEventDelegate(OnForegroundChanged);
        gHook = SetWinEventHook(0x0003, 0x0003, IntPtr.Zero, gHookDel, 0, 0, 0x0000);
      }
    } else if (gHook != IntPtr.Zero) { UnhookWinEvent(gHook); gHook = IntPtr.Zero; }
  }

  static void OnForegroundChanged(IntPtr hHook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time) {
    if (ev != 0x0003 || gSelf == IntPtr.Zero || gMode != 2) return;
    try {
      IntPtr self = gSelf;
      SetWindowPos(self, (IntPtr)(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
      // 有些程序（游戏、播放器）在激活后自己再抢一次置顶位，隔 0.3 秒补一次就够了
      System.Threading.ThreadPool.QueueUserWorkItem(delegate(object o) {
        try {
          System.Threading.Thread.Sleep(300);
          if (gMode == 2 && gSelf == self) SetWindowPos(self, (IntPtr)(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
        } catch { }
      });
    } catch { }
  }
}
'@

  $c = Get-Conf
  $srcStyle = Get-Style $c

  $work = [System.Windows.SystemParameters]::WorkArea
  $script:work = $work

  $bar = ([string]$c.layout -ne 'column')
  $script:myLayout = [string]$c.layout
  # 单实例防护：同一版式只允许一个窗口。上层若因竞态起了两次，第二个自己退出，避免重叠两条。
  $pidDir = Split-Path -Parent $ConfigFile
  if (-not $pidDir) { $pidDir = $pkg }
  $script:pidFile = Join-Path $pidDir ('lyricwin.' + $script:myLayout + '.pid')
  if (Test-Path -LiteralPath $script:pidFile) {
    $oldPid = 0
    try { $oldPid = [int](((Get-Content -LiteralPath $script:pidFile -Raw) -replace '\s', '')) } catch { $oldPid = 0 }
    if ($oldPid -gt 0 -and $oldPid -ne $PID) {
      $aliveOld = $false
      try { $null = Get-Process -Id $oldPid -ErrorAction Stop; $aliveOld = $true } catch { $aliveOld = $false }
      if ($aliveOld) {
        Write-Log ('another ' + $script:myLayout + ' window alive pid=' + $oldPid + ', exit')
        exit
      }
    }
  }
  try { Set-Content -LiteralPath $script:pidFile -Value $PID -Encoding Ascii } catch { }
  $g0 = Read-GeomOf $script:myLayout
  if ($bar) { if ($g0 -and (([double]$g0.w -lt 200) -or ([double]$g0.h -lt 60))) { $g0 = $null } }
  else { if ($g0 -and (([double]$g0.w -lt 60) -or ([double]$g0.h -lt 200))) { $g0 = $null } }
  if ($g0) { $gw = [double]$g0.w; $gh = [double]$g0.h; $gx = [double]$g0.x; $gy = [double]$g0.y }
  else {
    $gw = if ($bar) { 666 } else { 120 }
    $gh = if ($bar) { 108 } else { 666 }
    $gx = $null
    $gy = $null
  }
  # 横条尺寸不再由手动拖动决定，只跟字号走：宽度按 666@20号等比，高度按字号与行数算
  if ($bar) {
    $pad0 = [double]$c.padding
    $ns0 = Get-Style $c
    $ls0 = [double]$ns0.lyricSize
    $as0 = [double]$ns0.aiSize; if ($as0 -le 0) { $as0 = [Math]::Max(14, [Math]::Round($ls0 * 0.5)) }
    $rows0 = if (([string]$c.lyricRows -ne 'single') -and [bool]$c.showSpeak) { 2 } else { 1 }
    $h0 = 2 * $pad0 + $rows0 * ($ls0 * 1.30) + 6
    if ([bool]$c.showAi) { $h0 = $h0 + ($as0 * 1.4 + 6) + 6 }
    $oldH0 = $gh
    $gh = $h0
    $gw = 666
    if ($g0 -and $null -ne $gy) { $gy = $gy - ($gh - $oldH0) }
  }

  $fit = Fit-Geom $gx $gy $gw $gh $bar
  $w = [double]$fit.w
  $h = [double]$fit.h

  $win = New-Object System.Windows.Window
  $win.WindowStyle = [System.Windows.WindowStyle]::None
  $win.AllowsTransparency = $true
  $win.Background = [System.Windows.Media.Brushes]::Transparent
  $win.ShowInTaskbar = $false
  # 窗口尺寸只由字号决定，不允许拖边框改大小；拖动只改位置
  $win.ResizeMode = [System.Windows.ResizeMode]::NoResize

  $win.Opacity = [double]$c.opacity
  $win.MinWidth = 60; $win.MinHeight = 60
  $win.Width = $w; $win.Height = $h

  $win.Left = [double]$fit.x
  $win.Top = [double]$fit.y
  # 横版「居中」：上下不管（纵坐标按拖动位置），中心点固定在屏幕中间
  if ($bar -and [bool]$c.centerH) {
    $wa = [System.Windows.SystemParameters]::WorkArea
    $win.Left = [Math]::Round($wa.X + ($wa.Width - $w) / 2)
  }
  $script:anchorCx = [double]$win.Left + [double]$win.Width / 2

  $script:bgc = Get-BgColor $c.background ([bool]$c.showBg)
  $padV = [double]$c.padding
  $pad = New-Object System.Windows.Thickness ($padV), 8, ($padV), 8

  $border = New-Object System.Windows.Controls.Border
  $border.CornerRadius = New-Object System.Windows.CornerRadius ([double]$c.radius)
  $border.Padding = $pad
  $border.ClipToBounds = $true
  if ($script:bgc) { $border.Background = [System.Windows.Media.BrushConverter]::new().ConvertFromString([string]$script:bgc) }
  else { $border.Background = [System.Windows.Media.Brushes]::Transparent }

  $brush = { param([string]$hex) [System.Windows.Media.BrushConverter]::new().ConvertFromString($hex) }

  # ---------- 跟随宿主主题 ----------
  # 宿主把每个配色方案的两套（light / dark）完整色板写在 <客户端 data>\home\companion\theme.json，
  # 当前选哪个看 selectedId；mode=system 时按系统「应用浅色/深色」二选一。
  function Get-HostThemeFile {
    $cands = @()
    try {
      $ex = (Get-Process -Name Coopanion -ErrorAction SilentlyContinue | Select-Object -First 1).Path
      if ($ex) { $cands += (Join-Path (Split-Path $ex) 'data\home\companion\theme.json') }
    } catch { }
    if ($env:COOPANION_DATA) { $cands += (Join-Path $env:COOPANION_DATA 'home\companion\theme.json') }
    $cur = Split-Path -Parent $ConfigFile
    for ($i = 0; $i -lt 6; $i++) {
      $cands += (Join-Path $cur 'home\companion\theme.json')
      $nxt = Split-Path -Parent $cur
      if (-not $nxt -or $nxt -eq $cur) { break }
      $cur = $nxt
    }
    foreach ($f in $cands) { if ($f -and (Test-Path -LiteralPath $f)) { return $f } }
    return $null
  }

  function Read-HostPalette([string]$file) {
    if (-not $file -or -not (Test-Path -LiteralPath $file)) { return $null }
    try {
      $p = Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
      if (-not $p) { return $null }
      # 明暗：mode 明说就用它，system/空 → 查注册表 AppsUseLightTheme
      $mode = [string]$p.mode
      $dark = $false
      if ($mode -eq 'dark') { $dark = $true }
      elseif ($mode -eq 'light') { $dark = $false }
      else {
        $reg = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -ErrorAction SilentlyContinue
        if ($reg -and $null -ne $reg.AppsUseLightTheme) { $dark = ($reg.AppsUseLightTheme -eq 0) }
      }
      $sel = $null
      foreach ($s in @($p.custom)) { if ($s -and [string]$s.id -eq [string]$p.selectedId) { $sel = $s; break } }
      if (-not $sel) { return $null }
      $pal = if ($dark) { $sel.palettes.dark } else { $sel.palettes.light }
      if (-not $pal) { return $null }
      $h = @{}
      foreach ($prop in $pal.PSObject.Properties) { $h[$prop.Name] = ('#' + ([string]$prop.Value).TrimStart('#')) }
      $h['_dark'] = $dark
      $h['_scheme'] = [string]$sel.name
      return $h
    } catch { return $null }
  }

  # 主题 → 各槽位取哪个键（可在 themeMap 里改，默认这五条）
  $script:themeFile = Get-HostThemeFile
  $script:pal = Read-HostPalette $script:themeFile
  # 记下 theme.json 的时间戳：宿主里切主题会改这个文件，tick 里一对比就重取色
  $script:themeStamp = $null
  if ($script:themeFile -and (Test-Path -LiteralPath $script:themeFile)) {
    try { $script:themeStamp = (Get-Item -LiteralPath $script:themeFile).LastWriteTimeUtc } catch { }
  }
  $script:themeOn = $false
  if ($null -ne $c -and $null -ne $c.themeFollow) { $script:themeOn = [bool]$c.themeFollow }
  $script:themeMap = [ordered]@{ outline = 'ink'; bg = 'sheet'; lyric = 'accent'; speak = 'chart-2'; ai = 'accent-2' }
  if ($null -ne $c -and $null -ne $c.themeMap) {
    foreach ($kv in (Get-MapPairs $c.themeMap)) {
      $v = [string]$kv[1]
      if ($script:themeMap.Contains($kv[0]) -and -not [string]::IsNullOrWhiteSpace($v)) { $script:themeMap[$kv[0]] = $v }
    }
  }
  # 槽位取色：跟主题且色板里真有这个键就用，否则回落到原色
  $slot = {
    param([string]$name, [string]$fallback)
    if ($script:themeOn -and $script:pal) {
      $key = [string]$script:themeMap[$name]
      if ($key -and $script:pal.ContainsKey($key)) { return [string]$script:pal[$key] }
    }
    return $fallback
  }
  # 底板色：跟主题时用色板色 + 原来那个 background 的透明度（用户调的浓淡保留）
  $bgSlot = {
    param([string]$fallback)
    # 没开背景（fallback 为空）就保持透明，别拿主题色把底板硬垫出来
    if ([string]::IsNullOrWhiteSpace($fallback)) { return '' }
    if ($script:themeOn -and $script:pal) {
      $key = [string]$script:themeMap['bg']
      if ($key -and $script:pal.ContainsKey($key)) {
        $alpha = '99'
        if ($fallback -match '^(#|0x)([0-9a-fA-F]{2})([0-9a-fA-F]{6})$') { $alpha = $Matches[2] }
        $rgb = ([string]$script:pal[$key]).TrimStart('#')
        return ('#' + $alpha + $rgb)
      }
    }
    return $fallback
  }
  $script:edgeColor = & $slot 'outline' '#FF101010'
  if ($script:themeOn -and $script:bgc) {
    $script:bgc = & $bgSlot ([string]$script:bgc)
    $border.Background = [System.Windows.Media.BrushConverter]::new().ConvertFromString([string]$script:bgc)
  }

  # 描边：始终开着，不暴露开关
  $script:outlineOn = $true
  # 贴字底开关：不显示整体背景时，给每行文字垫一小块半透明深色底
  $script:textBgOn = $false
  if ($null -ne $c -and $null -ne $c.textBg) { $script:textBgOn = [bool]$c.textBg }
  $script:useTextBg = { [bool]($script:textBgOn -and -not $script:bgc) }
  # 浓淡：0 = 完全看不见，100 = 现在的效果（只淡文字，不影响底板）
  $script:textAlpha = 1.0
  if ($null -ne $c -and $null -ne $c.textOpacity) {
    $script:textAlpha = [Math]::Max(0.0, [Math]::Min(1.0, ([double]$c.textOpacity / 100.0)))
  }
  # AI 行单独一档浓淡
  $script:aiAlpha = 1.0
  if ($null -ne $c -and $null -ne $c.aiOpacity) {
    $script:aiAlpha = [Math]::Max(0.0, [Math]::Min(1.0, ([double]$c.aiOpacity / 100.0)))
  }

  $script:outBlocks = @()
  $mkText = {
    param([double]$size, [string]$color)
    # 每行 = 8 个描边层 + 1 个主字，叠在一个 Grid 里：每个字带一圈深色边，不垫底也看得清
    $g = New-Object System.Windows.Controls.Grid
    $g.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
    $g.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    $g.Opacity = [double]$script:textAlpha
    $mkOne = {
      param([double]$sz, $fg)
      $x = New-Object System.Windows.Controls.TextBlock
      $x.Text = ''
      $x.FontFamily = New-Object System.Windows.Media.FontFamily 'Microsoft YaHei UI'
      $x.FontSize = $sz
      $x.FontWeight = [System.Windows.FontWeights]::SemiBold
      $x.Foreground = $fg
      $x.TextAlignment = [System.Windows.TextAlignment]::Center
      $x.TextWrapping = [System.Windows.TextWrapping]::NoWrap
      $x.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Stretch
      $x.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
      $x.Margin = New-Object System.Windows.Thickness 2, 0, 2, 0
      return $x
    }
    $edge = & $brush ([string]$script:edgeColor)
    $edgeVis = if ($script:outlineOn) { 'Visible' } else { 'Collapsed' }
    $withBg = & $script:useTextBg
    if ($withBg) { $g.Background = & $brush '#66000000' }
    foreach ($o in @(@(-1,-1),@(0,-1),@(1,-1),@(-1,0),@(1,0),@(-1,1),@(0,1),@(1,1))) {
      $x = & $mkOne $size $edge
      $x.Visibility = $edgeVis
      if ($withBg) { $x.Padding = New-Object System.Windows.Thickness 5, 1, 5, 1 }
      $x.RenderTransform = New-Object System.Windows.Media.TranslateTransform ([double]$o[0]), ([double]$o[1])
      $g.Children.Add($x) | Out-Null
    }
    $main = & $mkOne $size (& $brush $color)
    if ($withBg) { $main.Padding = New-Object System.Windows.Thickness 5, 1, 5, 1 }
    $g.Children.Add($main) | Out-Null
    $script:outBlocks = $script:outBlocks + @($g)
    return $g
  }

  # 一行文字（它的 9 个层一起改）
  $setRow = {
    param($box, [string]$txt)
    foreach ($x in $box.Children) { $x.Text = $txt }
  }
  $alignRow = {
    param($box, [string]$ta, [string]$ha, [double]$m)
    $box.HorizontalAlignment = [System.Windows.HorizontalAlignment]::$ha
    $box.Margin = New-Object System.Windows.Thickness $m, 0, $m, 0
    foreach ($x in $box.Children) {
      $x.TextAlignment = [System.Windows.TextAlignment]::$ta
      $x.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Stretch
    }
  }

  $mkHost = {
    $hp = New-Object System.Windows.Controls.StackPanel
    $hp.Orientation = [System.Windows.Controls.Orientation]::Horizontal
    $hp.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    $hp.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
    return $hp
  }
  $hostLyric = & $mkHost
  $hostSpeak = & $mkHost
  $hostAi = & $mkHost
  # 竖排的 AI 列沿用单个 TextBlock（竖排这块暂不描边）
  $aiColBlock = New-Object System.Windows.Controls.TextBlock
  $aiColBlock.Text = ''
  $aiColBlock.FontFamily = New-Object System.Windows.Media.FontFamily 'Microsoft YaHei UI'
  $aiColBlock.FontSize = 14
  $aiColBlock.FontWeight = [System.Windows.FontWeights]::SemiBold
  $aiColBlock.Foreground = & $brush '#FFE9A8'
  $aiColBlock.TextWrapping = [System.Windows.TextWrapping]::NoWrap
  $aiColBlock.TextAlignment = [System.Windows.TextAlignment]::Center
  $aiColBlock.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
  $hostAi.Children.Add($aiColBlock) | Out-Null

  # 顶部工具条（照三家的那排，齿轮不画）
  $sendCmd = { param([string]$s) try { Add-Content -LiteralPath $cmdPath -Value $s -Encoding utf8 } catch { } }

  $barPanel = New-Object System.Windows.Controls.StackPanel
  $barPanel.Orientation = [System.Windows.Controls.Orientation]::Horizontal
  $barPanel.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center

  $note = New-Object System.Windows.Controls.TextBlock
  $note.Text = [char]0xE8D6
  $note.FontFamily = New-Object System.Windows.Media.FontFamily 'Segoe MDL2 Assets'
  $note.FontSize = 11
  $note.Foreground = & $brush '#B3FFFFFF'
  $note.Margin = New-Object System.Windows.Thickness 0, 0, 10, 0
  $note.VerticalAlignment = [System.Windows.VerticalAlignment]::Center

  $mkIcon = {
    param([string]$glyph, [scriptblock]$onClick)
    $b = New-Object System.Windows.Controls.TextBlock
    $b.Text = $glyph
    $b.FontFamily = New-Object System.Windows.Media.FontFamily 'Segoe MDL2 Assets'
    $b.FontSize = 11
    $b.Foreground = & $brush '#E6FFFFFF'
    $b.Margin = New-Object System.Windows.Thickness 7, 0, 7, 0
    $b.Cursor = [System.Windows.Input.Cursors]::Hand
    $b.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    $b.Add_MouseEnter({ $this.Opacity = 1.0 })
    $b.Add_MouseLeave({ $this.Opacity = 0.78 })
    $b.Add_MouseLeftButtonUp({ & $onClick })
    $b.Opacity = 0.78
    return $b
  }

  $mkTiny = {
    param([string]$txt, [scriptblock]$onClick)
    $t = New-Object System.Windows.Controls.TextBlock
    $t.Text = $txt
    $t.FontFamily = New-Object System.Windows.Media.FontFamily 'Microsoft YaHei UI'
    $t.FontSize = 11
    $t.Foreground = & $brush '#E6FFFFFF'
    $t.Margin = New-Object System.Windows.Thickness 6, 0, 6, 0
    $t.Cursor = [System.Windows.Input.Cursors]::Hand
    $t.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    $t.Add_MouseEnter({ $this.Opacity = 1.0 })
    $t.Add_MouseLeave({ $this.Opacity = 0.78 })
    $t.Add_MouseLeftButtonUp({ & $onClick })
    $t.Opacity = 0.78
    return $t
  }

  $btnBack = & $mkTiny '-0.5s' { & $sendCmd 'back05' }
  $btnFwd = & $mkTiny '+0.5s' { & $sendCmd 'fwd05' }
  $btnPrev = & $mkIcon ([char]0xE100) { & $sendCmd 'prev' }
  $btnPlay = & $mkIcon ([char]0xE769) { & $sendCmd 'toggle' }
  $btnNext = & $mkIcon ([char]0xE101) { & $sendCmd 'next' }

  $sep = New-Object System.Windows.Controls.Border
  $sep.Width = 1; $sep.Height = 12
  $sep.Background = & $brush '#4DFFFFFF'
  $sep.Margin = New-Object System.Windows.Thickness 6, 0, 6, 0
  $sep.VerticalAlignment = [System.Windows.VerticalAlignment]::Center

  # 锁＝切换鼠标穿透；关＝关窗。这里没有齿轮。
  $btnLock = & $mkIcon ([char]0xE72E) {
    try {
      $raw = [System.IO.File]::ReadAllText($ConfigFile, [System.Text.Encoding]::UTF8)
      $o = $raw | ConvertFrom-Json
      $ct = -not [bool]$o.clickThrough
      if ($o.PSObject.Properties.Name -contains 'clickThrough') { $o.clickThrough = $ct }
      else { $o | Add-Member -NotePropertyName clickThrough -NotePropertyValue $ct }
      ([System.Text.Json.JsonSerializer]::Serialize($o, [System.Text.Json.JsonSerializerOptions]@{ WriteIndented = $true })) | Set-Content -LiteralPath $ConfigFile -Encoding utf8
      Write-Log ('lock -> clickThrough=' + $ct)
    } catch { Write-Log ('lock error: ' + $_.Exception.Message) }
  }
  $btnClose = & $mkIcon ([char]0xE711) { $win.Close() }

  # 控制项都不要了，工具条只留锁和关
  foreach ($el2 in @($btnLock, $btnClose)) {
    $barPanel.Children.Add($el2) | Out-Null
  }

  $labelText = '出品：' + $(if ([string]::IsNullOrWhiteSpace([string]$c.label)) { '陪听' } else { [string]$c.label })

  $lblBar = New-Object System.Windows.Controls.TextBlock
  $lblBar.Text = $labelText
  $lblBar.FontFamily = New-Object System.Windows.Media.FontFamily 'Microsoft YaHei UI'
  $lblBar.FontSize = 11
  $lblBar.Foreground = & $brush '#CCFF9CC2'
  $lblBar.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
  $lblBar.Margin = New-Object System.Windows.Thickness 0, 0, 0, 4

  $lblCol = New-Object System.Windows.Controls.TextBlock
  $lblCol.FontFamily = New-Object System.Windows.Media.FontFamily 'Microsoft YaHei UI'
  $lblCol.FontSize = 11
  $lblCol.Foreground = & $brush '#B3FF9CC2'
  $lblCol.TextWrapping = [System.Windows.TextWrapping]::NoWrap
  $lblCol.TextAlignment = [System.Windows.TextAlignment]::Center
  $lblCol.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
  $lblCol.Margin = New-Object System.Windows.Thickness 0, 0, 12, 0

  # 最上面一行：AI 说的话（三家只有两行，我们三行）
  # 描边做法：Grid 里叠 8 个偏移 1px 的近黑字当轮廓，最后一个是真正的字
  $aiText = New-Object System.Windows.Controls.TextBlock
  $aiText.FontFamily = New-Object System.Windows.Media.FontFamily 'Microsoft YaHei UI'
  $aiText.FontSize = 18
  $aiText.FontWeight = [System.Windows.FontWeights]::Normal
  $aiText.Foreground = & $brush '#FFE9A8'
  $aiText.TextAlignment = [System.Windows.TextAlignment]::Center
  $aiText.TextWrapping = [System.Windows.TextWrapping]::NoWrap
  $aiText.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
  $aiText.Margin = New-Object System.Windows.Thickness 0
  $aiText.Visibility = 'Collapsed'
  $aiGrid = New-Object System.Windows.Controls.Grid
  $script:aish = @()
  foreach ($ax in @(@(-1,-1),@(0,-1),@(1,-1),@(-1,0),@(1,0),@(-1,1),@(0,1),@(1,1))) {
    $sx = New-Object System.Windows.Controls.TextBlock
    $sx.FontFamily = $aiText.FontFamily
    $sx.FontSize = $aiText.FontSize
    $sx.FontWeight = $aiText.FontWeight
    $sx.Foreground = & $brush ([string]$script:edgeColor)
    $sx.TextAlignment = [System.Windows.TextAlignment]::Center
    $sx.TextWrapping = [System.Windows.TextWrapping]::NoWrap
    $sx.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
    $sx.Margin = New-Object System.Windows.Thickness 0
    $sx.Visibility = 'Collapsed'
    $sx.RenderTransform = New-Object System.Windows.Media.TranslateTransform ([double]$ax[0]), ([double]$ax[1])
    $aiGrid.Children.Add($sx) | Out-Null
    $script:aish += $sx
  }
  $aiGrid.Children.Add($aiText) | Out-Null
  # 长句不缩字号：外面一个裁剪框，里面用 TranslateTransform 横向滚动
  $aiHost = New-Object System.Windows.Controls.Border
  $aiHost.ClipToBounds = $true
  $aiHost.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
  $aiHost.Margin = New-Object System.Windows.Thickness 0, 0, 0, 4
  $script:aiSlide = New-Object System.Windows.Media.TranslateTransform
  $aiGrid.RenderTransform = $script:aiSlide
  $aiHost.Child = $aiGrid
  # 文本 / 字号 / 对齐 三个同步入口（AI 行要连 8 层轮廓一起改）
  $aiSet = { param([string]$t) $aiText.Text = $t; foreach ($x in $script:aish) { $x.Text = $t } }
  $aiSiz = { param([double]$z) $aiText.FontSize = $z; foreach ($x in $script:aish) { $x.FontSize = $z } }
  $aiAln = {
    param($h, $t)
    $aiText.HorizontalAlignment = $h; $aiText.TextAlignment = $t
    foreach ($x in $script:aish) { $x.HorizontalAlignment = $h; $x.TextAlignment = $t }
  }
  $aiVis = {
    param([string]$v)
    $aiText.Visibility = $v
    $ev = if ($v -eq 'Visible' -and $script:outlineOn) { 'Visible' } else { 'Collapsed' }
    foreach ($x in $script:aish) { $x.Visibility = $ev }
  }
  $script:aiScroll = $null
  $script:aiFull = ''
  $script:aiReveal = 0
  $script:aiDone = $false
  $script:aiAvailW = 0
  $script:aiPages = @()
  $script:aiSig = ''
  $script:aiTxtSig = ''
  $script:aiPageIdx = 0
  $script:aiHoldUntil = $null
  $script:aiHoldUntil = $null
  $script:aiFileMs = 0
  $script:aiFileDelay = 0
  $script:aiMs = 0
  $script:aiDelay = 0
  $script:aiW = $null
  $script:aiPgStart = $null
  $script:aiShownIdx = 0
  $script:aiT0 = (Get-Date)
  $script:aiDbgAt = (Get-Date)
  $script:aiPrev = ''

  $stack = New-Object System.Windows.Controls.StackPanel
  $stack.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
  $stack.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
  if ($bar) { $stack.Orientation = [System.Windows.Controls.Orientation]::Vertical }
  else { $stack.Orientation = [System.Windows.Controls.Orientation]::Horizontal }

  $stack.Children.Add($lblCol) | Out-Null
  $stack.Children.Add($hostLyric) | Out-Null
  $stack.Children.Add($hostSpeak) | Out-Null

  # 工具条和落款要压在深色底上（放外面白图标在浅色背景上等于看不见）
  $topBox = New-Object System.Windows.Controls.StackPanel
  $topBox.Orientation = [System.Windows.Controls.Orientation]::Vertical
  $topBox.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
  $topBox.Margin = New-Object System.Windows.Thickness 0, 0, 0, 6
  $topBox.Children.Add($barPanel) | Out-Null
  $topBox.Children.Add($lblBar) | Out-Null

  $outer = New-Object System.Windows.Controls.StackPanel
  $outer.Orientation = [System.Windows.Controls.Orientation]::Vertical
  $outer.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
  $outer.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
  # 只要三行文字：工具条与落款都不画
  $outer.Children.Add($aiHost) | Out-Null
  $outer.Children.Add($stack) | Out-Null
  $border.Child = $outer

  $rootGrid = New-Object System.Windows.Controls.Grid
  $rootGrid.Children.Add($border) | Out-Null
  $win.Content = $rootGrid

  $script:hwnd = [IntPtr]::Zero
  $script:lyric = ''
  $script:speak = ''
  $script:tr = ''          # 当前句译文（4.0.39 双语，空＝只显原文一行）
  $script:slide = $false   # 换句时整块向上滚动一行的标记（repaint 消费一次）
  # 换句滚动动画总开关：由配置里的「滚动效果」决定，false = 原地换字
  $script:scrollOn = $false
  if ($null -ne $c -and $null -ne $c.scrollAni) { $script:scrollOn = [bool]$c.scrollAni }
  $script:songW = 0
  $script:lastGeom = ''

  $applyFlow = {
    if ([string]$c.layout -eq 'column') {
      $stack.Orientation = [System.Windows.Controls.Orientation]::Horizontal
      $hostSpeak.Margin = New-Object System.Windows.Thickness 14, 0, 0, 0
      $lblCol.Visibility = 'Collapsed'
      $lblBar.Visibility = 'Collapsed'
      # 竖排窄：只留锁和关，齿轮本来就没有
      $btnBack.Visibility = 'Collapsed'; $btnFwd.Visibility = 'Collapsed'
      $btnPrev.Visibility = 'Collapsed'; $btnPlay.Visibility = 'Collapsed'; $btnNext.Visibility = 'Collapsed'
      $sep.Visibility = 'Collapsed'; $note.Visibility = 'Collapsed'
    } else {
      $stack.Orientation = [System.Windows.Controls.Orientation]::Vertical
      $hostSpeak.Margin = New-Object System.Windows.Thickness 0, 6, 0, 0
      $lblCol.Visibility = 'Collapsed'
      $lblBar.Visibility = 'Visible'
      $btnBack.Visibility = 'Visible'; $btnFwd.Visibility = 'Visible'
      $btnPrev.Visibility = 'Visible'; $btnPlay.Visibility = 'Visible'; $btnNext.Visibility = 'Visible'
      $sep.Visibility = 'Visible'; $note.Visibility = 'Visible'
    }
    if ([bool]$c.showBar) { $topBox.Visibility = 'Visible' } else { $topBox.Visibility = 'Collapsed' }
  }
  & $applyFlow

  $grip = New-Object System.Windows.Controls.Primitives.ResizeGrip
  $grip.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Right
  $grip.VerticalAlignment = [System.Windows.VerticalAlignment]::Bottom
  $grip.Width = 14; $grip.Height = 14
  $grip.Visibility = 'Collapsed'

  $rootGrid.Children.Add($grip) | Out-Null

  $availBox = {
    $aiH = 0
    if ($aiText.Visibility -eq 'Visible') { $aiH = [double]$aiText.FontSize * 1.5 + 4 }
    $h2 = [Math]::Max(100, [double]$win.Height - 2 * $padV - 46 - $aiH)
    $w2 = [Math]::Max(120, [double]$win.Width - 2 * $padV - 24)
    [pscustomobject]@{ w = $w2; h = $h2 }
  }

  $colPlan = {
    param([double]$s, [int]$count)
    $ab = & $availBox
    $per = [Math]::Max(1, [int][Math]::Floor($ab.h / ($s * 1.45)))
    $n2 = [Math]::Max(1, [int][Math]::Ceiling($count / $per))
    [pscustomobject]@{ size = $s; per = $per; n = $n2; w = ($n2 * ($s * 1.06 + 4)) }
  }

  $paintCol = {
    param($box, [string]$raw, [double]$size, [string]$color, [int]$per)
    $box.Children.Clear()
    if ([string]::IsNullOrEmpty($raw)) { return }
    $chars = ($raw -replace '\s+', '').ToCharArray()
    for ($i2 = 0; $i2 -lt $chars.Count; $i2 += $per) {
      $end = [Math]::Min($i2 + $per - 1, $chars.Count - 1)
      $tb = & $mkText $size $color
      & $setRow $tb ($chars[$i2..$end] -join "`n")
      $tb.Margin = New-Object System.Windows.Thickness 0, 0, 3, 0
      $box.Children.Add($tb) | Out-Null
    }
  }

  # 4.0.40（用户口径 2026-12-23 定稿）：字号定死＝设置里选的那个，任何情况都不缩也不折行。
  # 窗口长度（宽度）跟着歌词走：这一行有多长，窗口就多宽（$autoSize 里按真实字重量），
  # 歌词长到超出屏幕也不管，让它伸出屏幕去。以前 $fitBar 每行按宽 5% 缩，长句被压小、短句不缩，
  # 看着一句大一句小（英文 39~44 字符 44 号实测 830~940px，中文 8~11 字只有 350~450px）。
  $twoRows = { ([string]$c.lyricRows -ne 'single') -and [bool]$c.showSpeak }

  # 窗口尺寸唯一来源：字号 + 行数。宽度按 666（20 号）等比缩放，高度一行一行累出来
  $autoSize = {
    $ns = Get-Style $c
    $ls = [double]$ns.lyricSize
    $as = [double]$ns.aiSize; if ($as -le 0) { $as = [Math]::Max(14, [Math]::Round($ls * 0.5)) }
    # 4.0.39 双语：有译文时原文缩到 0.8、译文 0.6，多占一行高；下一句让位（不显示三行）
    $hasTr = (-not [string]::IsNullOrEmpty($script:tr)) -and [bool]$c.showLyric
    # 双行（当前句＋下一句）也按同一版式：当前 0.8、下一句 0.6，主次分开
    $twoNow2 = (& $twoRows) -and (-not [string]::IsNullOrEmpty($script:speak)) -and (-not $hasTr)
    $sizeLy = if ($hasTr -or $twoNow2) { [Math]::Round($ls * 0.8) } else { $ls }
    $sizeTr = [Math]::Round($ls * 0.6)
    $sizeSp = $sizeTr
    $rows = if ($twoNow2) { 2 } else { 1 }
    $h = 2 * $padV + $sizeLy * 1.30 + 6
    if ($hasTr) { $h = $h + ($sizeTr * 1.15) }
    elseif ($twoNow2) { $h = $h + ($sizeSp * 1.30) }
    if ([bool]$c.showAi) { $h = $h + ($as * 1.4 + 6) + 6 }
    # 宽度跟着歌词走（用户口径：长度不固定，按歌词适应，超出屏幕也不管）：
    # 拿真实字重量这一屏两行的自然宽度，取最宽那条 + 左右留白 + 边距；
    # 没有歌词（只是 AI 在说）时退回 666 的老宽度，免得窗口忽宽忽窄。
    $mw = 0
    $inf3 = New-Object System.Windows.Size ([double]::PositiveInfinity), ([double]::PositiveInfinity)
    $rows3 = @()
    if (-not [string]::IsNullOrEmpty([string]$script:lyric)) { $rows3 += @{ t = [string]$script:lyric; s = [double]$sizeLy } }
    if ($rows -ge 2) { $rows3 += @{ t = [string]$script:speak; s = [double]$sizeSp } }
    if ($hasTr) { $rows3 += @{ t = [string]$script:tr; s = [double]$sizeTr } }
    foreach ($t3 in $rows3) {
      if ([string]::IsNullOrEmpty([string]$t3.t)) { continue }
      $pb3 = New-Object System.Windows.Controls.TextBlock
      $pb3.Text = [string]$t3.t
      $pb3.FontFamily = New-Object System.Windows.Media.FontFamily 'Microsoft YaHei UI'
      $pb3.FontWeight = [System.Windows.FontWeights]::SemiBold
      $pb3.FontSize = [double]$t3.s
      $pb3.TextWrapping = [System.Windows.TextWrapping]::NoWrap
      $pb3.Measure($inf3)
      if ([double]$pb3.DesiredSize.Width -gt $mw) { $mw = [double]$pb3.DesiredSize.Width }
    }
    # 宽度＝有默认基准（666），歌词比它宽才从中心往两边延伸；比它窄就保持默认宽度。
    # AI 说话那一行按「默认宽度」分屏，所以一屏投多少字是固定的，不随歌词伸缩变化。
    $baseW = 666
    if ($mw -gt 0 -and $mw -gt [double]$script:songW) { $script:songW = [double]$mw }
    $mwUse = [Math]::Max([double]$mw, [double]$script:songW)
    $needW = if ($mwUse -gt 0) { [Math]::Ceiling($mwUse + 2 * $padV + 26) } else { 0 }
    $w = [Math]::Max($baseW, $needW)
    if ($w -lt 300) { $w = 300 }
    return [pscustomobject]@{ w = $w; h = [Math]::Max(76, $h) }
  }
  $autoH = { (& $autoSize).h }



  # 按标点断句（，。！？；：…），再把整句凑成一屏一屏：
  # 一屏里放不下下一句就留到下一屏，绝不从句中间硬切；只有单句自己就超宽时才不得不切
  $splitPages = {
    param([string]$txt)
    $res = New-Object System.Collections.ArrayList
    if ([string]::IsNullOrEmpty($txt)) { return ,$res }
    $w = [double]$script:aiAvailW
    if ($w -le 40) { [void]$res.Add($txt); return ,$res }
    $probe = New-Object System.Windows.Controls.TextBlock
    $probe.TextWrapping = [System.Windows.TextWrapping]::NoWrap
    $probe.FontFamily = $aiText.FontFamily
    $probe.FontSize = $aiText.FontSize
    $probe.FontWeight = $aiText.FontWeight
    $probe.Padding = $aiText.Padding
    $inf3 = New-Object System.Windows.Size ([double]::PositiveInfinity), ([double]::PositiveInfinity)
    $wide = {
      param([string]$s)
      if ([string]::IsNullOrEmpty($s)) { return $false }
      $probe.Text = $s
      $probe.Measure($inf3)
      return ([double]$probe.DesiredSize.Width -gt $w)
    }
    # 单句超宽时只能按字切（极少见）
    $hardCut = {
      param([string]$s)
      $acc = ''
      for ($k = 0; $k -lt $s.Length; $k++) {
        $cand = $acc + [string]$s[$k]
        if ((& $wide $cand) -and $acc.Length -gt 0) { [void]$res.Add($acc); $acc = [string]$s[$k] }
        else { $acc = $cand }
      }
      return $acc
    }
    $segs = [regex]::Matches($txt, '[^，。！？；：、,.!?;:…]+[，。！？；：、,.!?;:…]*') | ForEach-Object { $_.Value }
    $cur = ''
    foreach ($sg in $segs) {
      if ([string]::IsNullOrWhiteSpace($sg)) { continue }
      if (& $wide ($cur + $sg)) {
        if ($cur.Length -gt 0) { [void]$res.Add($cur); $cur = '' }
        if (& $wide $sg) { $cur = & $hardCut $sg } else { $cur = $sg }
      } else {
        $cur = $cur + $sg
      }
    }
    if ($cur.Length -gt 0) { [void]$res.Add($cur) }
    return ,$res
  }
  $paintAi = {
    $ns = Get-Style $c
    if (-not [bool]$c.showAi) { & $aiSet ''; & $aiVis 'Collapsed'; $script:aiFull = ''; return }
    if ([string]::IsNullOrWhiteSpace($script:ai)) {
      & $aiSet ''; & $aiVis 'Collapsed'; $script:aiFull = ''; return
    }
    # 注意：$c 是 [ordered] 哈希表，键不在 PSObject.Properties 里，只能直接取键再判空
    $as = [double]$ns.aiSize
    if ($as -le 0) { $as = [Math]::Max(14, [Math]::Round([double]$ns.lyricSize * 0.50)) }
    $ac = & $slot 'ai' ([string]$ns.aiColor)
    if ([string]::IsNullOrWhiteSpace($ac)) { $ac = '#FFE9A8' }
    $aiText.Foreground = & $brush $ac
    $aiGrid.Opacity = [double]$script:aiAlpha
    # AI 行也在 Grid 上：贴字底跟着描边的 9 层一起处理
    $withBgAi = & $script:useTextBg
    $aiGrid.Background = if ($withBgAi) { & $brush '#66000000' } else { $null }
    $aiPad = if ($withBgAi) { New-Object System.Windows.Thickness 5, 1, 5, 1 } else { New-Object System.Windows.Thickness 0 }
    $aiText.Padding = $aiPad
    foreach ($x in $script:aish) { $x.Padding = $aiPad }
    $ab = & $availBox
    # AI 行固定按「默认窗口宽 666」排版：一屏放多少字不跟歌词伸缩走
    $script:aiAvailW = [Math]::Max(80, 666 - 2 * $padV - 24)
    & $aiSiz $as
    # 换了新的一句、或者字号/窗口宽度变了：重新按宽度切屏（一屏一屏替换，不滚动）
    # 只按「字号 + 这句文本 + 语音时长」判重排；窗口宽度随歌词行高微抖不该把进度打回第一屏
    # 4.0.37：字号变了只重排分屏，不重置计时（否则后半句会从第一屏重新开始，跟声音越走越远）
    $txtSig = [string]$script:ai + '|' + [string][int]$script:aiFileMs + '|' + [string][int]$script:aiFileDelay
    $sig = [string]$as + '|' + $txtSig
    if ($sig -ne [string]$script:aiSig) {
      $newSay = ($txtSig -ne [string]$script:aiTxtSig)
      $script:aiSig = $sig
      $script:aiTxtSig = $txtSig
      $script:aiFull = [string]$script:ai
      $script:aiPages = & $splitPages $script:aiFull
      # 写完到真的出声之间那段（起播 + 句首静音）：窗口先空着，到点再开字
      $script:aiDelay = [double]$script:aiFileDelay
      # 字音匹配：不是每个字都一样长 —— 标点后面有停顿、英文数字念得慢。
      # 按「权重」把进度铺开，总时长仍是量出来的真实时长（4.0.39）
      $flat = ''
      foreach ($pg in $script:aiPages) { $flat += [string]$pg }
      $nCh = $flat.Length
      $wAcc = New-Object 'double[]' ($nCh + 1)
      $pgStart = New-Object 'int[]' ($script:aiPages.Count + 1)
      $offCh = 0
      for ($k = 0; $k -lt $script:aiPages.Count; $k++) {
        $pgStart[$k] = $offCh
        $offCh += ([string]$script:aiPages[$k]).Length
      }
      $pgStart[$script:aiPages.Count] = $offCh
      $cum = 0.0
      for ($i = 0; $i -lt $nCh; $i++) {
        $ch = [string]$flat[$i]
        $wt = 1.0
        if ($ch -match '[，,、；;：:]') { $wt = 1.9 }
        elseif ($ch -match '[。．.!！?？]') { $wt = 2.8 }
        elseif ($ch -match '[…—-]') { $wt = 2.2 }
        elseif ($ch -match '[A-Za-z0-9]') { $wt = 1.6 }
        elseif ($ch -match '\s') { $wt = 0.3 }
        $cum += $wt
        $wAcc[$i + 1] = $cum
      }
      $script:aiW = $wAcc
      $script:aiPgStart = $pgStart
      # 字音匹配：这句实际念多久，就把打字进度铺多长
      # 4.0.37：以客户端报的真实时长为准（之前卡在「每秒 3.5 字」上限，120 字念 54 秒会被压成 34 秒，
      # 字早早打完、声音还在念）；只挡明显不合理的值：快过每秒 12 字、慢过每字 1.25 秒
      $script:aiMs = [double]$script:aiFileMs
      $chSum = 0
      foreach ($pg in $script:aiPages) { $chSum += ([string]$pg).Length }
      if ($chSum -gt 0 -and $script:aiMs -ge 600) {
        $lo = [double]$chSum / 12 * 1000
        $hi = [double]$chSum / 0.8 * 1000
        if ($script:aiMs -lt $lo) { $script:aiMs = $lo }
        if ($script:aiMs -gt $hi) { $script:aiMs = $hi }
      }
      Write-Log ('ai reflow pages=' + $script:aiPages.Count + ' ms=' + [int]$script:aiMs + ' raw=' + [int]$script:aiFileMs + ' delay=' + [int]$script:aiDelay + ' ch=' + $chSum + ' w=' + [int]$script:aiAvailW + ' as=' + $as + ' new=' + [int][bool]$newSay)
      if ($newSay) {
        $script:aiT0 = Get-Date
        $script:aiPageIdx = 0
        $script:aiReveal = 0
        $script:aiShownIdx = 0
        $script:aiHoldUntil = $null
        $script:aiDone = $false
        & $aiSet ''
        $script:aiSlide.X = 0
        $aiHost.Width = [double]::NaN
      }
      if ($script:aiPages.Count -gt 1) {
        & $aiAln ([System.Windows.HorizontalAlignment]::Left) ([System.Windows.TextAlignment]::Left)
      } else {
        & $aiAln ([System.Windows.HorizontalAlignment]::Center) ([System.Windows.TextAlignment]::Center)
      }
    }
    if ($script:aiDone) { & $aiVis 'Collapsed'; return }
    & $aiVis 'Visible'
  }

  # 三行槽：上＝AI 说的话（小字），中＝当前歌词，下＝下一句歌词（与中行同字号、稍暗）
  $repaint = {
    $script:outBlocks = @()
    $ns = Get-Style $c
    & $syncSize
    & $paintAi
    $two = & $twoRows
    $ls = [double]$ns.lyricSize
    if ([string]$c.layout -ne 'column') {
      $hostLyric.Children.Clear(); $hostSpeak.Children.Clear()
      if ([string]::IsNullOrEmpty($script:lyric) -or -not [bool]$c.showLyric) { $hostSpeak.Visibility = 'Collapsed'; return }
      $aiH = if ($aiText.Visibility -eq 'Visible') { [double]$aiText.FontSize * 1.5 + 6 } else { 0 }
      # 4.0.39 双语：有译文就「原文 0.8 + 译文 0.6」两行叠着显示，占掉下一句那行
      $hasTr = -not [string]::IsNullOrEmpty($script:tr)
      # 双行（当前句＋下一句）也走 0.8 / 0.6，视觉上和双语的版本一致
      $twoRow0 = ($two -and -not [string]::IsNullOrEmpty($script:speak) -and -not $hasTr)
      $sizeLy = if ($hasTr -or $twoRow0) { [Math]::Round([double]$ls * 0.8) } else { [double]$ls }
      $sizeTr = [Math]::Round([double]$ls * 0.6)

      # 两行＝当前句＋下一句；有译文时改成「原文＋译文」，下一句不显示
      $twoNow = ($two -and -not [string]::IsNullOrEmpty($script:speak) -and -not $hasTr)
      # 字号固定＝设置里选的值，任何情况下都不缩也不折行；长到超出屏幕就让它伸出去
      $hostLyric.Orientation = [System.Windows.Controls.Orientation]::Vertical
      $hostSpeak.Orientation = [System.Windows.Controls.Orientation]::Vertical
      $outer.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
      $stack.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
      $stack.Height = [double]::NaN
      $hostLyric.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
      $hostSpeak.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
      $stack.Children.Clear()
      $stack.Children.Add($hostLyric) | Out-Null
      $stack.Children.Add($hostSpeak) | Out-Null
      $hostSpeak.Visibility = 'Visible'
      if ($twoNow) {
        $outer.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Stretch
        $stack.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Stretch
        $hostLyric.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Stretch
        $hostSpeak.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Stretch
      } else {
        $outer.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
        $stack.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
        $hostLyric.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
        $hostSpeak.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
      }
      $t1 = & $mkText $sizeLy (& $slot 'lyric' ([string]$ns.lyricColor))
      & $setRow $t1 $script:lyric
      # 双行：上下紧叠、统一水平居中（不再一句靠左一句靠右）
      & $alignRow $t1 'Center' 'Center' 0
      $hostLyric.Children.Add($t1) | Out-Null
      $tt = $null
      $t2 = $null
      if ($hasTr) {
        # 译文紧贴原文下方，字号 0.6；同色、跟全局不透明度一起变淡
        $tt = & $mkText $sizeTr (& $slot 'lyric' ([string]$ns.lyricColor))
        & $setRow $tt $script:tr
        & $alignRow $tt 'Center' 'Center' 0
        $tt.Margin = New-Object System.Windows.Thickness (0, 0, 0, 0)
        $hostLyric.Children.Add($tt) | Out-Null
        $hostSpeak.Visibility = 'Collapsed'
      } elseif ($twoNow) {
        $hostSpeak.Visibility = 'Visible'
        # 下一句 0.6 倍，和译文字号一致
        $t2 = & $mkText $sizeTr (& $slot 'speak' ([string]$ns.speakColor))
        & $setRow $t2 $script:speak
        & $alignRow $t2 'Center' 'Center' 0
        $t2.Margin = New-Object System.Windows.Thickness (0, 2, 0, 0)
        $hostSpeak.Children.Add($t2) | Out-Null
      } else { $hostSpeak.Visibility = 'Collapsed' }
      # 换句时整块向上滚动一行（新句从下面顶上来），不是原来的左右两排
      if ([bool]$script:scrollOn -and [bool]$script:slide -and -not [string]::IsNullOrEmpty($script:lyric)) {
        $script:slide = $false
        $step = [double]$sizeLy * 1.30
        foreach ($b in @($t1, $tt, $t2)) {
          if ($null -eq $b) { continue }
          $tr2 = New-Object System.Windows.Media.TranslateTransform
          $tr2.Y = $step
          $b.RenderTransform = $tr2
          $da = New-Object System.Windows.Media.Animation.DoubleAnimation
          $da.From = $step
          $da.To = 0
          $da.Duration = New-Object System.Windows.Duration ([TimeSpan]::FromMilliseconds(320))
          $da.EasingFunction = New-Object System.Windows.Media.Animation.CubicEase
          $da.EasingFunction.EasingMode = [System.Windows.Media.Animation.EasingMode]::EaseOut
          $tr2.BeginAnimation([System.Windows.Media.TranslateTransform]::YProperty, $da)
        }
      } else { $script:slide = $false }
      return
    }

    # 竖排：三列，从右往左读 = 第1行 AI 话 / 第2行 歌词 / 第3行 下一句
    $hostLyric.Orientation = [System.Windows.Controls.Orientation]::Horizontal
    $hostSpeak.Orientation = [System.Windows.Controls.Orientation]::Horizontal
    $outer.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
    $stack.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
    & $aiVis 'Collapsed'
    # 三列各自上下对齐：左列贴顶、中列贴底、右列居中
    $outer.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    $stack.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    # StackPanel 不会给子元素纵向拉伸，直接给正文一个满高容器，三列才能各自上下对齐
    $stack.Height = [Math]::Max(80, [double]$win.Height - 16)
    if (& $twoRows) {
      $hostSpeak.VerticalAlignment = [System.Windows.VerticalAlignment]::Top
      $hostLyric.VerticalAlignment = [System.Windows.VerticalAlignment]::Bottom
      $hostAi.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    } else {
      # 两行（AI + 歌词）都居中，跟上一版一致
      $hostSpeak.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
      $hostLyric.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
      $hostAi.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    }

    $stack.Children.Clear()
    $stack.Children.Add($hostSpeak) | Out-Null
    $stack.Children.Add($hostLyric) | Out-Null
    $stack.Children.Add($hostAi) | Out-Null

    if ([string]::IsNullOrEmpty($script:lyric) -or -not [bool]$c.showLyric) {
      $hostLyric.Children.Clear(); $hostSpeak.Children.Clear(); $aiColBlock.Text = ''
      $hostSpeak.Visibility = 'Collapsed'; return
    }

    $ab = & $availBox
    $lc = $script:lyric.Length
    $sc = if ($two -and -not [string]::IsNullOrEmpty($script:speak)) { $script:speak.Length } else { 0 }
    $aiS = [double]$ns.aiSize
    if ($aiS -le 0) { $aiS = 14 }
    $aiLen = if ([string]::IsNullOrWhiteSpace($script:ai) -or -not [bool]$c.showAi) { 0 } else { ($script:ai -replace '\s+', '').Length }
    $fits = {
      param([double]$s)
      $lw = (& $colPlan $s $lc).w
      $sw = if ($sc -gt 0) { (& $colPlan $s $sc).w } else { 0 }
      $aw = if ($aiLen -gt 0) { (& $colPlan $aiS $aiLen).w } else { 0 }
      ($lw + $sw + $aw + 10) -le $ab.w
    }
    $s = $ls
    $g1 = 0
    while (-not (& $fits $s) -and $s -gt 10 -and $g1 -lt 60) { $s = [Math]::Max(10, $s * 0.93); $g1++ }
    $g2 = 0
    while ($s -lt $ls * 1.30 -and $g2 -lt 40) {
      $nsx = $s * 1.04
      if (-not (& $fits $nsx)) { break }
      $s = $nsx; $g2++
    }

    # AI 列（最右），字号固定小字
    if ($aiLen -gt 0) {
      $ac = & $slot 'ai' ([string]$ns.aiColor)
      if ([string]::IsNullOrWhiteSpace($ac)) { $ac = '#FFE9A8' }
      $aiColBlock.FontSize = $aiS
      $aiColBlock.Foreground = & $brush $ac
      $aiColBlock.Opacity = [double]$script:aiAlpha
      $ap = & $colPlan $aiS $aiLen
      $chars = ($script:ai -replace '\s+', '').ToCharArray()
      $parts = @()
      for ($i3 = 0; $i3 -lt $chars.Count; $i3 += $ap.per) {
        $e3 = [Math]::Min($i3 + $ap.per - 1, $chars.Count - 1)
        $parts += ($chars[$i3..$e3] -join "`n")
      }
      $aiColBlock.Text = ($parts -join "`n")
      $hostAi.Visibility = 'Visible'
    } else { $aiColBlock.Text = ''; $hostAi.Visibility = 'Collapsed' }

    $lp = & $colPlan $s $lc
    $hostLyric.Opacity = [double]$script:textAlpha
    $hostSpeak.Opacity = [double]$script:textAlpha
    & $paintCol $hostLyric $script:lyric $s (& $slot 'lyric' ([string]$ns.lyricColor)) $lp.per
    if ($sc -gt 0) {
      $sp2 = & $colPlan $s $sc
      $hostSpeak.Visibility = 'Visible'
      & $paintCol $hostSpeak $script:speak $s (& $slot 'speak' ([string]$ns.speakColor)) $sp2.per
    } else { $hostSpeak.Children.Clear(); $hostSpeak.Visibility = 'Collapsed' }
  }

  $syncSize = {
    if ([string]$c.layout -eq 'column') { return }
    $want = & $autoSize
    $dh = [double]$win.Height - [double]$want.h
    if ([Math]::Abs($dh) -gt 1) {
      $win.Top = [double]$win.Top + $dh
      $win.Height = [double]$want.h
      Write-Log ('autosize h=' + [int]$want.h + ' w=' + [int]$want.w)
    }
    # 宽度变了要保住中心点：左右两边一起伸缩，否则一直往右长，看着一边飘
    # 勾了「居中」就钉在屏幕中间（上下仍按拖动位置），否则围绕拖动位置的中心伸缩
    if ([Math]::Abs([double]$win.Width - [double]$want.w) -gt 1) {
      $win.Width = [double]$want.w
      if ([bool]$c.centerH) {
        $wa = [System.Windows.SystemParameters]::WorkArea
        $win.Left = [Math]::Round($wa.X + ($wa.Width - [double]$win.Width) / 2)
      } else {
        $win.Left = [double]$script:anchorCx - [double]$win.Width / 2
      }
      $script:anchorCx = [double]$win.Left + [double]$win.Width / 2
    }
  }

  $applyStyle = {
    if ($script:hwnd -eq [IntPtr]::Zero) { return }
    $ct = [bool]$c.clickThrough
    $ex = [LyricWin32]::ApplyStyle($script:hwnd, $ct, $ct)
    # 层级用固定值：普通 = -1 进置顶带；置顶 = -1 且在前台变化时重插到带顶；沉底 = 1
    [LyricWin32]::ApplyLevel($script:hwnd, [string]$c.zorder)
    $win.ResizeMode = [System.Windows.ResizeMode]::NoResize; $grip.Visibility = 'Collapsed'

    Write-Log ('style ex=' + $ex + ' clickThrough=' + $ct + ' zorder=' + $c.zorder + ' source=' + $c.source + ' layout=' + $c.layout)
  }

  $win.Add_SourceInitialized({
    $script:hwnd = (New-Object System.Windows.Interop.WindowInteropHelper $win).Handle
    Write-Log ('hwnd=' + $script:hwnd)
    & $applyStyle
  })

  $win.Add_MouseLeftButtonDown({
    if (-not [bool]$c.clickThrough) {
      try {
        $win.DragMove()
        # 勾了「居中」：拖动只改上下，松手后横向自己回到屏幕中间
        if ([bool]$c.centerH) {
          $wa = [System.Windows.SystemParameters]::WorkArea
          $win.Left = [Math]::Round($wa.X + ($wa.Width - [double]$win.Width) / 2)
        }
        $script:anchorCx = [double]$win.Left + [double]$win.Width / 2
      } catch { }
    }
  })

  $rsTimer = New-Object System.Windows.Threading.DispatcherTimer
  $rsTimer.Interval = [TimeSpan]::FromMilliseconds(120)
  $rsTimer.Add_Tick({
    $rsTimer.Stop()
    try {
      & $repaint
      $fs = 0
      if ($hostLyric.Children.Count -gt 0) { $fs = [int]$hostLyric.Children[0].FontSize }
      Write-Log ('resize -> ' + [int]$win.Width + 'x' + [int]$win.Height + ' lyricFont=' + $fs)
    } catch { Write-Log ('resize repaint error: ' + $_.Exception.Message) }
  })
  $win.Add_SizeChanged({
    if ($script:hwnd -eq [IntPtr]::Zero) { return }
    $rsTimer.Stop(); $rsTimer.Start()
  })

  $script:confStamp = $null
  if (Test-Path -LiteralPath $ConfigFile) { $script:confStamp = (Get-Item -LiteralPath $ConfigFile).LastWriteTimeUtc }

  $timer = New-Object System.Windows.Threading.DispatcherTimer
  $timer.Interval = [TimeSpan]::FromMilliseconds(200)
  $timer.Add_Tick({
    try {
      if (Test-Path -LiteralPath $ConfigFile) {
        $st = (Get-Item -LiteralPath $ConfigFile).LastWriteTimeUtc
        if ($st -ne $script:confStamp) {
          $script:confStamp = $st
          $nc = Get-Conf
          if (-not $nc.on) { Write-Log 'conf on=false -> exit'; $win.Close(); return }
          $oldLayout = [string]$c.layout
          $relayout = ([string]$nc.layout -ne [string]$c.layout) -or ([string]$nc.source -ne [string]$c.source)
          $needFlow = ([string]$nc.layout -ne [string]$c.layout) -or ([bool]$nc.showBar -ne [bool]$c.showBar) -or ([string]$nc.label -ne [string]$c.label)
          $wasBgOn = [bool]$script:c.showBg
          $wasBg = [string]$script:c.background
          $script:c = $nc
          if (([bool]$c.showBg -ne $wasBgOn) -or ([string]$c.background -ne $wasBg)) {
            # 文字垫底是建窗时按「有没有背景」定的，只有重开窗口才能一起改过来
            Save-Geom $script:myLayout $win.Left $win.Top $win.Width $win.Height
            Write-Log ('bg changed showBg=' + [bool]$c.showBg + ' bg=' + [string]$c.background + ', exit for restart')
            $win.Close(); return
          }          $bar2 = ([string]$c.layout -ne 'column')
          if ($needFlow) {
            $labelText = '出品：' + $(if ([string]::IsNullOrWhiteSpace([string]$c.label)) { '陪听' } else { [string]$c.label })
            $lblBar.Text = $labelText
            & $applyFlow
          }
          # 主题：开关 / 槽位映射变了就地重算，色板文件变了也重读
          $script:themeOn = [bool]$c.themeFollow
          if ($null -ne $c.scrollAni) { $script:scrollOn = [bool]$c.scrollAni }
          # 先回到内置默认映射，再套配置里的（取消某条映射/换方案时才能真的回到默认）
          $script:themeMap = [ordered]@{ outline = 'ink'; bg = 'sheet'; lyric = 'accent'; speak = 'chart-2'; ai = 'accent-2' }
          if ($c.themeMap) {
            foreach ($kv in (Get-MapPairs $c.themeMap)) {
              $v = [string]$kv[1]
              if ($script:themeMap.Contains($kv[0]) -and -not [string]::IsNullOrWhiteSpace($v)) { $script:themeMap[$kv[0]] = $v }
            }
          }
          $script:pal = Read-HostPalette $script:themeFile
          if ($script:themeFile -and (Test-Path -LiteralPath $script:themeFile)) {
            try { $script:themeStamp = (Get-Item -LiteralPath $script:themeFile).LastWriteTimeUtc } catch { }
          }
          $script:edgeColor = & $slot 'outline' '#FF101010'
          $script:bgc = Get-BgColor $c.background ([bool]$c.showBg)
          if ($script:themeOn -and $script:bgc) { $script:bgc = & $bgSlot ([string]$script:bgc) }
          if ($script:bgc) { $border.Background = [System.Windows.Media.BrushConverter]::new().ConvertFromString([string]$script:bgc) }
          else { $border.Background = [System.Windows.Media.Brushes]::Transparent }
          $border.CornerRadius = New-Object System.Windows.CornerRadius ([double]$c.radius)
          if ([bool]$c.showSpeak) { $hostSpeak.Visibility = 'Visible' } else { $hostSpeak.Visibility = 'Collapsed' }
          if ([string]$c.layout -ne $oldLayout) {
            # 横版、竖排各是一套窗口：版式一变就把自己关掉，由上层按另一套几何重开
            Save-Geom $script:myLayout $win.Left $win.Top $win.Width $win.Height
            Write-Log ('layout changed ' + $oldLayout + ' -> ' + [string]$c.layout + ', exit for restart')
            $win.Close(); return
          }          & $applyStyle
          $script:textBgOn = if ($null -ne $c.textBg) { [bool]$c.textBg } else { $false }
          $script:textAlpha = if ($null -ne $c.textOpacity) { [Math]::Max(0.0, [Math]::Min(1.0, ([double]$c.textOpacity / 100.0))) } else { 1.0 }
          $script:aiAlpha = if ($null -ne $c.aiOpacity) { [Math]::Max(0.0, [Math]::Min(1.0, ([double]$c.aiOpacity / 100.0))) } else { 1.0 }
          & $repaint
          # 勾/去勾「居中」要立刻生效：横向回到屏幕中间（上下不动）
          if ([bool]$c.centerH -and [string]$c.layout -ne 'column') {
            $wa = [System.Windows.SystemParameters]::WorkArea
            $win.Left = [Math]::Round($wa.X + ($wa.Width - [double]$win.Width) / 2)
            $script:anchorCx = [double]$win.Left + [double]$win.Width / 2
          }
          Write-Log 'config reloaded'
        }
      }

      # 宿主里切主题：theme.json 一变就重取色板、重画，不用等配置改动
      if ($script:themeOn -and $script:themeFile -and (Test-Path -LiteralPath $script:themeFile)) {
        try {
          $tst = (Get-Item -LiteralPath $script:themeFile).LastWriteTimeUtc
          if ($tst -ne $script:themeStamp) {
            $script:themeStamp = $tst
            $script:pal = Read-HostPalette $script:themeFile
            $script:edgeColor = & $slot 'outline' '#FF101010'
            $script:bgc = Get-BgColor $c.background ([bool]$c.showBg)
            if ($script:bgc) { $script:bgc = & $bgSlot ([string]$script:bgc) }
            if ($script:bgc) { $border.Background = [System.Windows.Media.BrushConverter]::new().ConvertFromString([string]$script:bgc) }
            else { $border.Background = [System.Windows.Media.Brushes]::Transparent }
            & $repaint
            Write-Log ('theme changed -> repaint')
          }
        } catch { Write-Log ('theme watch error: ' + $_.Exception.Message) }
      }

      $g = ([string]$script:myLayout) + '|' + [int]$win.Left + ',' + [int]$win.Top + ',' + [int]$win.Width + ',' + [int]$win.Height
      if ($g -ne $script:lastGeom) { $script:lastGeom = $g; Save-Geom $script:myLayout $win.Left $win.Top $win.Width $win.Height }

      if (-not (Test-Path -LiteralPath $TextFile)) { return }
      $raw = [System.IO.File]::ReadAllText($TextFile, [System.Text.Encoding]::UTF8)
      $lines = ($raw -replace "`r", '') -split "`n"
      $l0 = ''
      $l1 = ''
      $l2 = ''
      if ($lines.Count -ge 1) { $l0 = $lines[0].Trim() }
      if ($lines.Count -ge 2) { $l1 = $lines[1].Trim() }
      if ($lines.Count -ge 3) { $l2 = $lines[2].Trim() }
      $script:aiFileMs = 0
      if ($lines.Count -ge 4) {
        $v = 0
        $t4 = $lines[3].Trim()
        if ($t4 -ne '' -and [int]::TryParse($t4, [ref]$v) -and $v -ge 0 -and $v -lt 120000) { $script:aiFileMs = [int]$v }
      }
      $t5 = ''
      if ($lines.Count -ge 5) { $t5 = $lines[4].Trim() }
      # 第六行 = 写完到真的出声之间的延迟（起播 + 句首静音）
      $script:aiFileDelay = 0
      if ($lines.Count -ge 6) {
        $d6 = 0
        $t6 = $lines[5].Trim()
        if ($t6 -ne '' -and [int]::TryParse($t6, [ref]$d6) -and $d6 -ge 0 -and $d6 -lt 8000) { $script:aiFileDelay = [int]$d6 }
      }

      if ($l0 -eq '__EXIT__') { Write-Log 'got __EXIT__'; $win.Close(); return }
      if ($l0 -eq '__HIDE__') {
        $hostLyric.Children.Clear(); $hostSpeak.Children.Clear()
        $script:lyric = ''; $script:speak = ''; $script:ai = ''; $script:tr = ''
        $script:songW = 0
        & $aiSet ''; & $aiVis 'Collapsed'
        return
      }

      $ns = Get-Style $c
      $changed = $false
      if ($l0 -ne $script:lyric) { $script:lyric = $l0; $changed = $true; $script:slide = $true; Write-Log ('lyric[' + $l0.Length + ']=' + $l0) }
      # 歌词清空＝换歌/放完，宽度重置，下一首重新长
      if ($l0 -eq '') { $script:songW = 0 }
      if ($l1 -ne $script:speak) { $script:speak = $l1; $changed = $true; Write-Log ('next[' + $l1.Length + ']=' + $l1) }
      if ($t5 -ne $script:tr) { $script:tr = $t5; $changed = $true; Write-Log ('tr[' + $t5.Length + ']=' + $t5) }
      if ($l2 -ne $script:ai) { $script:ai = $l2; $changed = $true; Write-Log ('ai[' + $l2.Length + ']=' + $l2) }
      if ($changed) { & $repaint }
    } catch {
      Write-Log ('tick error: ' + $_.Exception.Message)
      Write-Log ('  at ' + (($_.ScriptStackTrace) -replace "`r`n", ' | '))
    }
  })
  $timer.Start()

  # AI 那行：16ms 一帧（60fps 采样，不会一蹦一蹦）。放得下整句居中显示；
  # 放不下就按宽度切屏，每屏逐字吐完停一会儿，然后整屏换下一屏。
  $aiTimer = New-Object System.Windows.Threading.DispatcherTimer
  $aiTimer.Interval = [TimeSpan]::FromMilliseconds(16)
  $aiTimer.Add_Tick({
    try {
      if (-not $script:aiPages -or $script:aiPages.Count -eq 0) { return }
      if ($aiText.Visibility -ne 'Visible') { return }
      $idx = [int]$script:aiPageIdx
      if ($idx -lt 0 -or $idx -ge $script:aiPages.Count) { return }
      $cur = [string]$script:aiPages[$idx]
      # 字音匹配：知道这句念多久，就按语音把打字进度铺开，说完正好打完
      # 4.0.37：按「已过时间 / 整句时长」算总进度，再按字符占比落到某一屏，
      # 不再用固定字速、也不按每屏单独计时 —— 字号变大分屏变多也不会提前念完。
      $dur = [double]$script:aiMs
      $delay = [double]$script:aiDelay
      $hasW = ($null -ne $script:aiW -and $null -ne $script:aiPgStart -and $script:aiW.Length -ge 2)
      $totalCh = if ($hasW) { $script:aiW.Length - 1 } else { 0 }
      if (-not $hasW) {
        for ($k = 0; $k -lt $script:aiPages.Count; $k++) { $totalCh += ([string]$script:aiPages[$k]).Length }
      }
      if ($dur -ge 600 -and $totalCh -gt 0) {
        $elapsed = ((Get-Date) - [datetime]$script:aiT0).TotalMilliseconds
        # 声音还没响：先空着（句首 1 秒静音 + 起播那几百毫秒）
        if ($elapsed -lt $delay) {
          if ([string]$aiText.Text -ne '') { & $aiSet '' }
          return
        }
        if ($elapsed -ge ($delay + $dur + 400)) {
          if (-not $script:aiDone) {
            $script:aiDone = $true
            Write-Log ('ai done at ' + [int]$elapsed + 'ms / delay ' + [int]$delay + ' + end ' + [int]$dur)
            & $aiVis 'Collapsed'
            & $repaint
          }
          return
        }
        $frac = ([double]($elapsed - $delay)) / $dur
        if ($frac -lt 0) { $frac = 0 }
        if ($frac -gt 1) { $frac = 1 }
        if ($hasW) {
          # 按「字权重」推进：标点要停、英文数字更慢，总进度仍对齐真实时长
          $target = $frac * [double]$script:aiW[$totalCh]
          $shown = [int]$script:aiShownIdx
          while ($shown -lt $totalCh -and [double]$script:aiW[$shown + 1] -le $target) { $shown += 1 }
          if ($shown -lt 1) { $shown = 1 }
          $script:aiShownIdx = $shown
          $pi = 0
          while ($pi -lt ($script:aiPages.Count - 1) -and $shown -ge [int]$script:aiPgStart[$pi + 1]) { $pi += 1 }
          $script:aiPageIdx = $pi
          $acc = [int]$script:aiPgStart[$pi]
          $n = $shown - $acc
        } else {
          $shown = [int][Math]::Ceiling([double]$totalCh * $frac)
          if ($shown -lt 1) { $shown = 1 }
          if ($shown -gt $totalCh) { $shown = $totalCh }
          $acc = 0
          $pi = 0
          for ($k = 0; $k -lt $script:aiPages.Count; $k++) {
            $len = ([string]$script:aiPages[$k]).Length
            if ($shown -le ($acc + $len)) { $pi = $k; break }
            $acc = $acc + $len
            $pi = $k + 1
          }
          if ($pi -ge $script:aiPages.Count) {
            $pi = $script:aiPages.Count - 1
            $len = ([string]$script:aiPages[$pi]).Length
            $acc = $totalCh - $len
          }
          $script:aiPageIdx = $pi
          $n = $shown - $acc
        }
        $cur = [string]$script:aiPages[[int]$script:aiPageIdx]
        if ($n -lt 1) { $n = 1 }
        if ($n -gt $cur.Length) { $n = $cur.Length }
        $s2 = $cur.Substring(0, $n)
        if ($s2 -ne [string]$aiText.Text) { & $aiSet $s2 }
        return
      }
      # 时长未知（比如老客户端没传）：退回「每秒约 5.6 字」慢慢吐字的老节奏
      if ([double]$script:aiReveal -lt $cur.Length) {
        $script:aiReveal = [Math]::Min([double]$cur.Length, [double]$script:aiReveal + 0.09)
        $n = [int][Math]::Floor([double]$script:aiReveal)
        if ($n -lt 1) { $n = 1 }
        $s2 = $cur.Substring(0, $n)
        if ($s2 -ne [string]$aiText.Text) { & $aiSet $s2 }
        return
      }
      if (-not $script:aiHoldUntil) {
        $script:aiHoldUntil = (Get-Date).AddMilliseconds([Math]::Max(1800, $cur.Length * 70))
        return
      }
      if ((Get-Date) -lt $script:aiHoldUntil) { return }
      $script:aiPageIdx = $idx + 1
      $script:aiReveal = 0
      $script:aiHoldUntil = $null
      if ([int]$script:aiPageIdx -ge $script:aiPages.Count) {
        $script:aiDone = $true
        & $aiVis 'Collapsed'
        & $repaint
        return
      }
      & $aiSet ''
    } catch { }
  })
  $aiTimer.Start()

  $win.Add_Closed({
    Save-Geom $script:myLayout $win.Left $win.Top $win.Width $win.Height
    try { $aiTimer.Stop() } catch { }
    try {
      if ($script:pidFile -and (Test-Path -LiteralPath $script:pidFile)) {
        $v = 0
        try { $v = [int](((Get-Content -LiteralPath $script:pidFile -Raw) -replace '\s', '')) } catch { $v = 0 }
        if ($v -eq $PID) { Remove-Item -LiteralPath $script:pidFile -Force -ErrorAction SilentlyContinue }
      }
    } catch { }
    Write-Log 'window closed'
  })

  Write-Log ('show at ' + [int]$win.Left + ',' + [int]$win.Top + ' size=' + [int]$win.Width + 'x' + [int]$win.Height + ' layout=' + $c.layout)
  $win.ShowDialog() | Out-Null
  Write-Log '--- exit ---'
}
catch {
  Write-Log ('FATAL: ' + $_.Exception.GetType().Name + ': ' + $_.Exception.Message)
  Write-Log ('stack: ' + $_.ScriptStackTrace)
  exit 1
}
