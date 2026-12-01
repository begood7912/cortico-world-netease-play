/** 快速扫一批 vip fcg 路径，看有没有 200 且带到期字段的。 */
import { qqFetchLogin, qqCookieHeader, qqGtk } from './src/qqpanel.js';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const cfg = {};
const f = await qqFetchLogin(null, cfg, { waitMs: 6000 });
if (!f.ok) { console.log('登录不可用'); process.exit(1); }
const ck = qqCookieHeader(cfg), uin = cfg.qqUin, gtk = qqGtk(cfg);

const paths = [
  '/vip/fcgi-bin/fcg_vip_center.fcg',
  '/vip/fcgi-bin/fcg_myvip.fcg',
  '/vip/fcgi-bin/fcg_vip_index.fcg',
  '/vip/fcgi-bin/fcg_get_vip_info.fcg',
  '/base/fcgi-bin/fcg_music_express_mobile3.fcg',
  '/vip/fcgi-bin/fcg_vip_user_center.fcg',
];
for (const p of paths) {
  for (const host of ['https://c.y.qq.com', 'https://c6.y.qq.com']) {
    const u = `${host}${p}?format=json&uin=${uin}&g_tk=${gtk}&platform=yqq`;
    try {
      const r = await fetch(u, { headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', Cookie: ck }, signal: AbortSignal.timeout(8000) });
      const t = await r.text();
      const mark = r.status === 200 ? (t.length < 40 ? '(空)' : '(有内容)') : '';
      console.log(`${r.status} ${String(t.length).padStart(6)}B ${mark}  ${host.replace('https://', '')}${p}`);
      if (r.status === 200 && t.length > 60) {
        const hits = [...t.matchAll(/"[^"]{0,20}(?:vip|expire|end|due)[^"]{0,20}"\s*:\s*"?[0-9A-Za-z:_\-\/ ]{0,26}/gi)].map((m) => m[0]);
        if (hits.length) console.log('     ' + hits.slice(0, 10).join('\n     '));
        else console.log('     ' + t.slice(0, 200).replace(/\s+/g, ' '));
      }
    } catch (e) { console.log(`ERR ${host}${p}: ${e.message}`); }
  }
}
