import { lyricSet, lyricPreview } from './src/lyricwin.js';
lyricSet({ on: true, layout: 'column', zorder: 'top', clickThrough: false, source: 'kugou', x: 700, y: 420, width: 420, height: 620,
  sources: { kugou: { lyricSize: 44, lyricColor: '#7FE7FF', speakSize: 22, speakColor: '#B9F6CA' } } });
lyricPreview('我越过谎言去拥抱你却在人海里弄丢了自己', '这一句是语音播报的文字');
await new Promise(r => setTimeout(r, 14000));
