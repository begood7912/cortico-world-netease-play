/**
 * 歌手头像（4.0.2，用户口径 2026-12-06）。
 *
 * 用户口径原话：
 *   「歌手取到以后就是记录一，永久确定不再刷新；以后也没必要再看新图。
 *     只取一次。来源哪端的歌先进来，就去哪端取这个歌手的图片；
 *     取下来以后做记录『已经有图』，以后直接本地读取，不再重新取。」
 *
 * 所以这里的规矩是**一次定终身**：
 *   1. data/artist-covers.json 记 { 歌手名: { url, via, at } }；拿到就永不更新；
 *   2. 取不到（那端没接口/网络不通）记 { miss: 1 }，以后**不再联网重试**，
 *      前端显示首字色块，不给它反复打接口的机会；
 *   3. 图本身复用封面缓存（covers.js：同一 URL 落到「下载目录/封面」，一次落盘永久读盘）。
 *
 * 各端能力（2026-12-06 实测）：
 *   - 网易云：cloudsearch type=100 → artists[].picUrl  ✅
 *   - QQ   ：搜歌老接口 → singer[].mid → y.gtimg.cn/music/photo_new/T001R300x300M000<mid>.jpg  ✅
 *   - 酷狗 ：歌手搜索/歌手页都取不到头像（接口 404 / 页面 JS 渲染）→ 该端落到后两家兜底
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from './store.js';
import { coverDataUrl } from './covers.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const IDX_FILE = () => join(DATA_DIR, 'artist-covers.json');

let idx = null;
function load() {
  if (idx) return idx;
  try {
    const j = JSON.parse(readFileSync(IDX_FILE(), 'utf8'));
    idx = (j && typeof j === 'object') ? j : {};
  } catch { idx = {}; }
  return idx;
}
function save() {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(IDX_FILE(), JSON.stringify(idx || {}, null, 1), 'utf8');
  } catch { /* 落盘失败不影响本次显示 */ }
}

const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
const nameOfPerson = (s) => String(s || '').split(/[\/、,;&]/)[0].trim();

/** 在候选里挑名字对得上的那个：完全相同优先，其次互相包含。 */
function pickByName(want, list, nameOf) {
  const w = norm(nameOfPerson(want));
  if (!w) return null;
  const exact = list.find((x) => norm(nameOf(x)) === w);
  if (exact) return exact;
  return list.find((x) => {
    const n = norm(nameOf(x));
    return n && (n.includes(w) || w.includes(n));
  }) || null;
}

/* ---------------- 各端：歌手名 → 头像地址 ---------------- */

async function neteasePic(name) {
  const r = await fetch('https://music.163.com/api/cloudsearch/pc', {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      Referer: 'https://music.163.com/',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: `s=${encodeURIComponent(name)}&type=100&offset=0&limit=5`,
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) return null;
  const j = await r.json();
  const list = (j && j.result && j.result.artists) || [];
  const hit = pickByName(name, list, (x) => x && x.name);
  const url = String((hit && hit.picUrl) || '');
  return /^https?:\/\//i.test(url) ? { url, via: 'netease' } : null;
}

async function qqPic(name) {
  /* 2026-12-14：老的美女身口 `c.y.qq.com/soso/search_for_qq_cp` 整条 500，改走 musicu 的
     SearchCgiService 匿名 GET（search_type=1 搜歌手），拿 singerMid 拼头像直链。 */
  const payload = {
    comm: { ct: 11, cv: '1003006', v: '1003006', format: 'json' },
    req_1: {
      module: 'music.search.SearchCgiService',
      method: 'DoSearchForQQMusicDesktop',
      param: { query: name, num_per_page: 5, page_num: 1, search_type: 1 },
    },
  };
  const singersOf = (j) => (j && j.req_1 && j.req_1.data && j.req_1.data.body && j.req_1.data.body.singer && j.req_1.data.body.singer.list) || [];
  let list = [];
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const r = await fetch(`https://u.y.qq.com/cgi-bin/musicu.fcg?format=json&data=${encodeURIComponent(JSON.stringify(payload))}`, {
        headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' },
        signal: AbortSignal.timeout(9000),
      });
      if (!r.ok) return null;
      list = singersOf(await r.json());
    } catch { list = []; }
    if (list.length) break;
    await sleep(300 * attempt);
  }
  const hit = pickByName(name, list, (x) => x && (x.singerName || x.name));
  const pic = String((hit && hit.singerPic) || '').replace(/^http:/, 'https:');
  if (/^https:\/\//i.test(pic)) return { url: pic, via: 'qq' };
  const mid = String((hit && (hit.singerMID || hit.mid || hit.singerMid)) || '');
  if (/^[0-9A-Za-z]{8,}$/.test(mid)) {
    return { url: `https://y.gtimg.cn/music/photo_new/T001R300x300M000${mid}.jpg`, via: 'qq' };
  }
  return null;
}

