/**
 * 0.2.62：这首歌「在另一个音源里放得动」的记录。
 *
 * 现场：《雪霁天光》在酷狗是付费数字专辑（会员也拿不到链），但网易云有 320k 直链（实测 158ms）。
 * 用户口径：**换源就换 MPV，不要等客户端**；数据库里记过的歌直接用，不用每次重搜。
 *
 * 所以这里只干两件很窄的事：
 *   1. `altFromRecords(kind, title, artist)` —— 只查本地记录（不联网），拿到就秒回；
 *   2. `rememberAlt / rememberBad` —— 把「哪一源不可播、另一源用哪个 id」落盘，
 *      下次同一首歌不再重复试、不再重复搜。
 *
 * 文件：`data\song-notes.json`
 *   { "alt": { "kugou|雪霁天光|世界之外": { kind:'netease', id:'3462123090', at } },
 *     "bad": { "kugou|雪霁天光|世界之外": { state:'paid', at } } }
 */
import { join } from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { DATA_DIR, ensureDir, songKey } from './store.js';

export const NOTES_FILE = process.env.NCM_SONG_NOTES_FILE || join(DATA_DIR, 'song-notes.json');

/** 另一源不可播的结论最多记 30 天，过期重试（会员/上架状态会变）。 */
export const BAD_TTL_MS = 30 * 24 * 60 * 60 * 1000;

let cache = null;

function empty() {
  return { alt: {}, bad: {} };
}

function load() {
  if (cache) return cache;
  try {
    if (existsSync(NOTES_FILE)) {
      const j = JSON.parse(readFileSync(NOTES_FILE, 'utf8'));
      cache = {
        alt: (j && j.alt && typeof j.alt === 'object') ? j.alt : {},
        bad: (j && j.bad && typeof j.bad === 'object') ? j.bad : {},
      };
      return cache;
    }
  } catch { /* 文件坏了就当空的，不要让点歌失败 */ }
  cache = empty();
  return cache;
}

function save() {
  try {
    ensureDir(DATA_DIR);
    writeFileSync(NOTES_FILE, JSON.stringify(load(), null, 1), 'utf8');
    return true;
  } catch {
    return false;
  }
}

const keyOf = (kind, title, artist) => `${String(kind || '').toLowerCase()}|${songKey(title, artist)}`;

/** 只读本地记录：这条歌在另一源里有没有可用 id。没有就返回 null，绝不联网。 */
export function altFromRecords(kind, title, artist) {
  const k = String(kind || '').toLowerCase();
  if (!title || (k !== 'kugou' && k !== 'netease')) return null;
  const rec = load().alt[keyOf(k, title, artist)];
  if (!rec) return null;
  if (!rec.id && !rec.hash) return null;
  return { ...rec };
}

/** 记下「这首在另一源里能放」。id/hash 至少有一个。 */
export function rememberAlt(kind, title, artist, alt = {}) {
  const k = String(kind || '').toLowerCase();
  const id = String(alt.id || '').trim();
  const hash = String(alt.hash || '').trim();
  if (!title || !id && !hash) return false;
  const m = load();
  m.alt[keyOf(k, title, artist)] = {
    kind: String(alt.kind || (k === 'kugou' ? 'netease' : 'kugou')).toLowerCase(),
    id,
    hash,
    albumId: String(alt.albumId || ''),
    mixSongId: String(alt.mixSongId || ''),
    title: String(alt.title || title),
    artist: String(alt.artist || artist),
    /* 0.2.64：另一个源这首要不要会员/付费。0 = 免费（或没问出来）。
       只用于提示里那句「两边都要会员 / 那边免费」，不影响跨不跨。 */
    fee: Number(alt.fee) || 0,
    at: Date.now(),
    /* 0.2.63：这条记录「上次确认真的能放」是什么时候。
       写记录的时机只有两种 —— 刚验活通过、刚真放成功，所以默认就是现在。 */
    okAt: Number(alt.okAt) || Date.now(),
  };
  return save();
}

/** 记下「这一源放不了这首」，原因用状态机里那套（paid / unavailable / need-vip）。 */
export function rememberBad(kind, title, artist, state) {
  const k = String(kind || '').toLowerCase();
  if (!title || !state) return false;
  const m = load();
  m.bad[keyOf(k, title, artist)] = { state: String(state), at: Date.now() };
  return save();
}

/**
 * 0.2.63：删掉「这一源放不了 → 用另一源这个 id」的记录。
 * 记录是死的，歌会下架、会变成付费；验活不过就必须清掉，否则每次都推同一个放不了的源。
 */
export function forgetAlt(kind, title, artist) {
  const k = String(kind || '').toLowerCase();
  if (!title || (k !== 'kugou' && k !== 'netease')) return false;
  const m = load();
  const key = keyOf(k, title, artist);
  if (!m.alt[key]) return false;
  delete m.alt[key];
  return save();
}

/** 查这条歌在这一源上是不是已知放不了（30 天内）。给面板/密集重试用。 */
export function badOf(kind, title, artist) {
  const rec = load().bad[keyOf(kind, title, artist)];
  if (!rec) return null;
  if (Date.now() - (Number(rec.at) || 0) > BAD_TTL_MS) return null;
  return { ...rec };
}

/** 验活通过了 → 把「这一源放不了」的旧结论清掉，别让过期坏消息一直拦着。 */
export function forgetBad(kind, title, artist) {
  const k = String(kind || '').toLowerCase();
  if (!title) return false;
  const m = load();
  const key = keyOf(k, title, artist);
  if (!m.bad[key]) return false;
  delete m.bad[key];
  return save();
}

/** 换源按钮上写什么：说清去哪个源，不说技术名词。 */
export function altLabel(alt = {}) {
  const kind = String(alt.kind || '').toLowerCase();
  const name = kind === 'netease' ? '网易云' : kind === 'kugou' ? '酷狗' : '另一源';
  return `换${name}放`;
}

/** 清空（测试用）。 */
export function _resetSongAlts() {
  cache = empty();
  save();
}
