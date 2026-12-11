// audioout.cpp — 陪听系统输出端点峰值探测（原生 C++ / WASAPI）+ 播放器窗口标题
//
// 三种模式（argv[1]）：
//   缺省    只探音频端点峰值，输出与 0.2.57 逐字节一致（现有调用方一行都不用改）
//   title   只枚举播放器窗口标题，约 25ms，给「歌名 - 歌手」用
//   all     峰值 + 标题合并成一条 JSON，约 250ms（峰值那段本来就慢，标题几乎免费）
//
// 为什么塞进同一个 exe：窗口标题和音频峰值回答的是同一件事「现在在放什么」，
// 拆成两个 exe 要多一份构建、多一份兜底、多一份打包规则，改动反而更大。
//
// 构建（w64devkit / MinGW-w64）：
//   g++ -O2 -s -static -fno-exceptions -fno-rtti -o audioout.exe audioout.cpp -lole32 -luuid
//
// 输出：
//   {"ok":true,"audible":true,"peak":0.0332,"devices":[{"id":"...","peak":0.0332}],"meterFail":0}
//   {"ok":false,"audible":false,"peak":0,"devices":[],"error":"..."}
//   {"ok":true,"titles":[{"proc":"cloudmusic.exe","title":"歌名 - 歌手"}]}
//   {"ok":true,"audible":true,"peak":0.0332,"devices":[...],"meterFail":0,"titles":[...]}

#define WIN32_LEAN_AND_MEAN
#define INITGUID
#include <windows.h>
#include <mmdeviceapi.h>
#include <endpointvolume.h>
#include <objbase.h>
#include <tlhelp32.h>
#include <wchar.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wctype.h>

// MinGW-w64 的 endpointvolume.h 只给了 IAudioMeterInformation 的前置声明，
// 这里补上 Windows SDK 里的接口定义；GUID 与系统一致，不影响 ABI。
DEFINE_GUID(IID_IAudioMeterInformation, 0xc02216f6, 0x8c67, 0x4b5b, 0x9d, 0x00, 0xd0, 0x08, 0xe7, 0x3e, 0x00, 0x64);
MIDL_INTERFACE("C02216F6-8C67-4B5B-9D00-D008E73E0064")
IAudioMeterInformation : public IUnknown
{
  virtual HRESULT STDMETHODCALLTYPE GetPeakValue(float *pfPeak) = 0;
  virtual HRESULT STDMETHODCALLTYPE GetMeteringChannelCount(UINT *pnChannelCount) = 0;
  virtual HRESULT STDMETHODCALLTYPE GetChannelsPeakValues(UINT32 u32ChannelCount, float *afPeakValues) = 0;
  virtual HRESULT STDMETHODCALLTYPE QueryHardwareSupport(DWORD *pdwHardwareSupportMask) = 0;
};

static const float AUDIBLE_PEAK = 0.005f;
static const int SAMPLE_ROUNDS = 3;
static const int SAMPLE_GAP_MS = 100;
static const int MAX_TITLES = 8;

static void json_escape(const char *s) {
  const unsigned char *p = (const unsigned char *)(s ? s : "");
  putchar('"');
  for (; *p; ++p) {
    unsigned char c = *p;
    if (c == '"' || c == '\\') {
      putchar('\\');
      putchar(c);
    } else if (c == '\b') {
      fputs("\\b", stdout);
    } else if (c == '\f') {
      fputs("\\f", stdout);
    } else if (c == '\n') {
      fputs("\\n", stdout);
    } else if (c == '\r') {
      fputs("\\r", stdout);
    } else if (c == '\t') {
      fputs("\\t", stdout);
    } else if (c < 0x20) {
      printf("\\u%04x", (unsigned int)c);
    } else {
      putchar(c);
    }
  }
  putchar('"');
}

static char *wide_to_utf8(LPCWSTR w) {
  if (!w) return NULL;
  int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, NULL, 0, NULL, NULL);
  if (n <= 0) return NULL;
  char *s = (char *)malloc((size_t)n);
  if (!s) return NULL;
  if (WideCharToMultiByte(CP_UTF8, 0, w, -1, s, n, NULL, NULL) <= 0) {
    free(s);
    return NULL;
  }
  return s;
}

