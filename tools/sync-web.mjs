/**
 * 把 webui/panel.js 内联进 webui/web.html（第一段 <script type="module">）。
 *
 * 为什么需要它：Coopanion 的面板页面和网页版用的都是 web.html ——
 * 宿主起 127.0.0.1:17788 的那个「web 面板」服务的也是这份文件，
 * 里面的面板代码是把 panel.js 整段内联进去的（`export default` 换成全局
 * `globalThis.__NPR_PANELS__`，第二个 script 再取它渲染）。
 * 所以**只改 panel.js 不改 web.html，界面上看到的还是旧代码**。
 *
 * 用法：node tools/sync-web.mjs
 */
import fs from 'node:fs';

const dir = new URL('../webui/', import.meta.url);
let pj = fs.readFileSync(new URL('panel.js', dir), 'utf8');
const marker = 'export default {';
const i = pj.indexOf(marker);
if (i < 0) throw new Error('panel.js 里找不到 `export default {`');
const inline = `${pj.slice(0, i)}globalThis.__NPR_PANELS__ = {${pj.slice(i + marker.length)}`.trimEnd();

let html = fs.readFileSync(new URL('web.html', dir), 'utf8');
const open = '<script type="module">';
const s = html.indexOf(open);
if (s < 0) throw new Error('web.html 里找不到第一段 <script type="module">');
const bodyStart = s + open.length;
const e = html.indexOf('</script>', bodyStart);
if (e < 0) throw new Error('web.html 第一段 script 没有闭合');

let out = `${html.slice(0, bodyStart)}${inline}\n${html.slice(e)}`;

/* CSS 也要一起同步：web.html 第一个 <style> 段就是 panel.css 的原样副本。
   只同步 JS 不同步 CSS，网页版刷新多少遍看到的还是旧样式（2026-12-24 踩到过）。 */
const css = fs.readFileSync(new URL('panel.css', dir), 'utf8');
const so = out.indexOf('<style>');
const se = so >= 0 ? out.indexOf('</style>', so) : -1;
if (so >= 0 && se > so) {
  out = `${out.slice(0, so + '<style>'.length)}${css}${out.slice(se)}`;
} else {
  console.warn('web.html 里没找到 <style>…</style>，CSS 未同步');
}

fs.writeFileSync(new URL('web.html', dir), out);
console.log(`同步完成：内联 ${inline.split('\n').length} 行 JS + panel.css ${css.split('\n').length} 行，web.html ${out.length} 字节`);
