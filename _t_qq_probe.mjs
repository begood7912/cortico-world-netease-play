/** 用 ffprobe 读真实时长/码率/编码，判定每档到底是整首还是片段。 */
import { execFileSync } from 'node:child_process';
import { qqFetchLogin, qqCookieHeader, qqGtk, qqGuid } from './src/qqpanel.js';

const FFPROBE = 'D:\\Dev\\npm-global\\node_modules\\@music163\\ncm-cli\\node_modules\\ffprobe-static\\bin\\win32\\x64\\ffprobe.exe';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const cfg = {};
const f = await qqFetchLogin(null, cfg, { waitMs: 8000 });
if (!f.ok) { console.log('登录不可用'); process.exit(1); }
const uin = cfg.qqUin, guid = cfg.qqGuid;

async function vkey(mid, filename) {
  const body = { comm: { uin, format: 'json', ct: 24, cv: 0, platform: 'yqq.json' }, req_0: { module: 'vkey.GetVkeyServer', method: 'CgiGetVkey', param: { filename: [filename], guid, songmid: [mid], songtype: [0], uin, loginflag: 1, platform: '20' } } };
  const r = await fetch(`https://u.y.qq.com/cgi-bin/musicu.fcg?g_tk=${qqGtk(cfg)}&format=json&platform=yqq.json`, {
    method: 'POST',
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com', 'Content-Type': 'application/json', Cookie: qqCookieHeader(cfg) },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
  });
  const d = ((await r.json()).req_0 || {}).data || {};
  const info = (d.midurlinfo || [])[0] || {};
  return info.purl ? ((d.sip || [])[0] || '') + info.purl : '';
}

function probe(url) {
  try {
    const out = execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration,bit_rate:stream=codec_name,sample_rate,channels', '-of', 'json', url],
      { timeout: 25000, maxBuffer: 4 << 20 });
    const j = JSON.parse(String(out));
    const s = (j.streams || [])[0] || {};
    const fm = j.format || {};
    return {
      dur: Number(fm.duration || 0),
      kbps: Math.round(Number(fm.bit_rate || 0) / 1000),
      codec: s.codec_name || '', hz: Number(s.sample_rate || 0), ch: Number(s.channels || 0),
    };
  } catch (e) {
    return { err: (e.stderr ? String(e.stderr) : e.message).split('\n').filter(Boolean).slice(-1)[0] || 'probe 失败' };
  }
}

const cases = [
  ['免费歌 巷口 · 128k mp3', '004N1WI313yVZh', 'M500004N1WI313yVZh.mp3', 231],
  ['免费歌 巷口 · 320k mp3', '004N1WI313yVZh', 'M800004N1WI313yVZh.mp3', 231],
  ['免费歌 巷口 · m4a 96k', '004N1WI313yVZh', 'C400004N1WI313yVZh.m4a', 231],
  ['免费歌 巷口 · ogg 192k', '004N1WI313yVZh', 'O600004N1WI313yVZh.ogg', 231],
  ['免费歌 巷口 · 无损 flac', '004N1WI313yVZh', 'F000004N1WI313yVZh.flac', 231],
  ['免费歌 巷口 · 试听段', '004N1WI313yVZh', 'RS02004N1WI313yVZh.mp3', 231],
  ['会员歌 晴天 · 128k mp3', '0039MnYb0qxYhV', 'M500003Qui1q2u1Zho.mp3', 269],
  ['会员歌 晴天 · 试听段', '0039MnYb0qxYhV', 'RS02003Qui1q2u1Zho.mp3', 269],
];

for (const [label, mid, fn, songSec] of cases) {
  const url = await vkey(mid, fn);
  if (!url) { console.log(`✘ ${label.padEnd(22)} 取链失败`); continue; }
  const p = probe(url);
  if (p.err) { console.log(`? ${label.padEnd(22)} ${p.err}`); continue; }
  const ratio = songSec ? Math.round((p.dur / songSec) * 100) : 0;
  const verdict = ratio >= 95 ? '整首' : `${songSec}s 中的 ${Math.round(p.dur)}s`;
  console.log(`✔ ${label.padEnd(22)} ${String(p.dur).padStart(7)}s  ${String(p.kbps).padStart(4)}kbps  ${p.codec}/${p.hz}Hz/${p.ch}ch  → ${verdict}`);
}
