/** 临时诊断：离线打 userInfo.VipQueryServer / SRFVipQuery_V2，看能不能拿到会员到期。 */
import fs from 'node:fs';
import { qqCookieHeader, qqUin } from './src/qqpanel.js';

const host = JSON.parse(fs.readFileSync('D:\\Programs\\Coopanion\\data\\home\\companion\\config.json', 'utf8'));
const cfg = host.worlds['netease-play'];
const uin = qqUin(cfg);
console.log('uin:', uin, '| cookie 长度:', qqCookieHeader(cfg).length);

const body = {
  comm: { ct: 24, cv: 0, format: 'json', uin, platform: 'yqq.json' },
  vip: { module: 'userInfo.VipQueryServer', method: 'SRFVipQuery_V2', param: { uin_list: [uin] } },
};
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';

for (const host2 of ['https://u.y.qq.com/cgi-bin/musicu.fcg', 'https://u.y.qq.com/cgi-bin/musics.fcg']) {
  try {
    const r = await fetch(host2, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Referer: 'https://y.qq.com/',
        'User-Agent': UA,
        Cookie: qqCookieHeader(cfg),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    const t = await r.text();
    console.log('\n===', host2, r.status);
    console.log(t.slice(0, 1600));
  } catch (e) {
    console.log('\n===', host2, '失败：', String((e && e.message) || e));
  }
}
