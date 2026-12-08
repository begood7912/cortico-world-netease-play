/**
 * 本地优先（#77，用户口径 2026-12-08）：
 *   「本地有的歌曲 直接取本地播放 不看源 只是 MPV 模式」
 *
 * 只干两件事：
 *   ① 把下载目录（设置里的 `dlDir`，默认 D:\陪听MP3）里的音频文件扫成一张「歌手 - 歌名」索引；
 *   ② 按歌名 + 歌手找一条能对上本地文件。
 *
 * 找不到合适的就返回 null，调用方照旧走远端取链 —— 这里绝不猜、也不放宽到「歌名相同就算」。
 * 索引缓存 15 秒，目录一改立刻生效；文件本身就不存在时由调用方兜底（mpv 不收会报失败）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { dlDirOf } from './download.js';

const AUDIO_EXT = new Set(['.mp3', '.flac', '.m4a', '.aac', '.wav', '.ogg', '.opus', '.wma']);
const TTL_MS = 15000;

let cache = { dir: '', at: 0, files: [] };

/** 判断一个播放地址是不是本机文件（盘符路径 / UNC 共享路径都算）。 */
export function isLocalPath(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return false;
  if (/^[A-Za-z]:[\\/]/.test(s)) return true;
  if (s.startsWith('\\\\')) return true;
  return false;
}

/** 归一：全半角统一、小写，去掉空格和标点 —— 只留字母数字和汉字用于比对。 */
function normKey(v) {
  return String(v == null ? '' : v)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\-_·・.,，。！!？?：:'"“”‘’()（）\[\]【】<>《》/&+~～|\\]/g, '');
}

/** 「歌手 - 歌名.mp3」拆成两段；带「(2)(3)」副本编号的先去掉。 */
function splitName(base) {
  const s = String(base || '').replace(/\s*[(（]\d+[)）]\s*$/, '').trim();
  const m = s.match(/^(.+?)\s*-\s*(.+)$/);
  if (m) return { artist: m[1].trim(), title: m[2].trim() };
  return { artist: '', title: s };
}

/** 扫下载目录（带缓存）。返回 [{ file, title, artist, t, a, size }]。 */
export function scanLocal(cfg, { force = false } = {}) {
  let dir = '';
  try { dir = dlDirOf(cfg); } catch { dir = ''; }
  if (!dir) return [];
  if (!force && cache.dir === dir && Date.now() - cache.at < TTL_MS) return cache.files;

  const files = [];
  try {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!d.isFile()) continue;
      const ext = path.extname(d.name).toLowerCase();
      if (!AUDIO_EXT.has(ext)) continue;
      const base = d.name.slice(0, -ext.length);
      const parts = splitName(base);
      let size = 0;
      try { size = fs.statSync(path.join(dir, d.name)).size || 0; } catch { /* 读不到大小就当 0 */ }
      files.push({
        file: path.join(dir, d.name),
        title: parts.title,
        artist: parts.artist,
        t: normKey(parts.title),
        a: normKey(parts.artist),
        size,
      });
    }
  } catch { /* 目录不存在 / 没权限：当空库 */ }

  cache = { dir, at: Date.now(), files };
  return files;
}

/**
 * 找本地文件：歌名必须完全对上（归一后相等），
 * 歌手两边都有名字时必须对得上（相等或互相包含，兼容「A/B」「A & B」这种写法）；
 * 同一首选文件大（多半是更高音质的那份）。
 */
export function findLocalSong(cfg, { title = '', artist = '' } = {}) {
  const t = normKey(title);
  if (!t) return null;
  const a = normKey(artist);
  let best = null;
  for (const f of scanLocal(cfg)) {
    if (f.t !== t) continue;
    let score = 0;
    if (a && f.a) {
      if (f.a === a) score = 30;
      else if (a.includes(f.a) || f.a.includes(a)) score = 20;
      else continue;                 // 歌手对不上 → 不是同一版，绝不拿本地顶
    } else if (!a && !f.a) {
      score = 10;                    // 两边都没有歌手名，只能按歌名认
    } else {
      score = 5;                     // 一边有一边没有：按歌名认，低分
    }
    if (!best || score > best.score || (score === best.score && f.size > best.size)) {
      best = { ...f, score };
    }
  }
  return best;
}
