import { lyricSnapshot, lyricSet, lyricPreview, lyricSource, lyricStop } from './src/lyricwin.js';
const s0 = lyricSnapshot();
console.log('初始 running=', s0.running, ' script=', s0.script, ' layout=', s0.conf.layout, ' zorder=', s0.conf.zorder, ' source=', s0.conf.source);
console.log('set:', JSON.stringify(lyricSet({ on: true, layout: 'bar', zorder: 'top', clickThrough: true, sources: { qq: { lyricSize: 52, lyricColor: '#FFC94A' } } }).ok));
lyricSource('qq');
console.log('preview:', JSON.stringify(lyricPreview('越过谎言去拥抱你', '她说：QQ 这套金色配你昨晚那首最合适')));
await new Promise(r => setTimeout(r, 5000));
const s1 = lyricSnapshot();
console.log('5 秒后 running=', s1.running, ' style=', JSON.stringify(s1.style), ' text=', JSON.stringify(s1.lastText));
