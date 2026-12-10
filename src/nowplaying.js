/**
 * 读「现在在放什么」：起一次 py\nowplaying.ps1，拿一行 JSON。
 *
 * 两路合并的结果（SMTC 管状态、窗口标题管曲目）都在脚本里做完了，这里只负责
 * 起进程、解析、缓存。缓存是因为面板每 5 秒刷一次，而一次 PowerShell 启动要 0.6 秒，
 * 不缓存会把 CPU 白烧掉。
 */
import { runProc, parseLastJson, logParseFail, msgOf, profileOf } from './proc.js';
import { titles } from './audioout.js';

/** 窗口标题「歌名 - 歌手」→ { title, artist }。歌名里本身可能带 " - "，所以从右边切。 */
function splitTitle(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const i = s.lastIndexOf(' - ');
  if (i <= 0) return null;
  const title = s.slice(0, i).trim();
  const artist = s.slice(i + 3).trim();
  if (!title) return null;
  return { title, artist };
}

/** 播放器进程 → 我们在别处用的 source 口径。认不出就返回空串（调用方按原逻辑处理）。 */
function sourceOfProc(proc) {
  const p = String(proc || '').toLowerCase();
  if (p.includes('cloudmusic')) return 'netease';
  if (p.includes('kugou')) return 'kugou';
  if (p.includes('qqmusic')) return 'qq';
  return '';
}

/** 缓存有效期。面板 5 秒刷一次，这里 8 秒——同一个数据不会重复起进程。 */
const TTL_MS = 8000;
const TIMEOUT_MS = profileOf('nowplaying').timeout;

let cached = null; // { at, data }
let inflight = null;

function empty(msg) {
  return { ok: false, playing: false, app: '', title: '', artist: '', source: 'none', error: msg, at: Date.now() };
}

/** 同步拿上一次结果，给不需要新数据的地方用（例如先渲染再刷新）。 */
export function cachedNow() {
  return cached ? cached.data : null;
}

/** 读当前曲目。并发调用会合并成一次。 */
export async function readNow({ fresh = false } = {}) {
  if (!fresh && cached && Date.now() - cached.at < TTL_MS) return cached.data;
  if (inflight) return inflight;
  inflight = run();
  try {
    return await inflight;
  } finally {
    inflight = null;
  }
}

/** 探针：外壳（15 秒 / PowerShell / 末行 JSON）在 proc.js 的 `netease.nowplaying`。
 *  这里的契约很特别 —— **超时不算错，返回空状态**，否则面板会闪红。 */
async function run() {
  const msg = msgOf('nowplaying');
  const r = await runProc('nowplaying');

  let data;
  if (r.spawnError) data = empty(String(r.spawnError));
  else if (r.timedOut) data = empty(msg.timeout);
  else {
    data = parseLastJson(r.out);
    if (!data) {
      logParseFail('netease.nowplaying', r);
      data = empty(msg.parse);
    } else {
      data.at = Date.now();
    }
  }
  /* 2026-12-10：PowerShell 那条只给了状态、曲目空着（切歌间隙最常见），
     补一手 exe 的 title 模式（25ms，不额外起进程之外的东西）——
     只填空字段，其余一律保留脚本的判断，不改变「在不在放」的口径。 */
  if (data && data.ok === true && !String(data.title || '').trim()) {
    try {
      const list = (await titles() || []).map((t) => ({ ...t, ...(splitTitle(t.title) || {}) }));
      const one = list.find((t) => t.title && data.app && t.proc === data.app) || list.find((t) => t.title);
      if (one) {
        data.title = one.title;
        data.artist = one.artist || '';
        if (!data.app) data.app = one.proc;
        if (!data.source || data.source === 'none') data.source = sourceOfProc(one.proc) || data.source;
        data.via = 'exe-title';
        data.at = Date.now();
      }
    } catch { /* 补不上就按脚本给的原样走 */ }
  }
  cached = { at: Date.now(), data };
  return data;
}
