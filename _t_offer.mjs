/**
 * 0.17.60 自测：接受她「安静提议」的判定（A 方案）。
 *
 * 只测纯函数 `isOfferAccept` —— 它决定一次 `netease_play` 是 her-offer（接力开着）
 * 还是 user-ask（接力不接）。判错两边都难受：错判成接受 → 用户自己点的歌也会接力；
 * 错判成拒绝 → 就是这次修的 bug（点了「放《X》」链路一句话也不接）。
 *
 * 2026-12-06（用户口径，最终版）：**只比歌名**。歌名是我们算好交给 AI 的，
 * AI 只是转述、点击后原样回传，所以歌名对得上就一定是同一首；ID 由后台补，播放用后台那份。
 * 没有点击记录（AI 自己找歌来放）→ 一律不算接受，走 user-ask。
 *
 * 用法：node _t_offer.mjs
 */
import { isOfferAccept, adoptOfferIds, OFFER_WINDOW_MS } from './src/tools.js';

let pass = 0;
let fail = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) { pass += 1; console.log(`[ OK ] ${name}`); } else {
    fail += 1;
    console.log(`[FAIL] ${name}\n       期望 ${JSON.stringify(want)}\n       实际 ${JSON.stringify(got)}`);
  }
}

const offer = { pick: { name: '不见', artist: '丁芙妮', id: '3454346727' }, at: Date.now() - 5000, ageMs: 5000 };

check('同 ID 命中', isOfferAccept([{ name: '不见', artist: '丁芙妮', id: '3454346727' }], offer), true);
check('同 ID、歌名带后缀也认', isOfferAccept([{ name: '不见 (Live)', artist: '丁芙妮', id: '3454346727' }], offer), true);
check('同名不同 ID 也认（版本用后台的）', isOfferAccept([{ name: '不见', artist: '丁芙妮', id: '1234567' }], offer), true);
check('只有歌名、没歌手也认', isOfferAccept([{ name: '不见' }], offer), true);
check('歌名对、歌手不同也认', isOfferAccept([{ name: '不见', artist: '别人' }], offer), true);
check('歌名不一致 → 不接', isOfferAccept([{ name: '十年', artist: '陈奕迅' }], offer), false);
check('多首一起放 → 不算接受', isOfferAccept([{ name: '不见' }, { name: '十年' }], offer), false);
check('没有提议（过期/没问过）→ 不接', isOfferAccept([{ name: '不见' }], null), false);
check('提议里没有歌名 → 不接', isOfferAccept([{ name: '不见' }], { pick: { name: '' } }), false);
check('空歌曲列表 → 不接', isOfferAccept([], offer), false);
check('窗口是 30 秒', OFFER_WINDOW_MS, 30000);

/* AI 只回歌名 → 后台把 ID 补齐（补完就是「按 ID 直接放」） */
const onlyName = [{ name: '不见', artist: '丁芙妮' }];
adoptOfferIds(onlyName, offer);
check('回传只有歌名 → 补上后台 ID', onlyName[0].id, '3454346727');
check('补齐之后按 ID 认', isOfferAccept(onlyName, offer), true);

const keepOwn = [{ name: '不见', artist: '丁芙妮', id: '8888888' }];
adoptOfferIds(keepOwn, offer);
check('AI 自带 ID 也被后台那份覆盖', keepOwn[0].id, '3454346727');

const otherName = [{ name: '十年', artist: '陈奕迅' }];
adoptOfferIds(otherName, offer);
check('歌名对不上 → 不补 ID', otherName[0].id || '', '');

console.log(`\n${fail ? '有失败' : '全部通过'}：${pass} 通过，${fail} 失败。`);
process.exit(fail ? 1 : 0);
