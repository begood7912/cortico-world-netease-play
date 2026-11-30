/**
 * 播放记录的身份校验（0.2.40）。
 *
 * 实测问题：MPV 切歌瞬间会把上一首的 hash 带进下一首的流水，
 * 例如《斑马，斑马》那条记录里的 sid 其实是《永夜》的 hash。
 * 这里只做一件事：发现 hash 属于另一首歌时，不再相信旧的歌手，
 * 按歌名自动找一次正式原唱；结果落缓存，读取/播放时套用。
 *
 * 不直接改 listening.jsonl；修正只发生在本轮显示和下一次播放。
 */
import { getTrack } from './trackdb.js';
import { kugouSearch } from './kugoupanel.js';
import { state, readJson, writeJson } from './store.js';

const FILE = state('identity-fixes.json');
let cache = null;
const pending = new Set();
const attempted = new Set();
const queue = [];
let active = 0;

const str = (v) => String(v == null ? '' : v).trim();
const HASH_RE = /^[0-9A-F]{32}$/i;

function normTitle(s) {
  return str(s).toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[·•:：,，.。!！?？'"“”‘’()（）[\]【】<>《》\-—_/\\|]+/g, '');
}

function baseTitle(s) {
  return str(s).replace(/[（(][^）)]*[）)]/g, '').trim();
}

function cleanTitle(c) {
  const n = normTitle(baseTitle(c && c.name));
  return n.length >= 4 ? n : '';
}

function singerOf(c) {
  return str(c && (c.singer || c.artist));
}

function isBadVersion(c) {
  return /(?:\blive\b|现场|演唱会|dj|remix|伴奏|翻唱|cover|纯音乐|女版|男版|童声|烟嗓|破碎|慢摇|摇摆)/i
    .test(`${c && c.name || ''} ${c && c.album || ''}`);
}

function load() {
  if (cache) return cache;
  const raw = readJson(FILE, null);
  const items = raw && typeof raw === 'object' && raw.items && typeof raw.items === 'object'
    ? raw.items
    : {};
  cache = { version: 1, items };
  return cache;
}

function save() {
  const c = load();
  try { writeJson(FILE, c); } catch { /* 写不进去不影响本轮 */ }
}

function cacheKey(title, hash) {
  return `${normTitle(baseTitle(title))}|${str(hash).toUpperCase()}`;
}

/**
 * 本地曲库里这条 hash 已经记着另一首歌 → 判定为串 ID。
 * 不访问网络，读流水时可以同步调用。
 */
export function identitySuspect(title, hash) {
  const t = normTitle(baseTitle(title));
  const h = str(hash).toUpperCase();
  if (!t || !HASH_RE.test(h)) return false;
  const known = getTrack('kugou', { hash: h });
  if (!known || !str(known.title)) return false;
  return normTitle(baseTitle(known.title)) !== t;
}

/**
 * 读取流水用：suspect 时先套缓存；没缓存就返回空歌手并排一次后台反查。
 * 返回 null 表示这条不用改。
 */
export function applyIdentityFix(title, hash) {
  if (!identitySuspect(title, hash)) return null;
  const key = cacheKey(title, hash);
  const rec = load().items[key];
  if (rec) return { artist: str(rec.artist), clearId: true };
  ensureIdentityFix(title, hash);
  return { artist: '', clearId: true, pending: true };
}

function pickCanonical(list, q) {
  const base = cleanTitle({ name: q });
  if (!base) return '';
  for (const c of list || []) {
    if (!singerOf(c) || isBadVersion(c)) continue;
    const n = cleanTitle(c);
    if (n === base) return singerOf(c);
  }
  return '';
}

async function lookup(title) {
  const q = baseTitle(title);
  let r;
  try {
    r = await kugouSearch(q, { pagesize: 10 });
  } catch {
    return { ok: false };
  }
  if (!r || !r.ok) return { ok: false };
  const list = Array.isArray(r.list) ? r.list : [];
  if (!list.length) return { ok: true, artist: '' };
  return { ok: true, artist: pickCanonical(list, q) };
}

function remember(title, hash, res) {
  const c = load();
  const key = cacheKey(title, hash);
  c.items[key] = {
    title: str(baseTitle(title)),
    hash: str(hash).toUpperCase(),
    artist: str(res && res.artist),
    via: (res && res.via) || '',
    at: new Date().toISOString(),
  };
  save();
}

function pump() {
  while (active < 2 && queue.length) {
    const job = queue.shift();
    active += 1;
    lookup(job.title).then((res) => {
      if (!res || !res.ok) return; // 网络失败不写负缓存，下次还能再试
      remember(job.title, job.hash, { ...res, via: 'identity' });
    }).catch(() => { /* 静默 */ }).finally(() => {
      pending.delete(cacheKey(job.title, job.hash));
      active -= 1;
      void pump();
    });
  }
}

/** 后台排一次；已有结果 / 正在查 / 查过都跳过。 */
export function ensureIdentityFix(title, hash) {
  if (!identitySuspect(title, hash)) return;
  const key = cacheKey(title, hash);
  if (load().items[key] || pending.has(key) || attempted.has(key)) return;
  pending.add(key);
  attempted.add(key);
  queue.push({ title: str(title), hash: str(hash).toUpperCase() });
  void pump();
}

/**
 * 播放前用：suspect 时等这次反查找完，返回修正后的歌手。
 * 返回 null 表示不用改；artist 为空表示没确认出正式原唱。
 */
export async function resolveIdentity(title, hash) {
  if (!identitySuspect(title, hash)) return null;
  const key = cacheKey(title, hash);
  const rec = load().items[key];
  if (rec) return { suspect: true, artist: str(rec.artist), hash: str(hash).toUpperCase() };
  const res = await lookup(title);
  if (!res || !res.ok) return { suspect: true, artist: '', hash: str(hash).toUpperCase() };
  remember(title, hash, { ...res, via: 'identity' });
  return { suspect: true, artist: str(res.artist), hash: str(hash).toUpperCase() };
}
