import * as mpvio from "./src/mpvio.js";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const st = async (tag) => { const s = await mpvio.status(); console.log(tag, JSON.stringify({ playing: s && s.playing, pos: s && s.playlistPos, title: s && s.title, dur: s && s.duration })); };
await st("before");
const p = await fetch("http://127.0.0.1:58123/api/invoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ panel: "rank", method: "play", args: [{ title: "蜉蝣志", artist: "冀文刚", direct: true, hash: "B99A444425F8E1A628D2F841D7A5E731", mixSongId: "809462833", id: "809462833" }] }) }).then((r) => r.json());
console.log("play:", JSON.stringify({ ok: p.ok, title: p.title, message: p.message, ms: p.ms }));
for (const ms of [300, 700, 1000, 2000, 4000, 6000]) { await sleep(ms === 300 ? 300 : ms - (ms === 700 ? 300 : 0)); await st(`+${ms}ms`); }
