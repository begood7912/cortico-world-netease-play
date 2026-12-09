import fs from 'node:fs';
const cfgFile = 'D:\\Programs\\Coopanion\\data\\home\\companion\\config.json';
const j = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
const cfg = JSON.parse(JSON.stringify(j.worlds['netease-play']));
console.log('backend', cfg.playerBackend, 'kg ids', cfg.chainChartsKg, 'ne ids', cfg.chainCharts);

const chart = await import('file:///D:/Dev/coopanion-world-netease-play/src/chart.js');
const proc = await import('file:///D:/Dev/coopanion-world-netease-play/src/proc.js');
const charts = await import('file:///D:/Dev/coopanion-world-netease-play/src/charts.js');

// 1) 酷狗（当前播放后端是 mpv-kugou）
const kg = await chart.ensureChart(cfg, { force: true });
const kgSongs = (kg.charts || []).flatMap(c => c.songs || []);
console.log('酷狗 version', kg.version, 'songs', kgSongs.length, '第一首', JSON.stringify({ name: kgSongs[0] && kgSongs[0].name, pay320: kgSongs[0] && kgSongs[0].pay320, priv: kgSongs[0] && kgSongs[0].priv }));

// 2) 网易云（直接跑 py/chart.js，再按现在的记录格式落盘）
const ids = charts.parseChartIds(cfg.chainCharts);
const take = charts.fetchTakeOf(ids.length);
const r = await proc.runProc('chart', { payload: proc.payloadOf({ ids, take }) });
const out = proc.parseLastJson(r.out);
if (!out) { console.log('网易云取榜没解析出 JSON', r.spawnError || r.timedOut); process.exit(1); }
const rec = {
  at: Date.now(), version: 2, ok: !!out.ok, source: 'netease', ids, take,
  charts: Array.isArray(out.charts) ? out.charts : [],
  updateTime: Number(out.updateTime) || 0,
  error: String(out.error || ''),
  errors: Array.isArray(out.errors) ? out.errors : [],
};
chart.saveChart('D:\\Dev\\coopanion-world-netease-play\\data\\chart.json', rec);
const neSongs = rec.charts.flatMap(c => c.songs || []);
console.log('网易云 version', rec.version, 'ok', rec.ok, 'songs', neSongs.length, '第一首', JSON.stringify({ name: neSongs[0] && neSongs[0].name, fee: neSongs[0] && neSongs[0].fee }));

// 3) 校验落盘
const kgFile = JSON.parse(fs.readFileSync('D:\\Dev\\coopanion-world-netease-play\\data\\chart-kg.json', 'utf8'));
const neFile = JSON.parse(fs.readFileSync('D:\\Dev\\coopanion-world-netease-play\\data\\chart.json', 'utf8'));
const k0 = (kgFile.charts[0].songs || [])[0];
const n0 = (neFile.charts[0].songs || [])[0];
console.log('落盘校验 酷狗 v', kgFile.version, k0.name, 'pay320', k0.pay320, 'priv', k0.priv, 'price', k0.price);
console.log('落盘校验 网易云 v', neFile.version, n0.name, 'fee', n0.fee);
