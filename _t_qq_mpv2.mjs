/** 让 mpv 自己报时长：免费歌整首 vs 会员歌试听片段，各解 1 秒就停。 */
import { spawn } from 'node:child_process';
import { qqFetchLogin, qqVkey } from './src/qqpanel.js';

const MPV = 'D:\\Dev\\mpvx\\mpv.exe';
const cfg = {};
const f = await qqFetchLogin(null, cfg, { waitMs: 8000 });
if (!f.ok) { console.log('登录不可用'); process.exit(1); }

async function play(label, url) {
  return await new Promise((resolve) => {
    const p = spawn(MPV, [
      '--no-video', '--ao=null', '--length=1',
      '--term-playing-msg=${duration}  ${media-title}  ${audio-codec-name} ${audio-samplerate} ${audio-bitrate}',
      '--msg-level=all=no,termplaying=info', url,
    ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => { out += String(d); });
    p.stderr.on('data', (d) => { out += String(d); });
    const t = setTimeout(() => { try { p.kill(); } catch {} }, 30000);
    p.on('exit', (code) => {
      clearTimeout(t);
      console.log(`\n[${label}] 退出码 ${code}`);
      console.log(out.split('\n').filter((l) => l.trim()).slice(-6).join('\n') || '(无输出)');
      resolve();
    });
  });
}

const a = await qqVkey(cfg, '004N1WI313yVZh', { mediaMid: '004N1WI313yVZh', tier: '128' });
console.log('免费歌 巷口:', a.tierLabel, a.preview ? '(试听)' : '(整首)');
await play('巷口 128k 整首', a.url);

const b = await qqVkey(cfg, '0039MnYb0qxYhV', { mediaMid: '003Qui1q2u1Zho', tier: '320' });
console.log('\n会员歌 晴天:', b.tierLabel, b.preview ? '(试听)' : '(整首)');
await play('晴天 60 秒片段', b.url);
