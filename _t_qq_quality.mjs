/**
 * 音质档位清单 + mpv 实播验证。
 *   · 对「免费歌(巷口)」和「会员歌(晴天)」各试一批 filename 前缀，看哪些能换出直链；
 *   · 能换出的，用 Range 读真实字节数，跟搜索接口给的 size_* 对比，判断到底拿到了哪一档；
 *   · 最后用 mpv（--ao=null，不出声）真解一下，读它自己报的 Duration，确认 60 秒那段确实是 60 秒。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { qqFetchLogin, qqCookieHeader, qqGtk, qqGuid } from './src/qqpanel.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const MPV = 'D:\\Dev\\mpvx\\mpv.exe';

const cfg = {};
const f = await qqFetchLogin(null, cfg, { waitMs: 8000 });
if (!f.ok) { console.log('登录态不可用:', f.error); process.exit(1); }
console.log('登录 OK · uin=' + cfg.qqUin + ' · guid=' + cfg.qqGuid);

const uin = cfg.qqUin;
const guid = cfg.qqGuid;

async function vkey(mid, filename) {
  const body = {
    comm: { uin, format: 'json', ct: 24, cv: 0, platform: 'yqq.json' },
    req_0: { module: 'vkey.GetVkeyServer', method: 'CgiGetVkey', param: { filename: [filename], guid, songmid: [mid], songtype: [0], uin, loginflag: 1, platform: '20' } },
  };
  const r = await fetch(`https://u.y.qq.com/cgi-bin/musicu.fcg?g_tk=${qqGtk(cfg)}&format=json&platform=yqq.json`, {
    method: 'POST',
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com', 'Content-Type': 'application/json', Cookie: qqCookieHeader(cfg) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const j = await r.json();
  const d = (j.req_0 && j.req_0.data) || {};
  const info = (d.midurlinfo && d.midurlinfo[0]) || {};
  const sip = (d.sip && d.sip[0]) || '';
  return { purl: info.purl || '', sip, msg: d.msg || '', url: info.purl ? sip + info.purl : '' };
}

async function sizeOf(url) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Range: 'bytes=0-1' }, signal: AbortSignal.timeout(8000) });
    const cr = r.headers.get('content-range') || '';
    const t = /\/(\d+)/.exec(cr);
    return { bytes: t ? Number(t[1]) : 0, type: r.headers.get('content-type') || '', status: r.status };
  } catch (e) { return { bytes: 0, type: '', error: e.message }; }
}

/* 2026-12-05：老接口 client_search_cp 整条返 500（换 IP 也一样，5.1s 空 body），
   改用生产同款 search_for_qq_cp。新接口是扁结构：songmid/songname/interval +
   顶层 size128/size320/sizeflac/sizeape/sizeogg，没有 media_mid（拿 songmid 顶）。 */
const SEARCH_API = 'https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp';

