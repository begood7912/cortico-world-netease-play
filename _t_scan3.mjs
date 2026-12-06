import fs from 'node:fs';
const D = 'D:/Dev/coopanion-world-netease-play/data';
const rd = (f) => { try { return fs.readFileSync(D + '/' + f, 'utf8'); } catch { return null; } };
const q = (() => { try { const j = JSON.parse(rd('mpv-list.json')); return Array.isArray(j) ? j : (j.queue || []); } catch { return []; } })();
const db = (() => { try { return JSON.parse(rd('trackdb.json')); } catch { return {}; } })();
const lis = (rd('listening.jsonl') || '').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

// 用 trackdb 建 id->title 与 title->ids 表
const id2t = new Map(), t2ids = new Map();
for (const [k, v] of Object.entries(db)) {
  if (!v || !v.id) continue;
  const key = (v.source || '') + ':' + String(v.id);
  id2t.set(key, { title: v.title || '', artist: v.artist || '' });
  const tk = (v.title || '') + '|' + (v.artist || '');
  if (!t2ids.has(tk)) t2ids.set(tk, new Set());
  t2ids.get(tk).add(String(v.id));
}
console.log('trackdb 索引 id:', id2t.size, ' title组:', t2ids.size);

let mismatch = [];
for (const x of q) {
  if (!x.id) continue;
  const key = (x.source || '') + ':' + String(x.id);
  const hit = id2t.get(key);
  if (!hit) continue;
  if (hit.title && x.title && hit.title !== x.title) mismatch.push({ queue: x.title + '/' + x.artist, id: x.id, source: x.source, dbSays: hit.title + '/' + hit.artist });
}
console.log('\n队列中 id 指向另一首歌的条数:', mismatch.length);
mismatch.slice(0, 20).forEach(m => console.log(' ✗', m.queue, '| id=' + m.id, '| 库里这个 id 是:', m.dbSays));

// listening 有 id 比例 + id 与歌名矛盾
let withId = 0, conflictL = [];
for (const o of lis) {
  const id = o.id || o.songid || o.sid;
  if (id) withId++;
}
console.log('\nlistening 总', lis.length, ' 带 id 的', withId, ' 缺 id 的', lis.length - withId);
const last200 = lis.slice(-300);
let c = 0;
for (const o of last200) { const id = o.id || o.songid || o.sid; if (!id) c++; }
console.log('最近300条里缺 id 的:', c);
