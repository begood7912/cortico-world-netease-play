/** 临时诊断 3：不靠浏览器，只用配置里的 userid/token 试几种写法，看 roleinfo 认哪一种。 */
import fs from 'node:fs';

const host = JSON.parse(fs.readFileSync('D:\\Programs\\Coopanion\\data\\home\\companion\\config.json', 'utf8'));
const cfg = host.worlds['netease-play'];
const { kugouUserid: userid, kugouToken: token, kugouMid: mid, kugouDfid: dfid } = cfg;
console.log('userid', userid, 'token', String(token).slice(0, 10), 'mid', mid);

const URL0 = 'https://vip.kugou.com/recharge/roleinfo';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';

async function tryOne(name, { cookie = '', query = '' } = {}) {
  const url = `${URL0}?n=${Math.random()}${query}`;
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, Referer: 'https://vip.kugou.com/', ...(cookie ? { Cookie: cookie } : {}) },
      signal: AbortSignal.timeout(8000),
    });
    const t = await r.text();
    let j = null;
    try { j = JSON.parse(t); } catch { /* 非 JSON */ }
    console.log(`[${name}] ${r.status} →`, j ? `errno=${j.errno} vipEnd=${j.vipEndTime || '-'} raw=${j.rawVipEndTime || '-'}` : t.slice(0, 160));
  } catch (e) {
    console.log(`[${name}] 失败：${String(e && e.message || e)}`);
  }
}

await tryOne('无 cookie');
await tryOne('KuGoo 只 ID+t', { cookie: `KuGoo=KugooID=${userid}&t=${token}` });
await tryOne('KuGoo 加 mid/dfid', { cookie: `kg_mid=${mid}; kg_dfid=${dfid}; KuGoo=KugooID=${userid}&t=${token}` });
await tryOne('userid/token 分号', { cookie: `userid=${userid}; token=${token}` });
await tryOne('query 参数', { query: `&userid=${userid}&token=${token}` });
