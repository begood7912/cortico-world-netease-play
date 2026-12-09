import { lyricSet, lyricText } from './src/lyricwin.js';
lyricSet({ on: true, layout: 'bar', lyricRows: 'double', zorder: 'top', clickThrough: false,
  source: 'netease', x: 300, y: 420, width: 666, height: 108, padding: 12, radius: 10,
  sources: { netease: { lyricSize: 20, lyricColor: '#FFFFFF', speakSize: 20, speakColor: '#FF9CC2', aiSize: 14, aiColor: '#FFE9A8' } } });
lyricText('背负着梦 也扛着生活', '以为翻过这座山丘', '她说：这句我挺喜欢的');
await new Promise(r => setTimeout(r, 9000));
