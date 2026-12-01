/** 临时诊断 4：用浏览器里那串完整 KuGoo cookie（含 KugooPwd）离线打 roleinfo，确认鉴权到底靠哪个字段。 */
import fs from 'node:fs';

const host = JSON.parse(fs.readFileSync('D:\\Programs\\Coopanion\\data\\home\\companion\\config.json', 'utf8'));
const cfg = host.worlds['netease-play'];
const { kugouUserid: userid, kugouToken: token, kugouMid: mid, kugouDfid: dfid } = cfg;

const PWD = 'C97A0F64754E6BBB96148F1B03F50529';
const URL0 = 'https://vip.kugou.com/recharge/roleinfo';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';

async function tryOne(name, cookie) {
  try {
    const r = await fetch(`${URL0}?n=${Math.random()}`, {
      headers: { 'User-Agent': UA, Referer: 'https://vip.kugou.com/', Cookie: cookie },
      signal: AbortSignal.timeout(8000),
    });
    const t = await r.text();
    let j = null;
    try { j = JSON.parse(t); } catch { /* ignore */ }
    console.log(`[${name}] ${r.status} →`, j ? `errno=${j.errno} vipEnd=${j.vipEndTime || '-'} raw=${j.rawVipEndTime || '-'} music=${j.musicEndTime || '-'} role=${j.role}` : t.slice(0, 160));
  } catch (e) { console.log(`[${name}] 失败：${String((e && e.message) || e)}`); }
}

await tryOne('完整 KuGoo（含 Pwd/t）', `kg_mid=${mid}; kg_dfid=${dfid}; KuGoo=KugooID=${userid}&KugooPwd=${PWD}&NickName=%u0062%u0065%u0067%u006f%u006f%u0064%u0032&RegState=1&RegFrom=&t=${token}`);
await tryOne('去掉 KugooPwd，留 t', `kg_mid=${mid}; kg_dfid=${dfid}; KuGoo=KugooID=${userid}&t=${token}`);
await tryOne('反向：只留 Pwd 不留 t', `kg_mid=${mid}; kg_dfid=${dfid}; KuGoo=KugooID=${userid}&KugooPwd=${PWD}`);
await tryOne('KuGoo 全串但 Pwd 改坏', `kg_mid=${mid}; kg_dfid=${dfid}; KuGoo=KugooID=${userid}&KugooPwd=00000000000000000000000000000000&t=${token}`);
