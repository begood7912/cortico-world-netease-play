/**
 * 歌单页「上次打开/播放的那张歌单」—— AI 热门歌单和手动点歌单共用一份。
 * 只存够还原左栏的字段，不存曲目（曲目每次按 id 重新取）。
 */
import { readJson, state, writeJson } from './store.js';

const FILE = state('playlist-last.json');
const SRCS = new Set(['netease', 'kugou', 'qq', 'qishui']);

function text(v) {
  return String(v == null ? '' : v).trim();
}

function clean(p) {
  if (!p || typeof p !== 'object') return null;
  const src = text(p.src);
  const id = text(p.id || p.playlistId);
  const title = text(p.title || p.playlistTitle);
  if (!SRCS.has(src) || !id || !title) return null;
  return {
    src,
    id,
    title,
    creator: text(p.creator),
    cover: text(p.cover || p.playlistCover),
    count: Number(p.count || p.total) || 0,
    kw: text(p.kw),
    at: Number(p.at) || Date.now(),
  };
}

export function readLastPlaylist() {
  return clean(readJson(FILE, null));
}

export function rememberPlaylist(p) {
  const rec = clean(p);
  if (!rec) return readLastPlaylist();
  writeJson(FILE, rec);
  return rec;
}
