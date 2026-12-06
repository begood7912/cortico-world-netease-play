import fs from 'node:fs';
const D = 'D:/Dev/coopanion-world-netease-play/data';
const rd = (f) => { try { return fs.readFileSync(D + '/' + f, 'utf8'); } catch { return null; } };

// listening.jsonl 按 t/a 统计
const objs = (rd('listening.jsonl') || '').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const keys = new Set(); objs.forEach(o => Object.keys(o).forEach(k => keys.add(k)));
console.log('listening 所有出现过的字段:', [...keys].join(','));
const okc = objs.filter(o => o.ok).length;
console.log('总数', objs.length, ' ok=true', okc, ' ok=false', objs.length - okc);
const lk = new Map();
for (const o of objs) { const k = (o.t || '') + '|' + (o.a || ''); lk.set(k, (lk.get(k) || 0) + 1); }
const ldup = [...lk.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
console.log('重名组', ldup.length, '前12:', ldup.slice(0, 12).map(([k, n]) => k + ' x' + n).join(' ; '));
console.log('客户端分布:', JSON.stringify(objs.reduce((m, o) => (m[o.client] = (m[o.client] || 0) + 1, m), {})));

// mpv-list 晴天明细
const q = (() => { try { const j = JSON.parse(rd('mpv-list.json')); return Array.isArray(j) ? j : (j.queue || []); } catch { return []; } })();
console.log('\n--- 晴天/平凡之路 明细 ---');
for (const x of q) if (/晴天|平凡之路/.test(x.title || '')) console.log(JSON.stringify({ title: x.title, artist: x.artist, id: x.id, songid: x.songid, hash: (x.hash || '').slice(0, 8), source: x.source, urlAt: x.urlAt, urlHost: (x.url || '').split('/')[2] }));

// events.jsonl 最近播放事件
const ev = (rd('log/events.jsonl') || '').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
console.log('\nevents 总数', ev.length);
const kinds = ev.reduce((m, o) => (m[o.kind || o.ev || o.type || '?'] = (m[o.kind || o.ev || o.type || '?'] || 0) + 1, m), {});
console.log('事件类型:', JSON.stringify(kinds).slice(0, 800));
