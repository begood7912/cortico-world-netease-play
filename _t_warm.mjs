const {NeteasePlayWorld}=await import("./src/world.js");
const w=new NeteasePlayWorld({cfg:{ollamaUrl:"http://127.0.0.1:11434",embedModel:"bge-m3:latest"}});
console.log("world 构造成功，工具数", (w.tools?w.tools():[]).length);
await new Promise(r=>setTimeout(r,9000));
