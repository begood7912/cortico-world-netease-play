import { lyricSet, lyricPreview } from './src/lyricwin.js';
lyricSet({ on: true, layout: 'bar', zorder: 'top', clickThrough: false, source: 'netease', x: 300, y: 480, width: 1000, height: 240 });
lyricPreview('我愿化作望断天涯', '恨对面不相识');
await new Promise(r => setTimeout(r, 12000));
