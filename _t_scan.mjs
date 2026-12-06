import fs from 'node:fs';
const D = 'D:/Dev/coopanion-world-netease-play/data';
const rd = (f) => { try { return fs.readFileSync(D + '/' + f, 'utf8'); } catch { return null; } };

// --- mpv-list.json ---
const raw = rd('mpv-list.json');
let q = [];
try { const j = JSON.parse(raw); q = Array.isArray(j) ? j : (j.queue || j.list || []); } catch (e) { console.log('mpv-list parse fail', e.message); }
console.log('=== mpv-list.json 条目数:', q.length);
const sample = q[0] || {};
console.log('字段:', Object.keys(sample).join(','));
const noUrl = q.filter(x => !x.url || x.urlAt === 0 || x.url === '');
const noId = q.filter(x => !x.id && !x.mixSongId && !x.hash);
const byKey = new Map();
for (const x of q) { const k = (x.title || '') + '|' + (x.artist || ''); byKey.set(k, (byKey.get(k) || 0) + 1); }
const dups = [...byKey.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
console.log('无地址/urlAt=0:', noUrl.length, ' 无ID:', noId.length, ' 重名组:', dups.length);
console.log('重名前10:', dups.slice(0, 10).map(([k, n]) => k + ' x' + n).join(' ; '));
const srcCount = {};
for (const x of q) srcCount[x.source || x.src || '?'] = (srcCount[x.source || x.src || '?'] || 0) + 1;
console.log('来源分布:', JSON.stringify(srcCount));

// --- listening.jsonl ---
const lines = (rd('listening.jsonl') || '').split('\n').filter(Boolean);
console.log('\n=== listening.jsonl 行数:', lines.length);
let bad = 0, noSid = 0; const seen = new Map(); const objs = [];
for (const ln of lines) { try { const o = JSON.parse(ln); objs.push(o); if (!o.sid && !o.id) noSid++; } catch { bad++; } }
console.log('解析失败行:', bad, ' 无 sid/id:', noSid);
if (objs[0]) console.log('字段:', Object.keys(objs[0]).join(','));
const lk = new Map();
for (const o of objs) { const k = (o.title || '') + '|' + (o.artist || ''); lk.set(k, (lk.get(k) || 0) + 1); }
const ldup = [...lk.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
console.log('重名组:', ldup.length, '前10:', ldup.slice(0, 10).map(([k, n]) => k + ' x' + n).join(' ; '));

// --- trackdb.json ---
const tb = rd('trackdb.json');
if (tb) { try { const j = JSON.parse(tb); const k = Object.keys(j); console.log('\n=== trackdb.json 顶层键数:', k.length, '样例字段:', JSON.stringify(Object.keys(j[k[0]] || {})).slice(0, 300)); } catch (e) { console.log('trackdb parse fail', e.message, 'len', tb.length); } }
