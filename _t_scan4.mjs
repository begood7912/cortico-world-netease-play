import fs from 'node:fs';
const D = 'D:/Dev/coopanion-world-netease-play/data';
const rd = (f) => { try { return fs.readFileSync(D + '/' + f, 'utf8'); } catch { return null; } };
const lis = (rd('listening.jsonl') || '').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
// 同一首歌名+歌手，历史上出现过几个不同 id
const m = new Map();
for (const o of lis) {
  const id = o.id || o.songid || o.sid;
  if (!id) continue;
  const k = (o.t || '') + '|' + (o.a || '');
  if (!m.has(k)) m.set(k, new Set());
  m.get(k).add(String(id) + '@' + (o.client || ''));
}
const multi = [...m.entries()].filter(([, s]) => s.size > 1).sort((a, b) => b[1].size - a[1].size);
console.log('同歌出现多个 id 的组数:', multi.length, ' / 有 id 的歌名组:', m.size);
multi.slice(0, 10).forEach(([k, s]) => console.log(' •', k, '->', [...s].slice(0, 5).join(' , '), s.size > 5 ? '...共' + s.size : ''));
// 缺 id 的记录长什么样
const noId = lis.filter(o => !(o.id || o.songid || o.sid));
console.log('\n缺 id 样例:', JSON.stringify(noId.slice(-3)));
const noIdClients = noId.reduce((a, o) => (a[o.client] = (a[o.client] || 0) + 1, a), {});
console.log('缺 id 的客户端分布:', JSON.stringify(noIdClients));
