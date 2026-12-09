import { lyricSet, lyricPreview } from './src/lyricwin.js';
lyricSet({ on: true, layout: 'bar', zorder: 'top', clickThrough: false, source: 'netease', x: 300, y: 500, width: 1000, height: 220, sources: { netease: { lyricSize: 46, lyricColor: '#FF5A5A' } } });
lyricPreview('越过谎言去拥抱你', '她说：这句你上次循环了七遍');
await new Promise(r => setTimeout(r, 26000));
