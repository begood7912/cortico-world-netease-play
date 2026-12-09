import { lyricSet, lyricPreview } from './src/lyricwin.js';
lyricSet({ on: true, layout: 'column', zorder: 'top', clickThrough: true, source: 'kugou', x: 300, y: 330, width: 460, height: 660, sources: { kugou: { lyricSize: 46, lyricColor: '#4FC3F7' } } });
lyricPreview('我越过谎言去拥抱你却在人海里弄丢了自己', '她说：这首你上次循环了七遍还说要单曲循环');
await new Promise(r => setTimeout(r, 14000));
