/**
 * download.js 真机联调（不进包、不进全量）：真去网易云下一首，验证整条链路。
 * 用法：node _t_dl_live.mjs [songId]
 * 只在发版前手动跑 —— 要联网、要本机 MUSIC_U 凭据、会往 data/downloads 写文件。
 */
import { dlStart, dlStatus } from './src/download.js';

const id = process.argv[2] || '347230'; // 默认《晴天》
/* 配置就用空对象：取链那边拿不到 neteaseTier 时默认 320，够验链路了 */
const cfg = { neteaseTier: process.argv[3] || '320' };

const r = dlStart(cfg, { id, title: '', artist: '' });
console.log('start:', { ok: r.ok, error: r.error || '', dir: r.dir });

let last = -1;
for (let i = 0; i < 240; i += 1) {
  const j = dlStatus();
  if (j.pct !== last) {
    last = j.pct;
    process.stdout.write(`\r  ${j.state} ${j.pct}% ${j.note || ''}                    `);
  }
  if (j.state === 'done' || j.state === 'error') {
    console.log('');
    console.log(JSON.stringify(j, null, 2));
    process.exit(j.state === 'done' ? 0 : 1);
  }
  await new Promise((res) => setTimeout(res, 250));
}
console.log('\n超时还没下完');
process.exit(2);
