import { lyricSet, lyricPreview } from './src/lyricwin.js';
lyricSet({ on: true, layout: 'bar', zorder: 'top', clickThrough: true, source: 'netease', x: 300, y: 500, width: 1000, height: 220 });
lyricPreview('越过谎言去拥抱你', '她说：这句你上次循环了七遍');
await new Promise(r => setTimeout(r, 9000));
