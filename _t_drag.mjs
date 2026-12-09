import { lyricSet, lyricText, lyricStart } from './src/lyricwin.js';
lyricSet({ on: true, layout: 'bar', lyricRows: 'double', zorder: 'top', clickThrough: false,
  x: 260, y: 420, width: 1000, height: 170,
  sources: { netease: { lyricSize: 32, lyricColor: '#FFFFFF', speakSize: 32, speakColor: '#FF9CC2' } } });
lyricStart();
lyricText('我愿化作望断天涯', '恨对面不相识', '她说：这句我挺喜欢的');
console.log('started');
