/**
 * 4.0.30：这一次实际在出声的是哪一档。
 *
 * 背景（用户口径）：播放器卡停在「某家客户端」时，从「排行榜 / 搜索」点歌已经固定交给
 * 同源 MPV 放（前端带 forceBackend=mpv-xxx）。歌交给 MPV 之后，此刻页的状态栏如果还
 * 按播放器卡去读客户端，就会出现「MPV 在放、状态栏写客户端、按钮去控客户端」的错位。
 *
 * 处理：点歌成功后记一条「临时接管档」，状态栏/控制条优先按它走；用户自己在设置里换
 * 播放器（playerSet）时清掉，回到设置里的那一档。只放内存，不落配置，不改用户的设置。
 */
let override = '';

const MPV_IDS = ['mpv-netease', 'mpv-kugou', 'mpv-qq', 'mpv-qishui'];

/** 记下这次实际用的后端；客户端档/无效值都等于「不接管」。 */
export function setActiveBackend(id) {
  const v = String(id || '');
  override = MPV_IDS.includes(v) ? v : '';
}

export function clearActiveBackend() {
  override = '';
}

export function activeBackendOverride() {
  return override;
}

/** 把 cfg 换成「实际在用的那一档」的 cfg（不改原对象）。 */
export function effectiveCfg(cfg) {
  if (!override) return cfg;
  const cur = String((cfg && cfg.playerBackend) || '');
  if (cur === override) return cfg;
  return { ...(cfg || {}), playerBackend: override };
}
