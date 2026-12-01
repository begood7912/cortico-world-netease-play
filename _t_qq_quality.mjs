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

async function searchOne(kw) {
  const r = await fetch(`https://c.y.qq.com/soso/fcgi-bin/client_search_cp?p=1&n=1&w=${encodeURIComponent(kw)}&format=json&cr=1&new_json=1&platform=yqq.json`, {
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' },
  });
  const j = await r.json();
  return (((j.data || {}).song || {}).list || [])[0] || null;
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
  const media = (s.file && s.file.media_mid) || s.mid;
  const file = s.file || {};
  console.log(`\n===== ${s.name} / ${(s.singer || []).map((x) => x.name).join('/')} · ${s.interval}s =====`);
  console.log('  mid=' + s.mid + '  media_mid=' + media);
  console.log('  接口给的体积: 128k=' + (file.size_128 || 0) + '  320k=' + (file.size_320 || 0)
    + '  flac=' + (file.size_flac || 0) + '  ape=' + (file.size_ape || 0)
    + '  aac96=' + (file.size_96aac || 0) + '  aac192=' + (file.size_192aac || 0));

  const rows = [];
  for (const [p, ext, name] of PREFIXES) {
    const fn = `${p}${media}${ext}`;
    const v = await vkey(s.mid, fn);
    if (!v.url) { rows.push([name, fn, '✘', v.msg.replace(/^[^;]*;/, ''), '']); continue; }
    const info = await sizeOf(v.url);
    // 跟接口体积比，认出这到底是哪一档
    let guess = '';
    const cmp = [['128k', file.size_128], ['320k', file.size_320], ['flac', file.size_flac], ['ape', file.size_ape], ['aac96', file.size_96aac], ['aac192', file.size_192aac]];
    for (const [n, sz] of cmp) {
      if (sz && Math.abs(info.bytes - sz) <= Math.max(2048, sz * 0.02)) { guess = '= ' + n + ' 整首'; break; }
    }
    if (!guess && info.bytes) {
      const secs = Math.round((info.bytes / (file.size_128 || 1)) * s.interval);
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
async function mpvPlay(url, label) {
  if (!existsSync(MPV)) { console.log('没 mpv'); return; }
  return await new Promise((resolve) => {
    const p = spawn(MPV, ['--no-video', '--ao=null', `--audio-file-auto=no`, '--length=2', '--msg-level=all=v', url], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const grab = (d) => { out += String(d); };
    p.stdout.on('data', grab); p.stderr.on('data', grab);
    const t = setTimeout(() => { try { p.kill(); } catch {} }, 25000);
    p.on('exit', (code) => {
      clearTimeout(t);
      const dur = /Duration:\s*([0-9:.]+)/.exec(out);
      const fmt = /Audio:\s*([^,\n]+),?\s*([0-9]+ Hz)?/.exec(out);
      console.log(`  ${label}: 退出码 ${code} · Duration=${dur ? dur[1] : '?'} · ${fmt ? fmt[0].slice(0, 60) : ''}`);
      resolve(code);
    });
    p.on('error', (e) => { clearTimeout(t); console.log('  mpv 起不来', e.message); resolve(-1); });
  });
}

console.log('\n===== mpv 实播 =====');
const freeFull = free.find((r) => r[2] === '✔' && /M500|M800/.test(r[1]));
const vipPrev = vip.find((r) => r[1].startsWith('RS02'));
if (freeFull) await mpvPlay(freeFull[5], '免费歌(巷口) 整首');
if (vipPrev && vipPrev[5]) await mpvPlay(vipPrev[5], '会员歌(晴天) 60 秒片段');
