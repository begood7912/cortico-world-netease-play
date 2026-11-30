$ErrorActionPreference = 'Stop'
try {
  Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

namespace AudioOutPS {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  internal class MMDeviceEnumeratorComObject { }

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int stateMask, [MarshalAs(UnmanagedType.Interface)] out IMMDeviceCollection devices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, [MarshalAs(UnmanagedType.Interface)] out IMMDevice device);
    int GetDevice(string id, [MarshalAs(UnmanagedType.Interface)] out IMMDevice device);
    int RegisterEndpointNotificationCallback(IntPtr client);
    int UnregisterEndpointNotificationCallback(IntPtr client);
  }

  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IMMDeviceCollection {
    int GetCount(out int count);
    int Item(int index, [MarshalAs(UnmanagedType.Interface)] out IMMDevice device);
  }

  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IMMDevice {
    int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    int OpenPropertyStore(int access, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore props);
    int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    int GetState(out int state);
  }

  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IPropertyStore {
    int GetCount(out uint count);
    int GetAt(uint index, out PROPERTYKEY key);
    int GetValue(ref PROPERTYKEY key, out PROPVARIANT value);
    int SetValue(ref PROPERTYKEY key, ref PROPVARIANT value);
    int Commit();
  }

  [StructLayout(LayoutKind.Sequential)]
  internal struct PROPERTYKEY { public Guid fmtid; public int pid; }

  [StructLayout(LayoutKind.Explicit)]
  internal struct PROPVARIANT {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr pointer;
  }

  [ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IAudioMeterInformation {
    int GetPeakValue(out float peak);
    int GetMeteringChannelCount(out int count);
    int GetChannelsPeakValues(int count, [Out] float[] peaks);
    int QueryHardwareSupport(out int mask);
  }

  public class DevicePeak {
    public string Id;
    public float Peak;
    internal IAudioMeterInformation Meter;
  }

  public static class Scanner {
    const int eRender = 0;
    const int DEVICE_STATE_ACTIVE = 1;
    static readonly Guid IID_IAudioMeterInformation = new Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064");

    public static DevicePeak[] Scan() {
      var en = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
      IMMDeviceCollection col;
      if (en.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, out col) != 0 || col == null) throw new Exception("EnumAudioEndpoints failed");
      try {
        int count;
        if (col.GetCount(out count) != 0) throw new Exception("GetCount failed");
        var list = new List<DevicePeak>();
        for (int i = 0; i < count; i++) {
          IMMDevice dev = null;
          try {
            if (col.Item(i, out dev) != 0 || dev == null) continue;
            string id = "";
            try { dev.GetId(out id); } catch { }
            object o = null;
            Guid iid = IID_IAudioMeterInformation;
            if (dev.Activate(ref iid, 23, IntPtr.Zero, out o) != 0 || o == null) continue;
            var d = new DevicePeak();
            d.Id = id;
            d.Meter = (IAudioMeterInformation)o;
            list.Add(d);
          } catch {
          } finally {
            if (dev != null) Marshal.ReleaseComObject(dev);
          }
        }
        for (int round = 0; round < 3; round++) {
          foreach (var d in list) {
            try {
              float p;
              if (d.Meter.GetPeakValue(out p) == 0 && p > d.Peak) d.Peak = p;
            } catch { }
          }
          if (round < 2) Thread.Sleep(100);
        }
        return list.ToArray();
      } finally {
        if (col != null) Marshal.ReleaseComObject(col);
        if (en != null) Marshal.ReleaseComObject(en);
      }
    }
  }
}
"@ -ErrorAction Stop

  $devices = @([AudioOutPS.Scanner]::Scan())
  $max = 0.0
  foreach ($d in $devices) { if ($d.Peak -gt $max) { $max = [double]$d.Peak } }
  [pscustomobject]@{
    ok = $true
    audible = ($max -ge 0.005)
    peak = [math]::Round($max, 4)
    at = (Get-Date).ToString('o')
    devices = @($devices | ForEach-Object { [pscustomobject]@{ id = $_.Id; peak = [math]::Round([double]$_.Peak, 4) } })
  } | ConvertTo-Json -Depth 4 -Compress
  foreach ($d in $devices) { if ($d.Meter -ne $null) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($d.Meter) | Out-Null } }
} catch {
  [pscustomobject]@{
    ok = $false
    audible = $false
    peak = 0
    error = $_.Exception.Message
  } | ConvertTo-Json -Compress
}