async function searchOne(kw) {
  const r = await fetch(`${SEARCH_API}?p=1&n=1&w=${encodeURIComponent(kw)}&format=json&cr=1&new_json=1&platform=yqq.json`, {
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' },
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) throw new Error(`搜索接口 HTTP ${r.status}`);
  const s = ((((await r.json()).data || {}).song || {}).list || [])[0];
  if (!s) return null;
  return {
    mid: s.songmid,
    media: s.songmid,          /* 新接口没有 media_mid，生产也是拿 songmid 顶 */
    name: s.songname,
    singer: (s.singer || []).map((x) => (x && x.name) || '').filter(Boolean).join('/'),
    interval: Number(s.interval) || 0,
    sz: {
      '128k': Number(s.size128) || 0,
      '320k': Number(s.size320) || 0,
      flac: Number(s.sizeflac) || 0,
      ape: Number(s.sizeape) || 0,
      ogg: Number(s.sizeogg) || 0,
    },
  };
}

const PREFIXES = [
  ['M500', '.mp3', '标准 128k mp3'],
  ['M800', '.mp3', '高品质 320k mp3'],
  ['C400', '.m4a', 'm4a 96k'],
  ['C600', '.m4a', 'm4a 192k'],
  ['O400', '.ogg', 'ogg 96k'],
  ['O600', '.ogg', 'ogg 192k'],
  ['F000', '.flac', 'SQ 无损 flac'],
  ['A000', '.ape', 'APE 无损'],
  ['RS01', '.flac', '（旧版高码率标记）'],
  ['RS02', '.mp3', '试听 60 秒'],
];

async function report(kw) {
  const s = await searchOne(kw);
  if (!s) { console.log(kw, '没搜到'); return; }
  const media = s.media || s.mid;
  console.log(`\n===== ${s.name} / ${s.singer} · ${s.interval}s =====`);
  console.log('  mid=' + s.mid + '  media_mid=' + media + '（新接口无 media_mid，用 songmid 顶）');
  console.log('  接口给的体积: 128k=' + s.sz['128k'] + '  320k=' + s.sz['320k']
    + '  flac=' + s.sz.flac + '  ape=' + s.sz.ape + '  ogg=' + s.sz.ogg);

  const rows = [];
  for (const [p, ext, name] of PREFIXES) {
    const fn = `${p}${media}${ext}`;
    const v = await vkey(s.mid, fn);
    if (!v.url) { rows.push([name, fn, '✘', v.msg.replace(/^[^;]*;/, ''), '']); continue; }
    const info = await sizeOf(v.url);
    // 跟接口体积比，认出这到底是哪一档
    let guess = '';
    const cmp = [['128k', s.sz['128k']], ['320k', s.sz['320k']], ['flac', s.sz.flac], ['ape', s.sz.ape], ['ogg', s.sz.ogg]];
    for (const [n, sz] of cmp) {
      if (sz && Math.abs(info.bytes - sz) <= Math.max(2048, sz * 0.02)) { guess = '= ' + n + ' 整首'; break; }
    }
    if (!guess && info.bytes) {
      const secs = Math.round((info.bytes / (s.sz['128k'] || 1)) * s.interval);
      guess = `片段 ${info.bytes} 字节 ≈ ${secs}s`;
    }
    rows.push([name, fn, '✔', info.type, guess, v.url]);
  }

  for (const r of rows) {
    const [label, fn, mark, a, b, url] = r;
    console.log(`  ${mark} ${label.padEnd(18)} ${fn.padEnd(30)} ${a}${b ? '  ' + b : ''}`);
    if (url) console.log('        ' + url.slice(0, 130) + ' …');
  }
  return rows;
}

const free = await report('巷口 梓渝');
const vip = await report('晴天 周杰伦');

/* ---------- mpv 实播 ---------- */
/* 2026-12-05：mpv 0.42 起日志里不再打 `Duration: 00:03:51` 这行（实测 166 行日志无一处），
   进度改为 `A: 00:00:01 / 00:05:20 (0%)`；音轨行也从 `Audio: ...` 变成 `● Audio  --aid=1  (mp3 2ch 44100 Hz 320 kbps)`。
   两个正则都留了新写法 + 旧写法兜底，老版本 mpv 照样能读。 */
const durOf = (txt) => {
  const st = /A:\s*[0-9:.]+\s*\/\s*([0-9:.]+)/.exec(txt);   /* 新：进度行右边的总时长 */
  if (st) return st[1];
  const d = /Duration:\s*([0-9:.]+)/.exec(txt);             /* 旧：ffmpeg demuxer 那行 */
  return d ? d[1] : '?';
};
const fmtOf = (txt) => {
  const a = /● Audio\s+.*?\(([^)]+)\)/.exec(txt);            /* 新 */
  if (a) return a[1].trim();
  const b = /Audio:\s*([^\n]+)/.exec(txt);                   /* 旧 */
  return b ? b[1].trim() : '?';
};

async function mpvPlay(url, label) {
  if (!existsSync(MPV)) { console.log('没 mpv'); return null; }
  return await new Promise((resolve) => {
    const p = spawn(MPV, ['--no-video', '--ao=null', `--audio-file-auto=no`, '--length=2', '--msg-level=all=v', url], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const grab = (d) => { out += String(d); };
    p.stdout.on('data', grab); p.stderr.on('data', grab);
    const t = setTimeout(() => { try { p.kill(); } catch {} }, 25000);
    p.on('exit', (code) => {
      clearTimeout(t);
      const dur = durOf(out);
      console.log(`  ${label}: 退出码 ${code} · Duration=${dur} · ${fmtOf(out).slice(0, 60)}`);
      resolve({ code, dur });
    });
    p.on('error', (e) => { clearTimeout(t); console.log('  mpv 起不来', e.message); resolve(null); });
  });
}

/** "00:05:20" / "05:20" / "1:02:03" → 秒 */
const secsOf = (s) => {
  const p = String(s).split(':').map(Number);
  if (!p.length || p.some((x) => Number.isNaN(x))) return 0;
  return p.reduce((n, x) => n * 60 + x, 0);
};

console.log('\n===== mpv 实播 =====');
const freeFull = free.find((r) => r[2] === '✔' && /M500|M800/.test(r[1]));
const vipPrev = vip.find((r) => r[1].startsWith('RS02'));
const r1 = freeFull ? await mpvPlay(freeFull[5], '免费歌(巷口) 整首') : null;
const r2 = vipPrev && vipPrev[5] ? await mpvPlay(vipPrev[5], '会员歌(晴天) 60 秒片段') : null;

/* 断言：整首该有一两百秒；试听段该是 60 秒上下 */
let bad = 0;
if (r1) {
  const s = secsOf(r1.dur);
  const ok = r1.code === 0 && s > 60;
  console.log(`  ${ok ? '✔' : '✗'} 整首时长 ${s}s（应 > 60s）`);
  if (!ok) bad++;
}
if (r2) {
  const s = secsOf(r2.dur);
  const ok = r2.code === 0 && Math.abs(s - 60) <= 3;
  console.log(`  ${ok ? '✔' : '✗'} 试听段时长 ${s}s（应 ≈ 60s）`);
  if (!ok) bad++;
}
process.exit(bad ? 1 : 0);
