/* 自测：清库前提 —— 先准「谁在放、它的 ID 长什么样」，判不准就不扫。
   纯函数，不碰数据、不联网。 */
const { purgeKeyOf } = await import('./src/playerplay.js');

let pass = 0, fail = 0;
const ok = (got, want, name) => {
  if (String(got) === String(want)) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}  得到 "${got}"，应为 "${want}"`); }
};

console.log('\n[一] 后端身份对 → 取到可扫的 ID');
ok(purgeKeyOf('kugou', { sid: '27987399' }, {}), '27987399', '酷狗 MixSongID');
ok(purgeKeyOf('netease', { sid: '2730252226' }, {}), '2730252226', '网易云 songId');
ok(purgeKeyOf('qq', { sid: '1234567', songmid: '000mvdhJ0oXejQ' }, {}), '000mvdhJ0oXejQ', 'QQ 取 songmid 而非 songid');
ok(purgeKeyOf('qq', {}, { songmid: '0037sebg23jTFg' }), '0037sebg23jTFg', 'QQ songmid 从带过来的记录取');

console.log('\n[二] 形态不对 / 值不属于这个源 → 一律不扫');
ok(purgeKeyOf('kugou', { sid: 'C4904D4E3BBA872D41D3BDBF597E2B18' }, {}), '', '酷狗 32 位 hash 不当主键（库里主键是 MixSongID）');
ok(purgeKeyOf('netease', { sid: 'ab12cd34' }, {}), '', '网易云拿到字母串 → 不认');
ok(purgeKeyOf('qq', { sid: '1234567' }, {}), '', 'QQ 只有数字 songid、没 songmid → 不扫');
ok(purgeKeyOf('netease', { sid: '000mvdhJ0oXejQ' }, {}), '', '网易云这条拿到的是 QQ songmid → 明显串源，不扫');
ok(purgeKeyOf('kugou', { sid: '1' }, {}), '', '过短的值不认');

console.log('\n[三] 源本身判不准（空 / 客户端名 / 未知）→ 不扫');
ok(purgeKeyOf('', { sid: '27987399' }, {}), '', '源为空');
ok(purgeKeyOf('mpv-kugou', { sid: '27987399' }, {}), '', '传的是后端名而非源名');
ok(purgeKeyOf(undefined, { sid: '27987399' }, {}), '', '源未定义');

console.log('\n[四] 绝不拿调用方的 id/hash 兜底');
ok(purgeKeyOf('kugou', { sid: '' }, { id: '27987399', hash: '' }), '', 'r.sid 空时不用传入的 id 兜底');
ok(purgeKeyOf('netease', { sid: '' }, { id: '254574' }), '', '网易云 r.sid 空时不用传入的 id 兜底');

console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