// ── 一、音频端点峰值 ──────────────────────────────────────────────────
struct PeakResult {
  int ok;               // 1 = 探测成功
  HRESULT err;          // ok=0 时的 HRESULT
  const char *what;     // ok=0 时的出错阶段
  float peak;           // 最大峰值
  int audible;          // peak >= AUDIBLE_PEAK
  UINT count;           // 端点个数
  char **ids;           // 端点 id（UTF-8）
  float *peaks;         // 每个端点的峰值
  int meter_fail;
};

static void peak_free(PeakResult *r) {
  if (!r) return;
  if (r->ids) {
    for (UINT i = 0; i < r->count; ++i) free(r->ids[i]);
    free(r->ids);
    r->ids = NULL;
  }
  free(r->peaks);
  r->peaks = NULL;
}

static void peak_compute(PeakResult *out) {
  memset(out, 0, sizeof(*out));

  HRESULT hr = CoInitializeEx(NULL, COINIT_MULTITHREADED);
  if (FAILED(hr)) {
    out->ok = 0; out->err = hr; out->what = "CoInitializeEx";
    CoUninitialize();
    return;
  }

  IMMDeviceEnumerator *enumerator = NULL;
  hr = CoCreateInstance(CLSID_MMDeviceEnumerator, NULL, CLSCTX_ALL,
                        IID_IMMDeviceEnumerator, (void **)&enumerator);
  if (FAILED(hr) || !enumerator) {
    out->ok = 0; out->err = hr; out->what = "CoCreateInstance(MMDeviceEnumerator)";
    CoUninitialize();
    return;
  }

  IMMDeviceCollection *collection = NULL;
  hr = enumerator->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, &collection);
  if (FAILED(hr) || !collection) {
    out->ok = 0; out->err = hr; out->what = "EnumAudioEndpoints(eRender)";
    enumerator->Release();
    CoUninitialize();
    return;
  }

  UINT count = 0;
  hr = collection->GetCount(&count);
  if (FAILED(hr)) {
    out->ok = 0; out->err = hr; out->what = "IMMDeviceCollection::GetCount";
    collection->Release();
    enumerator->Release();
    CoUninitialize();
    return;
  }

  IMMDevice **devices = NULL;
  IAudioMeterInformation **meters = NULL;
  int meter_ok = 0;

  if (count > 0) {
    devices = (IMMDevice **)CoTaskMemAlloc(sizeof(IMMDevice *) * (size_t)count);
    meters = (IAudioMeterInformation **)calloc((size_t)count, sizeof(IAudioMeterInformation *));
    out->peaks = (float *)calloc((size_t)count, sizeof(float));
    out->ids = (char **)calloc((size_t)count, sizeof(char *));
    if (!devices || !meters || !out->peaks || !out->ids) {
      out->ok = 0; out->err = E_OUTOFMEMORY; out->what = "out of memory";
      goto cleanup;
    }
    ZeroMemory(devices, sizeof(IMMDevice *) * (size_t)count);
  }

  // 先拿到所有端点 + 峰值表，再统一采样，避免每个端点各等 200ms。
  for (UINT i = 0; i < count; ++i) {
    hr = collection->Item(i, &devices[i]);
    if (FAILED(hr) || !devices[i]) {
      ++out->meter_fail;
      continue;
    }

    LPWSTR wid = NULL;
    if (SUCCEEDED(devices[i]->GetId(&wid)) && wid) {
      out->ids[i] = wide_to_utf8(wid);
      CoTaskMemFree(wid);
    }
    if (!out->ids[i]) out->ids[i] = (char *)calloc(1, 1);

    hr = devices[i]->Activate(IID_IAudioMeterInformation, CLSCTX_ALL, NULL,
                             (void **)&meters[i]);
    if (FAILED(hr) || !meters[i]) {
      meters[i] = NULL;
      ++out->meter_fail;
    } else {
      ++meter_ok;
    }
  }

  for (int round = 0; round < SAMPLE_ROUNDS; ++round) {
    for (UINT i = 0; i < count; ++i) {
      if (!meters[i]) continue;
      float p = 0.0f;
      if (SUCCEEDED(meters[i]->GetPeakValue(&p))) {
        if (p > out->peaks[i]) out->peaks[i] = p;
      }
    }
    if (round + 1 < SAMPLE_ROUNDS) Sleep(SAMPLE_GAP_MS);
  }

  // 所有 active 端点都拿不到峰值表，说明探测本身不可信，交给兜底。
  if (count > 0 && meter_ok == 0) {
    out->ok = 0; out->err = E_FAIL; out->what = "no endpoint meter available";
    goto cleanup;
  }

  out->count = count;
  out->peak = 0.0f;
  for (UINT i = 0; i < count; ++i) {
    if (out->peaks[i] > out->peak) out->peak = out->peaks[i];
  }
  out->audible = (out->peak >= AUDIBLE_PEAK) ? 1 : 0;
  out->ok = 1;

