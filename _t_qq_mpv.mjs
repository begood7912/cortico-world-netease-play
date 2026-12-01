/** 用 mpv 真播一次 QQ 直链：只解 3 秒、不出声（--ao=null），验证地址能不能被 mpv 吃下去。 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { qqFetchLogin, qqVkey } from './src/qqpanel.js';

const MPV = 'D:\\Dev\\mpvx\\mpv.exe';
if (!existsSync(MPV)) { console.log('没找到 mpv'); process.exit(1); }

const cfg = {};
const f = await qqFetchLogin(null, cfg, { waitMs: 6000 });
if (!f.ok) { console.log('登录态不可用', f.error); process.exit(1); }

const v = await qqVkey(cfg, '004N1WI313yVZh', { mediaMid: '004N1WI313yVZh', tier: '128' });
if (!v.ok) { console.log('没拿到直链', v.error); process.exit(1); }
console.log('直链:', v.url.slice(0, 100), '… (试听=' + v.preview + ')');

const args = ['--no-video', '--ao=null', '--length=3', '--msg-level=all=warn', v.url];
const code = await new Promise((resolve) => {
  const p = spawn(MPV, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  p.stdout.on('data', (d) => { out += String(d); });
  p.stderr.on('data', (d) => { out += String(d); });
  const t = setTimeout(() => { try { p.kill(); } catch {} resolve(-9); }, 20000);
  p.on('exit', (c) => { clearTimeout(t); resolve(c); });
  p.on('error', (e) => { clearTimeout(t); console.log('起不来', e.message); resolve(-1); });
  p.on('exit', () => { if (out.trim()) console.log('mpv 输出:', out.trim().slice(0, 400)); });
});

console.log('mpv 退出码:', code, code === 0 ? '→ 能播' : '→ 有问题');
