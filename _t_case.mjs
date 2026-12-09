import { lyricSet, lyricText } from './src/lyricwin.js';
lyricSet({ on: true, layout: 'bar', lyricRows: 'single', zorder: 'top', clickThrough: false, source: 'netease', x: 280, y: 450, width: 1000, height: 140 });
lyricText('我愿化作望断天涯', '恨对面不相识', '她说：这句我挺喜欢的');
await new Promise(r => setTimeout(r, 9000));