cleanup:
  if (meters) {
    for (UINT i = 0; i < count; ++i) {
      if (meters[i]) meters[i]->Release();
    }
    free(meters);
  }
  if (devices) {
    for (UINT i = 0; i < count; ++i) {
      if (devices[i]) devices[i]->Release();
    }
    CoTaskMemFree(devices);
  }
  collection->Release();
  enumerator->Release();
  CoUninitialize();
}

// 与 0.2.57 逐字节一致的两段输出
static void peak_print_body(const PeakResult *r) {
  printf("\"audible\":%s,\"peak\":%.4f,\"devices\":[",
         r->audible ? "true" : "false", (double)r->peak);
  for (UINT i = 0; i < r->count; ++i) {
    if (i) putchar(',');
    printf("{\"id\":");
    json_escape(r->ids[i]);
    printf(",\"peak\":%.4f}", (double)r->peaks[i]);
  }
  printf("],\"meterFail\":%d", r->meter_fail);
}

static void peak_print_fail(const PeakResult *r) {
  printf("{\"ok\":false,\"audible\":false,\"peak\":0,\"devices\":[],\"error\":\"");
  json_escape(r->what ? r->what : "audioout failed");
  printf(": 0x%08lX\"}\n", (unsigned long)r->err);
}

// ── 二、播放器窗口标题 ────────────────────────────────────────────────
static const char *PLAYER_PROCS[] = { "cloudmusic.exe", "kugou.exe", "mpv.exe" };
static const int PLAYER_PROC_COUNT = 3;

// 这些是播放器的辅助窗口，不是歌：桌面歌词 / 迷你播放器 / 隐藏的 SMTC 窗口。
static const char *TITLE_BLACKLIST[] = {
  "桌面歌词", "迷你播放器", "MediaPlayer SMTC window", "GDI+ Window",
  "MSCTFIME UI", "HintWnd", "Sogou_TSF_UI", "Default IME",
  "网易云音乐", "酷狗音乐",
};
static const int TITLE_BLACKLIST_COUNT = (int)(sizeof(TITLE_BLACKLIST) / sizeof(TITLE_BLACKLIST[0]));

struct TitleHit {
  char *proc;
  char *title;
};

static void str_lower_w(wchar_t *s) {
  for (; *s; ++s) *s = (wchar_t)towlower(*s);
}

static int is_player_proc(const wchar_t *exeLower) {
  for (int i = 0; i < PLAYER_PROC_COUNT; ++i) {
    wchar_t w[64];
    MultiByteToWideChar(CP_UTF8, 0, PLAYER_PROCS[i], -1, w, 64);
    if (wcscmp(exeLower, w) == 0) return 1;
  }
  return 0;
}

static int title_is_junk(const wchar_t *t) {
  // 「歌名 - 歌手」才留；黑名单里的固定辅助窗口一律丢。
  if (!wcsstr(t, L" - ")) return 1;
  for (int i = 0; i < TITLE_BLACKLIST_COUNT; ++i) {
    wchar_t w[64];
    MultiByteToWideChar(CP_UTF8, 0, TITLE_BLACKLIST[i], -1, w, 64);
    if (wcsstr(t, w)) return 1;
  }
  return 0;
}

// 先把播放器进程收成一张小表，再枚举窗口。
// 早先的写法是在回调里 per-pid 起进程快照（每个新 pid 都全量扫一遍进程表），
// 一次要 850ms —— 系统里几百个窗口，等于扫几百次。
static const int MAX_PLAYER_PIDS = 16;

struct PlayerProc {
  DWORD pid;
  wchar_t name[64];
};

struct EnumCtx {
  TitleHit *hits;
  int count;
  PlayerProc procs[MAX_PLAYER_PIDS];
  int procCount;
};

static int collect_player_procs(PlayerProc *out, int cap) {
  int n = 0;
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snap == INVALID_HANDLE_VALUE) return 0;
  PROCESSENTRY32W pe;
  pe.dwSize = sizeof(pe);
  if (Process32FirstW(snap, &pe)) {
    do {
      wchar_t low[64];
      wcsncpy(low, pe.szExeFile, 63);
      low[63] = 0;
      str_lower_w(low);
      if (is_player_proc(low) && n < cap) {
        out[n].pid = pe.th32ProcessID;
        wcsncpy(out[n].name, low, 63);
        out[n].name[63] = 0;
        ++n;
      }
    } while (Process32NextW(snap, &pe));
  }
  CloseHandle(snap);
  return n;
}

