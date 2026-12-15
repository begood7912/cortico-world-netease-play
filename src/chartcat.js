/**
 * 4.0.23：榜单目录（实时版）。
 *
 * 参照 go-music-dl（/home/user/gmdl/music-lib）的做法，三家的榜单目录都是现取的：
 *   · 网易云  POST https://music.163.com/api/toplist
 *   · 酷狗    http://mobilecdn.kugou.com/api/v3/rank/list
 *   · QQ      https://u.y.qq.com/cgi-bin/musicu.fcg  (musicToplist.ToplistInfoServer/GetAll)
 * 每条带封面 / 更新周期 / 曲目数 / 播放量，界面就按这个显示（跟它一致）。
 *
 * 现取失败时退回 charts.js / kugoucharts.js / qqcharts.js 里的静态目录，不至于空着。
 * 落盘 data/chartcat.json，TTL 6 小时；点「刷新」可带 force 跳过缓存。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { DATA_DIR } from './store.js';
import { chartOptions } from './charts.js';
import { kugouChartOptions } from './kugoucharts.js';
import { qqChartOptions } from './qqcharts.js';
import { QISHUI_CHARTS, qishuiChartOptions } from './qishui.js';
import { warmCatCovers } from './chartcovers.js';

const FILE = join(DATA_DIR, 'chartcat.json');
const TTL_MS = 6 * 60 * 60 * 1000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36';

const SOURCE_LABEL = { netease: '网易云', kugou: '酷狗', qq: 'QQ 音乐', qishui: '汽水音乐' };

let mem = null;

const readCache = () => {
  if (mem) return mem;
  try {
    const j = JSON.parse(readFileSync(FILE, 'utf8'));
    if (j && j.sources) mem = j;
  } catch { /* 没缓存就现取 */ }
  return mem;
};

const writeCache = (data) => {
  mem = data;
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(FILE, JSON.stringify(data), 'utf8');
  } catch { /* 落盘失败不影响本次返回 */ }
};

const toInt = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};

const httpsify = (u) => {
  const s = String(u || '').trim();
  if (!s) return '';
  return s.startsWith('http://') ? `https://${s.slice(7)}` : s;
};

const firstUrl = (...urls) => {
  for (const raw of urls) {
    const s = httpsify(raw);
    if (s) return s;
  }
  return '';
};

const cleanText = (s) => String(s || '')
  .replace(/<br\s*\/?>/gi, ' ')
  .replace(/<[^>]+>/g, '')
  .replace(/\s+/g, ' ')
  .trim();

/* ---------------- 网易云 ---------------- */
async function neteaseCatalog() {
  const r = await fetch('https://music.163.com/api/toplist', {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      Referer: 'https://music.163.com/',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: '',
  });
  if (!r.ok) throw new Error(`netease HTTP ${r.status}`);
  const j = await r.json();
  if (Number(j && j.code) !== 200) throw new Error(`netease code ${j && j.code}`);
  const list = (j && Array.isArray(j.list)) ? j.list : [];
  const items = [];
  for (const it of list) {
    const id = String(it && it.id || '').trim();
    const name = cleanText(it && it.name);
    if (!id || !name) continue;
    items.push({
      id,
      name,
      cover: httpsify(it && it.coverImgUrl),
      freq: cleanText(it && it.updateFrequency),
      count: toInt(it && it.trackCount),
      play: toInt(it && it.playCount),
      group: '官方榜',
    });
  }
  return items;
}

/* ---------------- 酷狗 ---------------- */
const KG_GROUP = { 1: '热门榜', 2: '地区榜', 3: '特色榜', 4: '全球榜', 5: '曲风榜' };

