import { lyricSet, lyricText } from './src/lyricwin.js';
lyricSet({ on: true, layout: 'column', lyricRows: 'double', zorder: 'top', clickThrough: false,
  source: 'netease', x: 400, y: 120, width: 120, height: 666, padding: 12,
  sources: { netease: { lyricSize: 20, lyricColor: '#FFFFFF', speakSize: 20, speakColor: '#FF9CC2', aiSize: 14, aiColor: '#FFE9A8' } } });
lyricText('背负着梦 也扛着生活', '以为翻过这座山丘', '她说：这句我挺喜欢的');
await new Promise(r => setTimeout(r, 9000));
