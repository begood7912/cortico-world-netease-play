import { lyricSet, lyricPreview } from './src/lyricwin.js';
lyricSet({ on: true, layout: 'bar', zorder: 'top', clickThrough: true, source: 'netease', sources: { netease: { lyricSize: 50, lyricColor: '#FF5A5A' } } });
console.log('preview:', JSON.stringify(lyricPreview('越过谎言去拥抱你', '她说：这句是网易云那套红色')));
await new Promise(r => setTimeout(r, 7000));
console.log('done');