static BOOL CALLBACK enum_title_proc(HWND h, LPARAM l) {
  EnumCtx *c = (EnumCtx *)l;
  DWORD pid = 0;
  GetWindowThreadProcessId(h, &pid);
  if (!pid) return TRUE;

  const wchar_t *procName = NULL;
  for (int i = 0; i < c->procCount; ++i) {
    if (c->procs[i].pid == pid) { procName = c->procs[i].name; break; }
  }
  if (!procName) return TRUE;

  int len = GetWindowTextLengthW(h);
  if (len <= 0) return TRUE;
  wchar_t *buf = (wchar_t *)malloc(sizeof(wchar_t) * (size_t)(len + 2));
  if (!buf) return TRUE;
  int got = GetWindowTextW(h, buf, len + 1);
  if (got <= 0) { free(buf); return TRUE; }
  buf[got] = 0;

  // 去首尾空白
  wchar_t *b = buf;
  while (*b && iswspace(*b)) ++b;
  wchar_t *e = b + wcslen(b);
  while (e > b && iswspace(*(e - 1))) --e;
  *e = 0;

  if (!*b || title_is_junk(b)) { free(buf); return TRUE; }

  char *titleU8 = wide_to_utf8(b);
  free(buf);
  if (!titleU8) return TRUE;
  for (int i = 0; i < c->count; ++i) {
    if (strcmp(c->hits[i].title, titleU8) == 0) { free(titleU8); return TRUE; }
  }
  if (c->count >= MAX_TITLES) { free(titleU8); return TRUE; }

  char *procU8 = wide_to_utf8(procName);
  c->hits[c->count].proc = procU8 ? procU8 : (char *)calloc(1, 1);
  c->hits[c->count].title = titleU8;
  ++c->count;
  return TRUE;
}

static int collect_titles(TitleHit *hits) {
  EnumCtx c;
  memset(&c, 0, sizeof(c));
  c.hits = hits;
  c.procCount = collect_player_procs(c.procs, MAX_PLAYER_PIDS);
  if (c.procCount <= 0) return 0;
  EnumWindows(enum_title_proc, (LPARAM)&c);
  return c.count;
}

static void titles_print_body(const TitleHit *hits, int n) {
  printf("\"titles\":[");
  for (int i = 0; i < n; ++i) {
    if (i) putchar(',');
    printf("{\"proc\":");
    json_escape(hits[i].proc);
    printf(",\"title\":");
    json_escape(hits[i].title);
    printf("}");
  }
  printf("]");
}

// ── 三、入口 ─────────────────────────────────────────────────────────
int main(int argc, char **argv) {
  SetConsoleOutputCP(CP_UTF8);
  const char *mode = (argc > 1) ? argv[1] : "";

  if (strcmp(mode, "title") == 0) {
    TitleHit hits[MAX_TITLES];
    int n = collect_titles(hits);
    printf("{\"ok\":true,");
    titles_print_body(hits, n);
    printf("}\n");
    for (int i = 0; i < n; ++i) { free(hits[i].proc); free(hits[i].title); }
    return 0;
  }

  if (strcmp(mode, "all") == 0) {
    TitleHit hits[MAX_TITLES];
    int n = collect_titles(hits);
    PeakResult r;
    peak_compute(&r);
    if (!r.ok) {
      printf("{\"ok\":false,");
      titles_print_body(hits, n);
      printf(",\"audible\":false,\"peak\":0,\"devices\":[],\"error\":\"");
      json_escape(r.what ? r.what : "audioout failed");
      printf(": 0x%08lX\"}\n", (unsigned long)r.err);
    } else {
      printf("{\"ok\":true,");
      titles_print_body(hits, n);
      printf(",");
      peak_print_body(&r);
      printf("}\n");
    }
    peak_free(&r);
    for (int i = 0; i < n; ++i) { free(hits[i].proc); free(hits[i].title); }
    return 0;
  }

  // 缺省：和 0.2.57 完全一样
  PeakResult r;
  peak_compute(&r);
  if (!r.ok) {
    peak_print_fail(&r);
  } else {
    printf("{\"ok\":true,");
    peak_print_body(&r);
    printf("}\n");
  }
  peak_free(&r);
  return 0;
}
