/**
 * 4.0.31（用户口径 2026-12-16）：歌单页快照。
 *
 * 歌单页每次打开不再重搜、重拉曲目：
 *   - 记最后一次搜索的词 + 四家搜索结果（四宫格）
 *   - 记最后一次点开的歌单 + 它的曲目（左栏）
 *   - 记最近 5 次搜索词（点搜索框时下拉）
 *
 * 这份快照只用于页面恢复；真正的「上次播放的歌单」仍由 playlistlast.js 管。
 * 文件写坏/不存在都回空快照，不挡页面。
 */
import { readJson, state, writeJson } from './store.js';

const FILE = state('playlist-page.json');
const SRCS = ['netease', 'kugou', 'qq', 'qishui'];
const SRC_SET = new Set(SRCS);
const MAX_SEARCHES = 5;
const MAX_CARDS = 40;
const MAX_TRACKS = 1000;

const text = (v) => String(v == null ? '' : v).trim();

function cleanCard(p) {
  if (!p || typeof p !== 'object') return null;
  const src = text(p.src);
  const id = text(p.id);
  const title = text(p.title);
  if (!SRC_SET.has(src) || !id || !title) return null;
  return {
    src,
    id,
    title,
    cover: text(p.cover),
    creator: text(p.creator),
    count: Number(p.count) || 0,
    playCount: Number(p.playCount) || 0,
    desc: text(p.desc).slice(0, 80),
  };
}

function cleanOpened(p) {
  const c = cleanCard(p);
  if (!c) return null;
  delete c.playCount;
  delete c.desc;
  return c;
}

function cleanCols(cols) {
  const out = {};
  if (!cols || typeof cols !== 'object') return out;
  for (const src of SRCS) {
    const c = cols[src];
    if (!c || typeof c !== 'object') continue;
    out[src] = {
      ok: c.ok !== false,
      total: Number(c.total) || 0,
      error: text(c.error).slice(0, 200),
      list: (Array.isArray(c.list) ? c.list : []).slice(0, MAX_CARDS).map(cleanCard).filter(Boolean),
    };
  }
  return out;
}

function cleanTrack(x) {
  if (!x || typeof x !== 'object') return null;
  const name = text(x.name || x.title);
  if (!name) return null;
  const out = {
    name,
    artist: text(x.artist),
    album: text(x.album),
    duration: Number(x.duration) || 0,
    vip: !!x.vip,
    id: text(x.id),
    cover: text(x.cover),
  };
  for (const k of ['hash', 'sqHash', 'highHash', 'albumId', 'mixSongId', 'songId', 'songmid', 'mediaMid', 'albumMid']) {
    if (x[k]) out[k] = text(x[k]);
  }
  return out;
}

function cleanTracks(t) {
  if (!t || typeof t !== 'object') return null;
  return {
    ok: t.ok !== false,
    title: text(t.title),
    cover: text(t.cover),
    total: Number(t.total) || 0,
    error: text(t.error).slice(0, 200),
    list: (Array.isArray(t.list) ? t.list : []).slice(0, MAX_TRACKS).map(cleanTrack).filter(Boolean),
  };
}

function cleanSearches(list) {
  const seen = new Set();
  const out = [];
  for (const it of Array.isArray(list) ? list : []) {
    const kw = text(it && (it.kw || it.keyword)).slice(0, 60);
    if (!kw || seen.has(kw)) continue;
    seen.add(kw);
    out.push({ kw, at: Number(it && it.at) || Date.now() });
    if (out.length >= MAX_SEARCHES) break;
  }
  return out;
}

export function readPlaylistPage() {
  const raw = readJson(FILE, null);
  if (!raw || typeof raw !== 'object') {
    return { kw: '', cols: {}, opened: null, tracks: null, searches: [], at: 0 };
  }
  return {
    kw: text(raw.kw).slice(0, 60),
    cols: cleanCols(raw.cols),
    opened: cleanOpened(raw.opened),
    tracks: cleanTracks(raw.tracks),
    searches: cleanSearches(raw.searches),
    at: Number(raw.at) || 0,
  };
}

export function savePlaylistPage(patch = {}) {
  const old = readPlaylistPage();
  const has = (k) => Object.prototype.hasOwnProperty.call(patch || {}, k);
  const next = {
    kw: has('kw') ? text(patch.kw).slice(0, 60) : old.kw,
    cols: has('cols') ? cleanCols(patch.cols) : old.cols,
    opened: has('opened') ? cleanOpened(patch.opened) : old.opened,
    tracks: has('tracks') ? cleanTracks(patch.tracks) : old.tracks,
    searches: has('searches') ? cleanSearches(patch.searches) : old.searches.slice(),
    at: Date.now(),
  };
  if (next.kw) {
    next.searches = next.searches.filter((x) => x.kw !== next.kw);
    next.searches.unshift({ kw: next.kw, at: next.at });
    next.searches = next.searches.slice(0, MAX_SEARCHES);
  }
  writeJson(FILE, next);
  return next;
}
