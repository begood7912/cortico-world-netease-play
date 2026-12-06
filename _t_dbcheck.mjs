import { verifyAll } from './src/dbverify.js';
const r = await verifyAll({}, { which: 'queue', intervalMs: 150, limit: Number(process.argv[2] || 12) });
console.log('total', r.total, 'ok', r.ok, 'mismatch', r.mismatch.length, 'gone', r.gone.length, 'skipped', r.skipped.length);
for (const m of r.mismatch) console.log(' ✗串号', m.source, m.id || m.hash || m.songmid, '| 记录:', m.title + '/' + m.artist, '| 源里是:', m.actual && (m.actual.title + '/' + m.actual.artist));
for (const g of r.gone) console.log(' ?查不到', g.source, g.id || g.hash || g.songmid, '| 记录:', g.title + '/' + g.artist, '|', g.error);