/* 酷狗那端目前没有可用的歌手头像接口（实测 2026-12-06：歌手搜索 404、歌手页 JS 渲染），
   所以酷狗记录的歌手由后两家兜底。留着这个函数位，将来酷狗开了接口直接填。 */
async function kugouPic() {
  return null;
}

const SOURCES = { netease: neteasePic, qq: qqPic, kugou: kugouPic };
/* 「哪端先记录就先问哪端」——记录端排在第一位，其余两家按稳定顺序兜底，
   保证一个歌手最多问三次就定终身。 */
function orderOf(src) {
  const s = String(src || '').toLowerCase();
  const order = [];
  if (SOURCES[s]) order.push(s);
  for (const k of ['netease', 'qq', 'kugou']) if (k !== s && SOURCES[k]) order.push(k);
  return order;
}

/* ---------------- 对外 ---------------- */

/** 这条歌手记录在索引里的样子（没有返回 null）。 */
export function artistCoverRec(name) {
  const k = String(name || '').trim();
  if (!k) return null;
  const m = load();
  return m[k] || null;
}

/** 「已经定过了」：有图或有 miss 记录，前端/后端都不该再问。 */
export function artistCoverKnown(name) {
  const rec = artistCoverRec(name);
  return Boolean(rec && (rec.url || rec.miss));
}

/**
 * 批量给歌手取头像。items: [{ name, src }]
 *   - 已定过的直接返回（有图就走本地读盘，没有就空着，不再联网）；
 *   - 没定过的按「记录端 → 网易云 → QQ」依次试，谁先给图就用谁；
 *   - 全部没给图 → 记 miss，永久不再试。
 * 返回 { map: { 歌手名: dataUrl }, rec: { 歌手名: {url,via,miss} } }
 */
export async function artistCoverLookup(cfg = {}, items = [], { limit = 8 } = {}) {
  const map = {};
  const rec = {};
  const list = [];
  const seen = new Set();
  for (const it of items) {
    const name = String((it && it.name) || '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    list.push({ name, src: String((it && it.src) || '') });
    if (list.length >= limit) break;
  }

  const m = load();
  let firstNet = true;
  for (const { name, src } of list) {
    const had = m[name];
    if (had && had.url) {
      rec[name] = { url: had.url, via: had.via || '' };
      const d = await coverDataUrl(cfg, had.url);
      if (d) map[name] = d;
      continue;
    }
    if (had && had.miss) { rec[name] = { miss: 1 }; continue; }

    let got = null;
    for (const s of orderOf(src)) {
      try {
        if (!firstNet) await sleep(400);   // 同一个人连问三端也别打太急
        firstNet = false;
        got = await SOURCES[s](name);
      } catch { got = null; }
      if (got && got.url) break;
    }
    if (got && got.url) {
      m[name] = { url: got.url, via: got.via, at: new Date().toISOString() };
      save();
      rec[name] = { url: got.url, via: got.via };
      const d = await coverDataUrl(cfg, got.url);
      if (d) map[name] = d;
    } else {
      m[name] = { miss: 1, at: new Date().toISOString() };
      save();
      rec[name] = { miss: 1 };
    }
  }
  return { map, rec };
}
