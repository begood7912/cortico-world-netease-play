/**
 * 取网易云榜单（0.2.43 起：直接走网络，不再依赖客户端）。
 *
 * 以前是在客户端页面里 fetch（`orpheus://orpheus/pub/app.html`），借它的登录态；
 * 现在改成 Node 直接请求公开的 `/api/v6/playlist/detail`：
 *   GET https://music.163.com/api/v6/playlist/detail?id=<榜单 id>&n=<条数>
 * 热歌榜实测不带 cookie 也能回 200 首，所以客户端没开、用 MPV 时榜单照样能取。
 *
 * 榜单 id 目录在 src/charts.js（65 个，带分组），这里只负责「给什么 id 就取什么」。
 * **每个榜只取前 N 首**：每榜取多少由 src/chart.js 按「300 / 勾的榜数」算好再传进来。
 *
 * 用法：node py/chart.js <base64 的 {ids, take}>
 *   例：{"ids":["3778678","19723756"],"take":150}
 * 输出：{"ok":true,"ids":[...],"charts":[{"id","name","updateTime","songs":[...]}],"errors":[]}
 */
const P = (() => {
  try {
    return JSON.parse(Buffer.from(process.argv[2] || '', 'base64').toString('utf8'));
  } catch {
    return {};
  }
})();

/** 兜底：没传 ids（老调用方 / 手动跑）就维持原来那两个榜。 */
const FALLBACK_IDS = ['3778678', '19723756'];

const IDS = (() => {
  let raw = P.ids;
  if (typeof raw === 'string') raw = raw.split(/[,，、\s]+/);
  if (!Array.isArray(raw)) return FALLBACK_IDS.slice();
  const out = [];
  for (const x of raw) {
    const id = String(x || '').trim();
    if (!id || out.includes(id)) continue;
    out.push(id);
    if (out.length >= 8) break;   // 和 src/charts.js 的 MAX_CHARTS 对齐
  }
  return out.length ? out : FALLBACK_IDS.slice();
})();

/**
 * 每个榜取前多少首。
 * 0.16.62：上限从 100 放到 300 —— 单榜要「整榜全取」，卡在 100 就拿不全。
 * 榜本身最多也就 200 首上下，所以 300 实际等于「拿满」。
 */
const TAKE = Math.min(500, Math.max(5, Number(P.take) || 500));
/** 请求服务端时先多要一点再切 —— 有的榜会回不足 n 条，切完不至于太少。 */
const ASK = Math.max(TAKE, 520);

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

function out(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

/** 直接请求公开榜单接口；不读客户端 cookie，不带登录态。 */
const HDRS = {
  'User-Agent': UA,
  Referer: 'https://music.163.com/',
  Accept: 'application/json,text/plain,*/*',
};

async function fetchJson(url) {
  const res = await fetch(url, { headers: HDRS, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * 3.0.15（用户查出来的）：`/api/v6/playlist/detail` 的 `n` 参数基本被忽略 ——
 * 热歌榜回 200 首，民谣榜（50 首）、网络热歌榜（100 首）只回前 10 首，池子因此被砍成 217。
 * 改成两步：detail 只拿 trackIds / trackCount / 榜名，再用 `/api/song/detail?ids=[...]` 分批换详情，
 * 每批 200 个 id，按 trackIds 原顺序拼回去 —— 这样榜里有几首就取几首。
 * 拿不到（接口抽风）就退回 detail 自带的那几首，不整榜失败。
 */
async function fetchChart(id) {
  const j = await fetchJson(`https://music.163.com/api/v6/playlist/detail?id=${encodeURIComponent(id)}&n=${ASK}`);
  const pl = j && j.playlist;
  if (!pl) throw new Error(`响应没有 playlist（code ${j && j.code}）`);
  let tracks = Array.isArray(pl.tracks) ? pl.tracks : [];
  const ids = ((pl.trackIds) || []).map((t) => t && t.id).filter(Boolean).slice(0, TAKE);
  if (ids.length > tracks.length) {
    try {
      const got = [];
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        const u = `https://music.163.com/api/song/detail?ids=${encodeURIComponent(JSON.stringify(chunk))}`;
        const g = await fetchJson(u);
        if (g && Array.isArray(g.songs)) got.push(...g.songs);
      }
      const byId = new Map(got.map((s) => [String(s.id), s]));
      const ordered = ids.map((x) => byId.get(String(x))).filter(Boolean);
      if (ordered.length > tracks.length) tracks = ordered;
    } catch { /* 批量接口不通就用手上这些，别整榜失败 */ }
  }
  if (!tracks.length) throw new Error(`响应没有 tracks（code ${j && j.code}）`);
  return {
    id: String(id),
    ok: true,
    name: pl.name,
    updateTime: pl.updateTime,
    trackCount: pl.trackCount,
    tracks: tracks.slice(0, TAKE),
  };
}

function normalize(list, trackCount) {
  const total = Number(trackCount) || (list || []).length;
  return (list || [])
    .map((s, i) => ({
      id: String(s.id || ''),
      name: String(s.name || '').trim(),
      artist: ((s.ar || s.artists) || []).map((a) => a.name).join('/'),
      album: String((s.al && s.al.name) || (s.album && s.album.name) || ''),
      // 第 111 节：时长（毫秒）。tracks 本来就有 dt，以前白扔了
      durMs: Number(s.dt || s.duration || 0) || 0,
      /* 2026-12-08（用户口径）：把接口自带的付费标识存下来（0 免费 / 1 VIP / 4 付费专辑 / 8 免费低音质）。
         原始 /api/song/detail 每条都有 fee，以前 normalize 只挑名字/歌手，把这格丢了。 */
      fee: Number(s.fee) || 0,
      // 榜内名次（1 = 榜首），顺序就是榜单自己排的位置；rankOf = 该榜总曲数，
      // 跨榜比较必须用 rank/rankOf 的百分位，不能拿绝对名次直接比。
      rank: i + 1,
      rankOf: total,
    }))
    .filter((s) => s.name && s.id);
}

async function main() {
  const res = [];
  for (const id of IDS) {
    try {
      res.push(await fetchChart(id));
    } catch (e) {
      res.push({ id: String(id), ok: false, error: String((e && e.message) || e).slice(0, 160) });
    }
  }

  const out0 = { ok: true, ids: IDS, take: TAKE, charts: [], updateTime: 0, errors: [] };
  for (const r of res) {
    const songs = normalize(r.tracks, r.trackCount);
    if (!r.ok || !songs.length) {
      out0.errors.push(`${r.id}: ${r.error || '空'}`);
      continue;
    }
    out0.charts.push({
      id: String(r.id),
      name: String(r.name || ''),
      updateTime: Number(r.updateTime) || 0,
      songs,
    });
    out0.updateTime = Math.max(out0.updateTime, Number(r.updateTime) || 0);
  }
  if (!out0.charts.length) {
    out0.ok = false;
    out0.error = out0.errors.join('；') || '勾的榜都没取到';
  }
  return out(out0);
}

main().catch((e) => out({ ok: false, error: String((e && e.message) || e), stack: String((e && e.stack) || '').slice(0, 600) }));
