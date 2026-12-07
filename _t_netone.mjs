import * as mpvio from "./src/mpvio.js";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const body = { panel: "rank", method: "play", args: [{ title: "蜉蝣志 (烟嗓版)", artist: "萧砚晞", id: "3455006829", songId: "3455006829", source: "netease", forceBackend: "mpv-netease", direct: true }] };
const r = await fetch("http://127.0.0.1:58123/api/invoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((x) => x.json());
console.log("响应：", JSON.stringify({ ok: r.ok, backend: r.backend, message: String(r.message || "").slice(0, 80), ms: r.ms, reason: r.reason, error: r.error }));
for (const ms of [400, 1200, 3000, 5000]) { await sleep(ms); const s = await mpvio.status(); console.log(`+${ms}`, JSON.stringify({ playing: s && s.playing, pos: s && s.playlistPos, title: s && s.title, dur: s && s.duration })); }