async function kugouCatalog() {
  const qs = new URLSearchParams({
    version: '9108', plat: '0', showtype: '2', parentid: '0', apiver: '2',
    area_code: '1', withsong: '1', with_res_tag: '0', page: '1', pagesize: '100',
  });
  const r = await fetch(`http://mobilecdn.kugou.com/api/v3/rank/list?${qs}`, {
    headers: { 'User-Agent': MOBILE_UA, Referer: 'http://m.kugou.com/' },
  });
  if (!r.ok) throw new Error(`kugou HTTP ${r.status}`);
  const j = await r.json();
  if (Number(j && j.status) !== 1 || Number(j && j.errcode) !== 0) throw new Error(`kugou ${j && j.error}`);
  const info = (j && j.data && Array.isArray(j.data.info)) ? j.data.info : [];
  const items = [];
  for (const it of info) {
    const id = String(it && it.rankid || '').trim();
    const name = cleanText(it && it.rankname);
    if (!id || !name) continue;
    items.push({
      id,
      name,
      cover: firstUrl(it.imgurl, it.img_9, it.album_img_9, it.img_cover).replace('{size}', '400'),
      freq: cleanText(it.update_frequency),
      count: toInt(it && it.extra && it.extra.resp && it.extra.resp.all_total),
      play: toInt(it && it.play_times),
      group: KG_GROUP[Number(it.classify)] || '其他',
    });
  }
  return items;
}

/* ---------------- QQ 音乐 ---------------- */
async function qqCatalog() {
  const payload = {
    comm: {
      cv: 4747474, ct: 24, format: 'json', inCharset: 'utf-8', outCharset: 'utf-8',
      notice: 0, platform: 'yqq.json', needNewCode: 1, uin: '0',
      g_tk_new_20200303: 5381, g_tk: 5381,
    },
    topList: { module: 'musicToplist.ToplistInfoServer', method: 'GetAll', param: {} },
  };
  const url = `https://u.y.qq.com/cgi-bin/musicu.fcg?format=json&data=${encodeURIComponent(JSON.stringify(payload))}`;
  const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' } });
  if (!r.ok) throw new Error(`qq HTTP ${r.status}`);
  const j = await r.json();
  const tl = j && j.topList;
  if (Number(j && j.code) !== 0 || Number(tl && tl.code) !== 0) throw new Error('qq code');
  const groups = (tl && tl.data && Array.isArray(tl.data.group)) ? tl.data.group : [];
  const items = [];
  for (const g of groups) {
    for (const it of (g && Array.isArray(g.toplist) ? g.toplist : [])) {
      const id = String(it && it.topId || '').trim();
      const name = cleanText(it && it.title);
      if (!id || !name) continue;
      if (Number(it.recType) === 10010) continue;      // MV 榜没有歌曲 mid，跳过（照 gmdl）
      items.push({
        id,
        name,
        cover: firstUrl(it.frontPicUrl, it.mbFrontPicUrl, it.headPicUrl, it.mbHeadPicUrl, it.musichallPicUrl),
        freq: cleanText(it.updateTips),
        count: toInt(it.totalNum),
        play: toInt(it.listenNum),
        group: cleanText(g.groupName) || '榜单',
      });
    }
  }
  return items;
}

/* ---------------- 静态兜底 ---------------- */
const FALLBACK = {
  netease: () => chartOptions(),
  kugou: () => kugouChartOptions(),
  qq: () => qqChartOptions(),
  qishui: () => qishuiChartOptions(),
};

const fallbackGroups = (key) => {
  try {
    const groups = FALLBACK[key]() || [];
    return groups.map((g) => ({
      key: String(g.key || g.label || ''),
      label: String(g.label || g.key || ''),
      items: (g.items || []).map((it) => ({
        id: String(it.value || ''), name: String(it.label || ''), cover: '', freq: '', count: 0, play: 0,
      })),
    }));
  } catch { return []; }
};

/* 4.0.23（用户口径 2026-12-09）：每个音源的「主力榜」排到目录第一位 ——
   网易云热歌榜、QQ 热歌榜、酷狗 TOP500。前端默认就选中这一张。 */
const PIN_FIRST = { netease: '3778678', kugou: '8888', qq: '26', qishui: '7036274230471712007' };

/** 汽水没有目录接口：4 个官方榜直接按静态表出（当期/周更写在 freq）。 */
function qishuiCatalog() {
  return QISHUI_CHARTS.map((c, i) => ({
    id: c.id,
    name: c.name,
    cover: '',
    freq: c.period === 'daily' ? '每日更新' : '每周更新',
    count: 50,
    play: 0,
    group: i === 0 ? '官方榜' : '官方榜',
  }));
}

