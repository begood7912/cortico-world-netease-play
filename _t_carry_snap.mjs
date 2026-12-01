/**
 * 0.2.73 自测：卡①/卡⑤ 快照里到底带没带「点歌要的那几个键」。
 *
 * 只读快照，不点歌、不起播放器；playerBackend 用配置里的真值（QQ 就是 mpv-qq）。
 * 跑：node _t_carry_snap.mjs
 */
import fs from 'node:fs';
import { panelInvoke } from './src/panel.js';

const CONF = 'D:\\Programs\\Coopanion\\data\\home\\companion\\config.json';
const host = JSON.parse(fs.readFileSync(CONF, 'utf8'));
const cfg = { ...(host.worlds?.['netease-play'] || {}) };
const ctx = { invoke: async () => ({ ok: false }), persist: () => {} };

const snap = await panelInvoke(cfg, 'now', 'snapshot', {}, ctx, null);
const items = (snap && snap.recommend && snap.recommend.items) || [];
console.log('后端:', cfg.playerBackend, '| 卡① 候选:', items.length);
const one = items[0] || {};
console.log('样:', JSON.stringify({
  name: one.name, id: one.id, songId: one.songId,
  hash: one.hash, albumId: one.albumId, mixSongId: one.mixSongId,
  songmid: one.songmid, mediaMid: one.mediaMid, carry: one.carry,
}));

const wx = await panelInvoke(cfg, 'now', 'wx', 'snapshot', {}, ctx, null).catch((e) => ({ error: String(e && e.message) }));
const wit = (wx && wx.items) || [];
console.log('卡⑤ 已投:', wit.length, '| 带 carry:', wit.filter((x) => x && x.carry).length);
if (wit[0]) console.log('卡⑤ 样:', JSON.stringify({ name: wit[0].name, carry: wit[0].carry }));
