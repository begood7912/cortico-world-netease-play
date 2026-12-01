/** 0.2.69 自测：播放器卡在 MPV·QQ 下的快照（音质档、榜单目录、变灰规则）。 */
import fs from 'node:fs';
import { playerSnapshot, playerSet, playerSetCharts } from './src/playerpanel.js';

const CONF = 'D:\\Programs\\Coopanion\\data\\home\\companion\\config.json';
const host = JSON.parse(fs.readFileSync(CONF, 'utf8'));
const cfg = { ...(host.worlds?.['netease-play'] || {}) };
cfg.playerBackend = 'mpv-qq';

const snap = playerSnapshot(cfg);
console.log('backend:', snap.backend, '| ready:', snap.ready);
console.log('players:', (snap.players || []).map((p) => `${p.id}=${p.label}`).join(' , '));
console.log('tier:', snap.tier, '| tiers:', (snap.tiers || []).map((t) => t.id).join('/'));
console.log('charts:', JSON.stringify({ title: snap.charts.title, max: snap.charts.max, groups: (snap.charts.groups || []).map((g) => `${g.label}:${(g.items || []).length}`), ids: snap.charts.ids }));
console.log('dim:', JSON.stringify(snap.dim));

// 切音质 + 勾榜（只改内存 cfg，不落盘）
const ctx = { save: () => {} };
const s1 = playerSet(ctx, cfg, { backend: 'mpv-qq', tier: 'flac' });
console.log('set tier:', JSON.stringify({ ok: s1.ok, tier: s1.tier, qqTier: cfg.qqTier, neteaseTier: cfg.neteaseTier, kugouTier: cfg.kugouTier }));
const s2 = playerSetCharts(ctx, cfg, { ids: ['26', '62', '58'] });
console.log('set charts:', JSON.stringify({ ok: s2.ok, ids: s2.ids, chainChartsQq: cfg.chainChartsQq, chainChartsKg: cfg.chainChartsKg, chainCharts: cfg.chainCharts }));
