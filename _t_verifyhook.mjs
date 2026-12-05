/** 验宿主端真挂了 schedulePlayVerify，且是**新口径**（4.0.0 检查后修）：
 *  点歌成功后 0.4 秒手动切下一首 —— 轮询会一直等不到目标，9 秒后只写一条
 *  play.verify（not-reached），**identity-errors 不许新增**（旧版本这里会误记 id-mismatch）。 */
import * as mpvio from "./src/mpvio.js";
import { readFileSync } from "node:fs";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mark = (() => { try { return readFileSync("data/identity-errors.jsonl", "utf8").trim().split("\n").length; } catch { return 0; } })();
const p = await fetch("http://127.0.0.1:58123/api/invoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ panel: "rank", method: "play", args: [{ title: "蜉蝣志", artist: "冀文刚", direct: true, forceBackend: "mpv-kugou", hash: "B99A444425F8E1A628D2F841D7A5E731", mixSongId: "809462833", id: "809462833" }] }) }).then((r) => r.json());
console.log("点歌：", JSON.stringify({ ok: p.ok, message: p.message, ms: p.ms }));
await sleep(400);
const n = await mpvio.next();
console.log("手动切下一首：", JSON.stringify(n));
await sleep(9000);
const s = await mpvio.status();
console.log("现在在放：", JSON.stringify({ title: s && s.title, dur: s && s.duration }));
const all = (() => { try { return readFileSync("data/identity-errors.jsonl", "utf8").trim().split("\n").filter(Boolean); } catch { return []; } })();
console.log("identity-errors 行数：", mark, "→", all.length);
for (const l of all.slice(mark)) console.log("新增：", l);
console.log(all.length === mark ? "✔ 新口径：切走后没写 identity-errors" : `✗ 仍写了 ${all.length - mark} 条`);