/** 把主力榜从它所在分组里拎出来，插到第一个分组的最前面（全目录第一行） */
const pinFirst = (key, groups) => {
  const want = String(PIN_FIRST[key] || '');
  if (!want || !Array.isArray(groups) || !groups.length) return groups;
  let gi = -1;
  let ii = -1;
  for (let g = 0; g < groups.length; g += 1) {
    const items = (groups[g] && groups[g].items) || [];
    const idx = items.findIndex((it) => String(it && it.id) === want);
    if (idx >= 0) { gi = g; ii = idx; break; }
  }
  if (gi < 0) return groups;
  if (gi === 0 && ii === 0) return groups;
  const moved = groups[gi].items.splice(ii, 1)[0];
  if (groups[gi].items.length === 0 && gi !== 0) groups.splice(gi, 1);
  groups[0].items.unshift(moved);
  return groups;
};

const groupOf = (items) => {
  const map = new Map();
  for (const it of items) {
    const g = it.group || '榜单';
    if (!map.has(g)) map.set(g, []);
    map.get(g).push({ id: it.id, name: it.name, cover: it.cover, freq: it.freq, count: it.count, play: it.play });
  }
  return [...map.entries()].map(([label, arr]) => ({ key: label, label, items: arr }));
};

/**
 * 4.0.23（用户口径 2026-12-09）：同步读**盘上已有**的榜单目录，不发任何网络请求。
 * 播放器卡的「从哪几个榜里挑歌」用它 —— 跟排行榜页共用同一份目录（149 个榜、主力榜置顶），
 * 目录过期也不现取，等每小时快照那轮或排行榜页打开时再刷。
 */
export function chartCatalogCached() {
  const c = readCache();
  const out = [];
  for (const key of ['netease', 'kugou', 'qq', 'qishui']) {
    const one = c && c.sources && c.sources[key];
    out.push({
      key,
      at: Number((c && c.at) || 0),
      groups: pinFirst(key, (one && one.groups && one.groups.length) ? one.groups : fallbackGroups(key)),
    });
  }
  return out;
}

/**
 * 取三家的榜单目录（带封面 / 更新周期 / 曲目数）。force=true 跳过缓存。
 * 单家失败只让那家退回静态目录，不影响其他两家。
 */
export async function chartCatalogLive({ force = false } = {}) {
  const c = readCache();
  const now = Date.now();
  if (!force && c && now - Number(c.at || 0) < TTL_MS) {
    const out = [];
    for (const key of ['netease', 'kugou', 'qq', 'qishui']) {
      const one = c.sources && c.sources[key];
      out.push({
        key,
        label: SOURCE_LABEL[key],
        live: Boolean(one && one.live),
        groups: pinFirst(key, (one && one.groups && one.groups.length) ? one.groups : fallbackGroups(key)),
      });
    }
    /* 榜封面存本地：目录已经在手，后台顺手把没存过的补一遍（不阻塞返回） */
    const cat0 = { at: Number(c.at || 0), sources: out };
    void warmCatCovers(cat0);
    return cat0;
  }

  const fetchers = { netease: neteaseCatalog, kugou: kugouCatalog, qq: qqCatalog, qishui: qishuiCatalog };
  const results = await Promise.all(Object.entries(fetchers).map(async ([key, fn]) => {
    try {
      const items = await fn();
      if (!items.length) throw new Error('空目录');
      return [key, { live: true, groups: groupOf(items), error: '' }];
    } catch (e) {
      return [key, { live: false, groups: fallbackGroups(key), error: String((e && e.message) || e) }];
    }
  }));

  const sources = {};
  for (const [key, v] of results) sources[key] = v;
  const data = { at: now, sources };
  writeCache(data);

  const out = {
    at: now,
    sources: ['netease', 'kugou', 'qq', 'qishui'].map((key) => ({
      key,
      label: SOURCE_LABEL[key],
      live: sources[key].live,
      error: sources[key].error,
      groups: pinFirst(key, sources[key].groups),
    })),
  };
  /* 刚取到新目录：后台把 149 张榜封面挨个存到本地（已经存过的跳过） */
  void warmCatCovers(out);
  return out;
}

