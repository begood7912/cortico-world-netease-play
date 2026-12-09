import { lyricSet, lyricPreview } from './src/lyricwin.js';
lyricSet({ on: true, layout: 'bar', zorder: 'top', clickThrough: true, source: 'netease', x: 250, y: 655, width: 0, height: 0, sources: { netease: { lyricSize: 54, lyricColor: '#FF5A5A' } } });
lyricPreview('越过谎言去拥抱你', '她说：这句你上次循环了七遍');
await new Promise(r => setTimeout(r, 12000));
