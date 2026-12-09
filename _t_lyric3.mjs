import { lyricSet, lyricPreview, lyricSnapshot } from './src/lyricwin.js';
lyricSet({ on: true, layout: 'bar', zorder: 'top', clickThrough: true, source: 'netease', sources: { netease: { lyricSize: 50, lyricColor: '#FF5A5A' } } });
console.log('preview:', JSON.stringify(lyricPreview('越过谎言去拥抱你', '她说：这句是网易云那套红色')));
