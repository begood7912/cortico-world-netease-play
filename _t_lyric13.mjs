import { lyricSet, lyricPreview } from './src/lyricwin.js';
lyricSet({ on: true, layout: 'bar', zorder: 'top', clickThrough: false, source: 'netease', x: 300, y: 470, width: 1000, height: 250,
  sources: { netease: { lyricSize: 44, lyricColor: '#FFFFFF', speakSize: 22, speakColor: '#FF9CC2' } } });
lyricPreview('我愿化作望断天涯', '恨对面不相识');
await new Promise(r => setTimeout(r, 13000));
