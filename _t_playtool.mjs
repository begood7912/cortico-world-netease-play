/**
 * 0.2.66：「这一首指定音源」不许改默认音源 —— 口径回归。
 *
 * 现场：用户同意 AI「从网易云播放」这首，AI 去调了 netease_source，
 * 结果 playerBackend 从 mpv-kugou 被改成了 mpv-netease（默认源被动变了）。
 * 现在改成 netease_play 传 source，只影响这一次；这个测试守住映射和工具口径。
 */
import assert from 'node:assert/strict';

const { perCallBackend, PLAY_DECL, SOURCE_DECL } = await import('./src/tools.js');

let pass = 0;
const ok = (cond, name) => { assert.ok(cond, name); pass += 1; console.log(`  ✓ ${name}`); };

ok(perCallBackend('netease') === 'mpv-netease', 'source=netease → MPV·网易云');
ok(perCallBackend('kugou') === 'mpv-kugou', 'source=kugou → MPV·酷狗');
ok(perCallBackend(' KUGOU ') === 'mpv-kugou', '大小写和空格都认');
ok(perCallBackend('mpv-kugou') === 'mpv-kugou', '直接给后端 id 也认');
ok(perCallBackend('') === '', '没指定 → 空（走默认音源）');
ok(perCallBackend('netease-client') === '', '客户端档不接受一次性指定，别偷偷拉客户端');
ok(perCallBackend(undefined) === '', 'undefined 不炸');

const props = PLAY_DECL.parameters.properties;
ok(props.source && Array.isArray(props.source.enum), 'netease_play 有 source 参数');
ok(props.source.enum.includes('netease') && props.source.enum.includes('kugou'), 'source 认两个音源');
ok(/默认音源不变|默认音源没改/.test(String(props.source.description)), 'source 的说明写明「默认音源不变」');

const sd = String(SOURCE_DECL.description);
ok(/会改「以后默认/.test(sd) || /会改"以后默认/.test(sd), 'netease_source 说清它会改默认');
ok(/不要\*\*用这个工具|不要.*用这个工具/.test(sd), 'netease_source 明说「单首指定不要用它」');

console.log(`\n全部通过：${pass} 项`);
