/**
 * 4.0.3（用户口径 2026-12-06）：被作废的「时间格子」名单。
 *
 * 场景：库里有一条历史串号记录（比如把 QQ 的 ID 记到了网易云名下），
 * 播放时按 ID 跨源扫到它、以新入库的那条为准把它清掉之后，
 * 它曾经记下的那个「时长 / 时间标签」也不能再留着 ——
 * 否则排名页那一格还能点，点了又去按这条错 ID 播放。
 *
 * 为什么不是直接删数据里的字：
 *   · 时间格子有两个来源 —— `data/listening.jsonl` 的 durByClient（增量读的原始流水，不能改写）
 *     和 `data/track-dur.json`（缓存，删了下次还会被 rememberTrackDur 写回来）。
 *   · 两处都是按「音源 + 歌名 + 歌手」认格子的，同一个键可能被同名的另一版共用。
 * 所以用一份「拉黑名单」在读的时候过滤：效果等于删掉（格子里永远没时间、点不了），
 * 又不破坏原始流水，随时可以撤销（改这个文件就行）。
 *
 * 文件 `data/dur-killed.json`：
 *   { "netease|songkey": { id, title, artist, at, why } }
 */
import { state, readJson, writeJson, songKey } from './store.js';

const FILE = state('dur-killed.json');

let cache = null;

const str = (v) => String(v == null ? '' : v).trim();

function load() {
  if (cache && typeof cache === 'object') return cache;
  const j = readJson(FILE, null);
  cache = j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  return cache;
}

const keyOf = (kind, title, artist) => `${str(kind)}|${songKey(title, artist)}`;

/**
 * 拉黑一格。kind = netease / kugou / qq；带上被作废那条记录的 ID，
 * 以后判断「是不是这一格」时优先比 ID，同名的另一版不受牵连。
 */
export function killDur(kind, { id = '', title = '', artist = '' } = {}, why = '') {
  const k = str(kind);
  if (!k || !str(title)) return false;
  const map = load();
  map[keyOf(k, title, artist)] = {
    id: str(id),
    title: str(title),
    artist: str(artist),
    at: new Date().toISOString(),
    why: str(why),
  };
  return writeJson(FILE, map);
}

/**
 * 这一格是不是已经被抹掉了。
 * `cellId` 是格子里记的 ID：两边都有 ID 就要求相等（同名的另一版不算），
 * 任何一边没有 ID（老数据）就按「音源 + 歌名 + 歌手」算。
 */
export function isDurKilled(kind, title, artist, cellId = '') {
  const rec = load()[keyOf(kind, title, artist)];
  if (!rec) return false;
  const a = str(rec.id).toUpperCase();
  const b = str(cellId).toUpperCase();
  if (a && b) return a === b;
  return true;
}

/** 撤销一格（排查/误抹时用）。 */
export function reviveDur(kind, title, artist = '') {
  const map = load();
  const k = keyOf(kind, title, artist);
  if (!map[k]) return false;
  delete map[k];
  return writeJson(FILE, map);
}

export function listKilled() {
  return { ...load() };
}

/** 自测用：丢内存副本。 */
export function _resetDurKillCache() {
  cache = null;
}

export const DURKILL_FILE = FILE;
