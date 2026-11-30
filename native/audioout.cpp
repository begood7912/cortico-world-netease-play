// audioout.cpp — 陪听系统输出端点峰值探测（原生 C++ / WASAPI）
//
// 只枚举 eRender（输出）端点，不枚举 capture（输入），所以常开的麦克风不参与。
// 对每个 active 输出端点连续采 3 轮峰值，任意端点 >= 0.005 即 audible:true。
// 不依赖 .NET；失败时输出 ok:false，由宿主退回 py/audioout.ps1。
//
// 构建（w64devkit / MinGW-w64）：
//   g++ -O2 -s -static -o audioout.exe audioout.cpp -lole32 -luuid
//
// 输出：
//   {"ok":true,"audible":true,"peak":0.0332,"devices":[{"id":"...","peak":0.0332}]}
//   {"ok":false,"audible":false,"peak":0,"devices":[],"error":"..."}

#define WIN32_LEAN_AND_MEAN
#define INITGUID
#include <windows.h>
#include <mmdeviceapi.h>
#include <endpointvolume.h>
#include <objbase.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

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

static void print_fail(const char *what, HRESULT hr) {
  printf("{\"ok\":false,\"audible\":false,\"peak\":0,\"devices\":[],\"error\":\"");
  json_escape(what ? what : "audioout failed");
  printf(": 0x%08lX\"}\n", (unsigned long)hr);
}

int main(void) {
  HRESULT hr = CoInitializeEx(NULL, COINIT_MULTITHREADED);
  if (FAILED(hr)) {
    print_fail("CoInitializeEx", hr);
    return 0;
  }

  float max_peak = 0.0f;
  float max_peak_accum = 0.0f;
  int audible = 0;
  IMMDeviceEnumerator *enumerator = NULL;
  hr = CoCreateInstance(CLSID_MMDeviceEnumerator, NULL, CLSCTX_ALL,
                        IID_IMMDeviceEnumerator, (void **)&enumerator);
  if (FAILED(hr) || !enumerator) {
    print_fail("CoCreateInstance(MMDeviceEnumerator)", hr);
    CoUninitialize();
    return 0;
  }

  IMMDeviceCollection *collection = NULL;
  hr = enumerator->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, &collection);
  if (FAILED(hr) || !collection) {
    print_fail("EnumAudioEndpoints(eRender)", hr);
    enumerator->Release();
    CoUninitialize();
    return 0;
  }

  UINT count = 0;
  hr = collection->GetCount(&count);
  if (FAILED(hr)) {
    print_fail("IMMDeviceCollection::GetCount", hr);
    collection->Release();
    enumerator->Release();
    CoUninitialize();
    return 0;
  }

  IMMDevice **devices = NULL;
  IAudioMeterInformation **meters = NULL;
  float *peaks = NULL;
  char **ids = NULL;
  int meter_ok = 0;
  int meter_fail = 0;

  if (count > 0) {
    devices = (IMMDevice **)CoTaskMemAlloc(sizeof(IMMDevice *) * (size_t)count);
    meters = (IAudioMeterInformation **)calloc((size_t)count, sizeof(IAudioMeterInformation *));
    peaks = (float *)calloc((size_t)count, sizeof(float));
    ids = (char **)calloc((size_t)count, sizeof(char *));
    if (!devices || !meters || !peaks || !ids) {
      print_fail("out of memory", E_OUTOFMEMORY);
      goto cleanup;
    }
    ZeroMemory(devices, sizeof(IMMDevice *) * (size_t)count);
  }

  // 先拿到所有端点 + 峰值表，再统一采样，避免每个端点各等 200ms。
  for (UINT i = 0; i < count; ++i) {
    hr = collection->Item(i, &devices[i]);
    if (FAILED(hr) || !devices[i]) {
      ++meter_fail;
      continue;
    }

    LPWSTR wid = NULL;
    if (SUCCEEDED(devices[i]->GetId(&wid)) && wid) {
      ids[i] = wide_to_utf8(wid);
      CoTaskMemFree(wid);
    }
    if (!ids[i]) ids[i] = (char *)calloc(1, 1);

    hr = devices[i]->Activate(IID_IAudioMeterInformation, CLSCTX_ALL, NULL,
                             (void **)&meters[i]);
    if (FAILED(hr) || !meters[i]) {
      meters[i] = NULL;
      ++meter_fail;
    } else {
      ++meter_ok;
    }
  }

  for (int round = 0; round < SAMPLE_ROUNDS; ++round) {
    for (UINT i = 0; i < count; ++i) {
      if (!meters[i]) continue;
      float p = 0.0f;
      if (SUCCEEDED(meters[i]->GetPeakValue(&p))) {
        if (p > peaks[i]) peaks[i] = p;
      }
    }
    if (round + 1 < SAMPLE_ROUNDS) Sleep(SAMPLE_GAP_MS);
  }

  // 所有 active 端点都拿不到峰值表，说明探测本身不可信，交给兜底。
  if (count > 0 && meter_ok == 0) {
    print_fail("no endpoint meter available", E_FAIL);
    goto cleanup;
  }

  max_peak_accum = 0.0f;
  for (UINT i = 0; i < count; ++i) {
    if (peaks[i] > max_peak_accum) max_peak_accum = peaks[i];
  }
  max_peak = max_peak_accum;
  audible = (max_peak >= AUDIBLE_PEAK) ? 1 : 0;

  printf("{\"ok\":true,\"audible\":%s,\"peak\":%.4f,\"devices\":[",
         audible ? "true" : "false", (double)max_peak);
  for (UINT i = 0; i < count; ++i) {
    if (i) putchar(',');
    printf("{\"id\":");
    json_escape(ids[i]);
    printf(",\"peak\":%.4f}", (double)peaks[i]);
  }
  printf("],\"meterFail\":%d}\n", meter_fail);

cleanup:
  if (meters) {
    for (UINT i = 0; i < count; ++i) {
      if (meters[i]) meters[i]->Release();
    }
    free(meters);
  }
  if (ids) {
    for (UINT i = 0; i < count; ++i) free(ids[i]);
    free(ids);
  }
  free(peaks);
  if (devices) {
    for (UINT i = 0; i < count; ++i) {
      if (devices[i]) devices[i]->Release();
    }
    CoTaskMemFree(devices);
  }
  collection->Release();
  enumerator->Release();
  CoUninitialize();
  return 0;
}
