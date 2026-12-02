/**
 * download.js 自测（不进包）：文件名规则、ID3v2.3 头、FLAC 块重排。
 * 不联网、不落盘、不碰 mpv —— 只验纯函数。
 */
import assert from 'node:assert/strict';
import { safeName, uniquePath, tagMp3, stripId3v2, tagFlac, dlStart, DL_DIR_DEFAULT, normDir } from './src/download.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 1) 文件名：Windows 非法字符全部换掉，歌手 - 歌名 顺序不变
assert.equal(safeName({ artist: '周杰伦', title: '晴天', id: '1' }), '周杰伦 - 晴天');
assert.equal(safeName({ artist: 'AC/DC', title: 'a:b*c?', id: '1' }), 'AC_DC - a_b_c_');
ok('文件名：非法字符替换 + 歌手在前');

// 2) 名字空了就退回 id，不能生成 ".mp3" 这种文件
assert.equal(safeName({ artist: '', title: '', id: '189001' }), '189001');
ok('文件名：空标题退回 id');

// 3) 重名自动加 (2)
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'npdl-'));
  const p1 = uniquePath(dir, 'A - B', 'mp3');
  fs.writeFileSync(p1, 'x');
  const p2 = uniquePath(dir, 'A - B', 'mp3');
  assert.ok(p1.endsWith('A - B.mp3'));
  assert.ok(p2.endsWith('A - B (2).mp3'));
  fs.rmSync(dir, { recursive: true, force: true });
  ok('重名文件加 (2)');
}

// 4) ID3：头 10 字节对，帧在，原文件内容跟在最后
{
  const body = Buffer.from('FAKE-MP3-FRAMES');
  const out = tagMp3(body, { title: '晴天', artist: '周杰伦', album: '叶惠美', track: 3, date: '2003-07-31' }, null);
  assert.equal(out.subarray(0, 3).toString('latin1'), 'ID3');
  assert.equal(out[3], 3, '版本 2.3');
  const size = ((out[6] & 0x7f) << 21) | ((out[7] & 0x7f) << 14) | ((out[8] & 0x7f) << 7) | (out[9] & 0x7f);
  const tx = out.subarray(10, 10 + size);
  assert.ok(tx.includes(Buffer.from('TIT2', 'latin1')), '有标题帧');
  assert.ok(tx.includes(Buffer.from('TALB', 'latin1')), '有专辑帧');
  assert.ok(out.toString('latin1').endsWith('FAKE-MP3-FRAMES'), '原始音频跟在标签后');
  // 再打一次不能套标签
  const twice = tagMp3(out, { title: '晴天', artist: '周杰伦', album: '叶惠美', track: 3 }, null);
  assert.equal(stripId3v2(twice).toString('latin1').endsWith('FAKE-MP3-FRAMES'), true);
  assert.equal(twice.subarray(0, 3).toString('latin1'), 'ID3');
  ok('ID3v2.3：头/帧/原文顺序，重复打标签不嵌套');
}

// 5) FLAC：STREAMINFO 仍在第 0 块，Vorbis Comment 进来，末尾音频原样
{
  const si = Buffer.alloc(34, 7);
  const siBlock = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00]), // type=0，长度 0（下面改写）
    si,
  ]);
  siBlock[1] = (si.length >> 16) & 0xff; siBlock[2] = (si.length >> 8) & 0xff; siBlock[3] = si.length & 0xff;
  const audio = Buffer.from('FRAMES-FRAMES');
  const flac = Buffer.concat([Buffer.from('fLaC', 'latin1'), Buffer.from([0x80, 0x00, 0x00, si.length]), si, audio]);
  const out = tagFlac(flac, { TITLE: '晴天', ARTIST: '周杰伦' }, null);
  assert.equal(out.subarray(0, 4).toString('latin1'), 'fLaC');
  assert.equal(out[4] & 0x7f, 0, '第一块还是 STREAMINFO');
  const b1len = out.readUIntBE(5, 3);
  const b1type = out[8 + b1len] & 0x7f;
  assert.equal(b1type, 4, '第二块是 Vorbis Comment');
  assert.ok(out.toString('utf8').includes('TITLE=晴天'));
  ok('FLAC：STREAMINFO 在前，Vorbis Comment 进来');
}

// 6) 不是 FLAC 就别改坏
{
  const junk = Buffer.from('NOT-A-FLAC');
  assert.equal(tagFlac(junk, { TITLE: 'x' }, null), junk);
  ok('非法 FLAC 原样返回');
}

// 7) 非网易云来源的数字 id 不能当 songId 用（酷狗 MixSongID / QQ songid 也是数字）
//    验证方式：只给 id 不给歌名，来源是 kugou —— 若 id 没被清掉就会真去下；清掉后应当场拒绝。
{
  const r = dlStart({}, { id: '123456789', title: '', artist: '', source: 'kugou' });
  assert.equal(r.ok, false, '没有歌名时应当场拒绝');
  assert.match(String(r.error), /不知道要下哪一首/);
  ok('非网易云来源的数字 id 被清掉（不会下成别人的歌）');
}

// 8) 下载目录：默认值、尾斜杠、重复分隔符、UNC
{
  assert.equal(DL_DIR_DEFAULT, 'D:\\陪听MP3');
  assert.equal(normDir('D:\\陪听MP3\\'), 'D:\\陪听MP3');
  assert.equal(normDir('E:\\\\音乐\\\\陪听'), 'E:\\音乐\\陪听');
  assert.equal(normDir('\\\\NAS\\music\\'), '\\\\NAS\\music');
  ok('下载目录归一（默认值/尾斜杠/重复分隔符/UNC）');
}

// 9) 路由：搜索页（panel='search'）也要能调到下载这三个方法
//    3.0.14 之前 dlStart 只写在 panel==='now' 分支里，搜索页点下载直接落空。
{
  const { panelInvoke } = await import('./src/panel.js');
  const r = await panelInvoke({}, 'search', 'dlStart', [{ title: '', artist: '', source: 'kugou' }]);
  assert.ok(!/没有 .* 这个方法/.test(String(r.error || '')), '搜索页不能报「没有 dlStart 这个方法」');
  assert.match(String(r.error || ''), /不知道要下哪一首/, '走到了 dlStart 自己的参数校验');
  const s = await panelInvoke({}, 'search', 'dlStatus', [{}]);
  assert.ok(typeof s.pct === 'number', '搜索页能读到下载状态');
  ok('搜索页也能调 dlStart / dlStatus（3.0.14 路由修复）');
}

console.log(`\ndownload 自测全部通过（${n} 项）`);
