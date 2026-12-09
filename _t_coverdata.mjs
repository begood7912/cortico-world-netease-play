import { coverDataUrls, catCoverDataUrl } from './src/chartcovers.js';

const urls = [
  'https://p2.music.126.net/Wl7T1LBRhZFg0OJRbGqvlA==/109951170808885509.jpg?param=60y60',
  'https://imge.kugou.com/soft/collection/240/20251201100528478537.jpg',
  'https://y.gtimg.cn/music/photo_new/T002R300x300M000002fU9CB1sSu1Z.jpg',
];
const t0 = Date.now();
const by = await coverDataUrls(urls);
console.log('coverData', Object.keys(by).length, 'of', urls.length, (Date.now() - t0) + 'ms',
  Object.entries(by).map(([k, v]) => [new URL(k).host, v.slice(0, 30), v.length]));

const cat = catCoverDataUrl('netease', '3778678');
console.log('catCoverData', cat.slice(0, 30), cat.length);
