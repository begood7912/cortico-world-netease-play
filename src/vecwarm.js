/**
 * 4.0.27（用户口径 2026-12-12）：把「盘上已有的全部榜单」一次向量化，以及
 * 「以后每轮拉完榜要不要对所有新歌自动补向量」的开关。
 *
 * 默认口径不变：每轮取完勾选的那几个榜，只对**差额**（`chart.js` 的 addedSongs）算向量。
 * 点了播放器卡里的「全部向量化」之后，`vecAutoAll` 记成 true，
 * 每小时 `snapshotAllCharts()` 跑完就按**全部快照**比一遍差额，缺什么补什么。
 *
 * 为什么做成后台任务 + 进度：整库约 8000 首，实测 1.4 分钟（bge-m3 ≈10ms/条），
 * 直接阻塞面板会卡死，所以按 500 首一批跑，每批写一次进度，面板读进度显示。
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, readJson, writeJson } from './store.js';
import { warmVectors, vecStats, VEC_FILE } from './vecstore.js';
import { hasEmbed } from './ollama.js';

const SNAP_DIR = join(DATA_DIR, 'chartsnap');
const STATE_FILE = join(DATA_DIR, 'vecwarm.json');
/** 一批多少首：500 首 ≈ 5 秒，进度条每 5 秒动一次，不至于让人以为卡住。 */
const CHUNK = 500;

let job = null;

/** 读盘上所有快照，拼成 playspec 认识的歌（名/歌手 + 各家自己的键）。 */
export function collectSnapSongs() {
  const songs = [];
  const dirs = ['netease', 'kugou', 'qq'];
  for (const src of dirs) {
    let files = [];
    try { files = readdirSync(join(SNAP_DIR, src)); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      let j = null;
      try { j = JSON.parse(readFileSync(join(SNAP_DIR, src, f), 'utf8')); } catch { continue; }
      const items = (j && Array.isArray(j.items)) ? j.items : [];
      for (const it of items) {
        const name = String(it.n || it.name || '').trim();
        if (!name) continue;
        const artist = String(it.a || it.singer || '');
        const x = it.x || {};
        if (src === 'netease') {
          songs.push({ name, artist, source: 'netease', id: String(it.i || '') });
        } else if (src === 'kugou') {
          songs.push({
            name, artist, source: 'kugou',
            id: String(x.mid || it.i || ''),
            mixSongId: String(x.mid || it.i || ''),
            hash: String(x.h || ''),
            albumId: String(x.aid || ''),
          });
        } else {
          songs.push({
            name, artist, source: 'qq',
            id: String(x.sm || it.i || ''),
            songmid: String(x.sm || it.i || ''),
            mediaMid: String(x.mm || ''),
            songid: String(x.sid || ''),
          });
        }
      }
    }
  }
  return songs;
}

/** 轻量状态（给面板每一帧读）：不解析 44MB 的向量库，只用文件大小 + 上次任务的汇总。 */
export function vecWarmStatus(cfg) {
  const st = readJson(STATE_FILE) || {};
  let bytes = 0;
  try { bytes = existsSync(VEC_FILE) ? statSync(VEC_FILE).size : 0; } catch { bytes = 0; }
  const running = Boolean(job && job.running);
  return {
    auto: Boolean(cfg && cfg.vecAutoAll === true),
    running,
    at: Number(running ? job.at : st.at) || 0,
    total: Number(running ? job.total : st.total) || 0,
    done: Number(running ? job.done : st.total) || 0,
    added: Number(running ? job.added : st.added) || 0,
    hit: Number(running ? job.hit : st.hit) || 0,
    ms: Number(running ? 0 : st.ms) || 0,
    error: String((running ? job.error : st.error) || ''),
    items: Number(st.items) || 0,
    mb: Math.round((bytes / 1048576) * 10) / 10,
  };
}

/** 起一轮全量向量化（已经在跑就返回当前进度，不重复起）。 */
export function startWarmAll(cfg) {
  if (job && job.running) return vecWarmStatus(cfg);
  /* 4.0.29：没向量模型就别起任务 —— 点了按钮也只会跑一圈全 404。 */
  if (!hasEmbed(cfg)) return { ...vecWarmStatus(cfg), error: 'no-embed' };
  const songs = collectSnapSongs();
  job = {
    at: Date.now(), running: true, total: songs.length, done: 0,
    added: 0, hit: 0, ms: 0, error: '',
  };
  const t0 = Date.now();
  (async () => {
    for (let i = 0; i < songs.length; i += CHUNK) {
      const part = songs.slice(i, i + CHUNK);
      try {
        const r = await warmVectors(cfg, part);
        if (r && r.n > 0) job.added += r.n;
        job.hit += Number(r && r.hit) || 0;
      } catch (e) {
        job.error = String((e && e.message) || e);
      }
      job.done = Math.min(songs.length, i + part.length);
      try { writeJson(STATE_FILE, { ...job, running: false }); } catch { /* 写不了进度不影响跑 */ }
    }
    job.running = false;
    job.ms = Date.now() - t0;
    try {
      const s = await vecStats(cfg);
      job.items = Number(s && s.items) || 0;
    } catch { /* 数不出来就沿用上次的条数 */ }
    try { writeJson(STATE_FILE, { ...job }); } catch { /* 同上 */ }
  })().catch(() => { if (job) { job.running = false; job.error = 'warm-failed'; } });
  return vecWarmStatus(cfg);
}

/**
 * 每轮全量取榜之后调一次：只有 `vecAutoAll` 开着才补。
 * 没开就是老口径 —— 只补勾选那几个榜的差额（`chart.js` 里那条）。
 */
export function autoWarmAfterSync(cfg) {
  if (!cfg || cfg.vecAutoAll !== true) return null;
  /* 4.0.29：没向量模型就一次都不跑 —— 开关开着也只是白空转（每首都会 404/报错）。 */
  if (!hasEmbed(cfg)) return null;
  return startWarmAll(cfg);
}

/** 把「以后新增自动全部向量」这个选择存进配置。 */
export function setAutoAll(ctx, cfg, on) {
  const patch = { vecAutoAll: Boolean(on) };
  const p = ctx && typeof ctx.persist === 'function' ? ctx.persist : null;
  if (p) p(patch);
  Object.assign(cfg || {}, patch);
  return patch;
}
