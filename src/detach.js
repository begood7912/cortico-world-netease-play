/**
 * 外部进程「脱钩」口径（3.0.17，用户口径：MPV 与插件/宿主彻底分离）。
 *
 * 背景：插件跑在 Coopanion（Electron）里，spawn 子进程时如果不给 cwd，
 * Windows 会把宿主的工作目录（`...\Coopanion\resources\app`）当子进程的当前目录，
 * 子进程就持有这个目录的句柄 —— 升级 Coopanion 时安装器要 rename resources，
 * 直接 `Access is denied`，整包装不上。MPV 还是 detached 常驻，宿主退了它仍在，
 * 句柄就一直不放。
 *
 * 所以：所有拉起的常驻外部程序，cwd 一律显式给（自己的目录 / 插件 data），
 * 并剥掉宿主专属的环境变量，别把 Electron 那套带出去。
 */
const DROP_ENV = /^(ELECTRON_[A-Za-z0-9_]*|CHROME_[A-Za-z0-9_]*|NODE_OPTIONS|NODE_PATH|npm_[a-z0-9_]*)$/i;

/** 给外部进程的环境：保留 PATH / SystemRoot 等，剥掉宿主专属项。 */
export function childEnv(extra) {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v == null) continue;
    if (DROP_ENV.test(k)) continue;
    out[k] = v;
  }
  return extra ? { ...out, ...extra } : out;
}

/** 常驻外部进程的统一参数：detached + 无控制台 + 指定 cwd + 干净环境。 */
export function detachOpts(cwd, extra = {}) {
  const base = {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: childEnv(),
  };
  if (cwd) base.cwd = cwd;
  const merged = { ...base, ...extra };
  merged.env = extra && extra.env ? { ...base.env, ...extra.env } : base.env;
  return merged;
}
