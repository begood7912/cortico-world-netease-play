/* 3.0.20 窗口链路自测（完全隔离：独立 mpv 实例 + 独立管道 + 临时 data 目录 + 静音）
   1) playUrl(clear) 后 MPV 里只有 1 项
   2) 队列有下一首时补投，只补 1 项（不多投）
   3) 播到末尾 MPV 自己接下一首
   4) 删当前项 → 立即切下一首
   绝不碰用户正在听的那只 mpv，也不写真实 data 目录。
*/
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const TMP = 'data-test-wheel';
if (existsSync(TMP)) rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });
process.env.NETEASE_DATA_DIR = join(process.cwd(), TMP);
process.env.MPVIO_PIPE = '\\\\.\\pipe\\mpvio-wheel-test';

/* 从真实队列里取 3 条 URL 当素材（只读） */
const raw = JSON.parse(readFileSync('data/mpv-list.json', 'utf8'));
const items = (raw.queue || raw).filter((x) => x && x.url).slice(0, 3);
if (items.length < 3) { console.log('队列里的 URL 不够 3 条'); process.exit(1); }

const EXE = 'D:\\Dev\\mpvx\\mpv.exe';
const HOME = 'D:\\Dev\\mpvx';
const child = spawn(EXE, [
  '--idle=yes', '--keep-open=no', '--no-video', '--force-window=no',
  '--audio-display=no', '--terminal=no', '--volume=0', '--ytdl=no',
  '--input-media-keys=no',
  `--input-ipc-server=${process.env.MPVIO_PIPE}`, '--msg-level=all=error',
], { cwd: HOME, windowsHide: true, stdio: 'ignore' });

let pass = 0; let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}${extra ? ` ${extra}` : ''}`); }
  else { fail += 1; console.log(`  ✗ ${name}${extra ? ` ${extra}` : ''}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(900);

const mpvio = await import('./src/mpvio.js');
/* provider：直接用盘上现成 URL（等于「链新鲜、验活能过」） */
mpvio.setUrlProvider(async (it) => String(it.url || ''));
const meta = (x) => ({ title: x.title, artist: x.artist, source: x.source, id: x.id, songmid: x.songmid, mediaMid: x.mediaMid, hash: x.hash });

/* 1. 起播第一首 */
const r1 = await mpvio.playUrl(items[0].url, { ...meta(items[0]), listMode: 'clear' });
ok('playUrl(clear) 成功', r1.ok === true, JSON.stringify(r1).slice(0, 100));
let cnt = await mpvio.ipc(['get_property', 'playlist-count']);
ok('MPV 里只有 1 项', Number(cnt && cnt.data) === 1, `count=${cnt && cnt.data}`);

/* 2. 入队第二首 → 窗口里应只有 2 项（当前 + 下一首），不能重复投 */
await mpvio.enqueueUrl(items[1].url, meta(items[1]));
const w1 = await mpvio.wheelCheckNow();
cnt = await mpvio.ipc(['get_property', 'playlist-count']);
ok('补投后 MPV 里正好 2 项', Number(cnt && cnt.data) === 2, `count=${cnt && cnt.data} wheel=${JSON.stringify(w1).slice(0, 80)}`);

/* 再检查一次，确认不会重复补投 */
await mpvio.wheelCheckNow();
cnt = await mpvio.ipc(['get_property', 'playlist-count']);
ok('重复检查也还是 2 项', Number(cnt && cnt.data) === 2, `count=${cnt && cnt.data}`);

/* 3. 让当前这首自然播完 → MPV 自己接下一首 */
const s2 = await mpvio.status();
await mpvio.seekTo(Math.max(0, (Number(s2.duration) || 0) - 4));
await sleep(6500);
const s3 = await mpvio.status();
ok('播完后自动接上了下一首', !!s3 && s3.playlistPos >= 0 && s3.timePos < 12, `index=${s3 && s3.playlistPos} t=${s3 && s3.timePos}`);

/* 4. 队列里还有下一首时删掉当前项 → 立即切下一首 */
await mpvio.enqueueUrl(items[2].url, meta(items[2]));
await mpvio.wheelCheckNow();
const beforeIdx = (await mpvio.status()).playlistPos;
/* 2026-12-06：判定「换没换歌」用**队列项**，不用 MPV 裸标签 —— 酷狗那批资源的内部 title
   会和另一版重名（《消愁 (Live)》文件里写的也是「消愁」），拿 MPV 名比会假失败。
   队列名才是这首歌的身份（插件显示也按它收口）。 */
const beforeItem = mpvio.current(beforeIdx);
const beforeTitle = String((beforeItem && beforeItem.title) || '');
const r4 = await mpvio.removeAt(beforeIdx);
ok('removeAt 成功', r4.ok === true, JSON.stringify(r4).slice(0, 100));
await sleep(2000);
const s4 = await mpvio.status();
ok('删掉当前后立刻在放别的歌', !!s4 && s4.idle === false && s4.timePos < 12 && s4.playlistPos >= 0,
  `idle=${s4 && s4.idle} idx=${s4 && s4.playlistPos} t=${s4 && s4.timePos}`);
const afterItem = s4 && s4.playlistPos >= 0 ? mpvio.current(s4.playlistPos) : null;
const afterTitle = String((afterItem && afterItem.title) || '');
ok('歌确实换了', !!afterItem && afterTitle !== beforeTitle,
  `之前=${beforeTitle} 现在=${afterTitle}（MPV 标签=${s4 && s4.title}）`);

console.log(`\n窗口链路自测：${pass} 通过，${fail} 失败`);
try { mpvio.stopWheel(); } catch {}
try { child.kill(); } catch {}
await sleep(300);
try { rmSync(TMP, { recursive: true, force: true }); } catch {}
process.exit(fail ? 1 : 0);
