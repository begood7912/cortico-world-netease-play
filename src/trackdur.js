/**
 * 0.2.60（A 方案）：把「这首歌到底多长」落盘。
 *
 * 原来只在 `webui/panel.js:341-344` 里把点歌返回的 `durationMs` 画进当前页面那一格，
 * 纯内存 —— 切页/重启后重新向服务端要快照就没了：
 *   · 服务端只能从 `data\listening.jsonl` 的 `dur` 字段算；
 *   · 那条流水按「歌名+歌手」归一，两边的歌手写法一变就对不上
 *     （《失眠了》网易云记「吴琳珂Moske」，酷狗记「吴琳珂（莫斯珂）」），
 *     于是点歌那一行的另一列只能是「—」。
 *
 * 这里按 `音源|歌名|歌手` 记一份（键走 store.js 的 songKey：去空白、转小写），
 * 排名快照里 `durByClient` 缺哪一列就用它补 —— 不判定「谁更对」，只补空。
 *
 * 文件 `data\track-dur.json`（`NCM_TRACKDUR_FILE` 可覆盖，测试用临时文件）：
 *   { "kugou|失眠了|吴琳珂moske": { sec: 254, at: "2026-12-01T...", id: "842804525" } }
 */
import { state, readJson, writeJson, songKey } from './store.js';

const FILE = process.env.NCM_TRACKDUR_FILE || state('track-dur.json');
/** 上限：听歌这件事一年也就几千首，超了按时间丢最旧的（文件别无限长）。 */
const MAX = 4000;

let cache = null;

function load() {
  if (cache) return cache;
  const j = readJson(FILE, null);
  cache = j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  return cache;
}

const keyOf = (kind, title, artist) => `${kind}|${songKey(title, artist)}`;

/** 记一条：音源 + 歌名 + 歌手 + 秒数。返回写盘有没有成功。 */
export function rememberTrackDur(kind, title, artist, sec, extra = {}) {
  const k = String(kind || '').trim();
  const s = Math.round(Number(sec) || 0);
  if (!k || !String(title || '').trim() || !(s > 0)) return false;
  const map = load();
  map[keyOf(k, title, artist)] = {
    sec: s,
    at: new Date().toISOString(),
    title: String(title || ''),
    artist: String(artist || ''),
    id: String(extra.id || ''),
  };
  const keys = Object.keys(map);
  if (keys.length > MAX) {
    keys
      .sort((a, b) => String(map[a].at || '').localeCompare(String(map[b].at || '')))
      .slice(0, keys.length - MAX)
      .forEach((old) => { delete map[old]; });
  }
  return writeJson(FILE, map);
}

/** 查一条，没有给 0。 */
export function trackDurOf(kind, title, artist) {
  if (!kind || !title) return 0;
  const rec = load()[keyOf(kind, title, artist)];
  return rec && Number(rec.sec) > 0 ? Number(rec.sec) : 0;
}

/** 把缺的那几列补进 `durByClient`；已有的不动（流水里的更权威，带 at）。 */
export function fillDurByClient(item, kinds = ['netease', 'kugou', 'qq']) {
  if (!item || !item.title) return item;
  const have = item.durByClient || {};
  const out = { ...have };
  for (const kind of kinds) {
    if (out[kind] && Number(out[kind].sec) > 0) continue;
    const sec = trackDurOf(kind, item.title, item.artist);
    if (sec > 0) out[kind] = { sec, at: '' };
  }
  item.durByClient = out;
  return item;
}

/** 测试用：丢掉内存副本。 */
export function _resetTrackDurCache() {
  cache = null;
}

export const TRACKDUR_FILE = FILE;
