/**
 * 4.0.25（用户口径 2026-12-10）：宿主会把「用法声明」复制成一份**用户级副本**——
 * `data\home\<bot>\worlds\netease-play\ENV_PROMPT.md`，然后一直读这份副本，
 * 插件升级、包里的 ENV_PROMPT.md 改小，它都不会跟着变。
 *
 * 现场：包里已经压到 220 字节，宿主里那份还是 11-24 种的 3,772 字节，
 * 模型照着旧说明去调早就删掉的 netease_play / netease_quiet，日志里全是 [unknown tool]。
 *
 * 口径（用户 2026-12-10，逐步收紧后的最终版）：
 *   ① **强制替换，不保留旧副本**（留旧文件反而让人以为改没改都无所谓；不强制，压缩永不生效）。
 *   ② **一台机器只替换一次**：换完落一个标记 `ENV_PROMPT.synced.json`（记下是哪一版换的）。
 *      以后**只要有这个标记就不替换了** —— 不管是 4.0.25 重启，还是升到 4.0.26、4.0.27，
 *      只要标记还在就一律不动（用户自己改过的内容也保留）。
 *   ③ 只有**找不到标记**的机器（老版本升上来、或标记被删）才会替换一次，然后写下标记。
 *
 * 只碰副本这一个文件，写失败只降级（照旧用宿主那份），不阻塞启动。
 */
import { join } from 'node:path';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { PKG_ROOT } from './python.js';

const FILE = 'ENV_PROMPT.md';
const MARK = 'ENV_PROMPT.synced.json';

/** 副本落点：botDir\worlds\netease-play\ENV_PROMPT.md */
export function copyPathOf(botDir) {
  if (!botDir) return '';
  return join(String(botDir), 'worlds', 'netease-play', FILE);
}

/** 标记落点：同目录 ENV_PROMPT.synced.json（记着“这个版本换过了”） */
export function markPathOf(botDir) {
  if (!botDir) return '';
  return join(String(botDir), 'worlds', 'netease-play', MARK);
}

/** 当前包版本号（标记的键） */
export function pkgVersion() {
  try {
    const j = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8'));
    return String((j && j.version) || '').trim();
  } catch { return ''; }
}

function countOf(text) {
  return String(text || '').replace(/\s+/g, '').length;
}

/**
 * 对齐宿主那份副本（同版本只做一次）。返回 {ok, why, wrote, before, after, version}。
 * why: noBotDir / noPkgFile / noCopy（宿主还没种，让它自己种）/ done（这版换过了）/ same / synced / fs
 */
export function syncEnvPromptCopy(botDir, opts = {}) {
  const log = typeof opts.log === 'function' ? opts.log : (m) => console.log(m);
  if (!botDir) return { ok: false, why: 'noBotDir', wrote: false };
  const mark = markPathOf(botDir);
  try {
    /* ① 有标记 → 这台机器已经换过一次，以后不管升到哪一版都不再动。
       这一支只 stat 一次标记文件，不读包内声明、不读宿主副本、不做内容对比。 */
    if (existsSync(mark)) {
      let stamped = '';
      try { stamped = String((JSON.parse(readFileSync(mark, 'utf8')) || {}).version || ''); } catch { stamped = '?'; }
      return { ok: true, why: 'done', wrote: false, version: stamped };
    }
    /* ② 到这下面才是“没换过的机器”，才需要读文件 */
    const src = join(PKG_ROOT, FILE);
    if (!existsSync(src)) return { ok: false, why: 'noPkgFile', wrote: false };
    const ver = opts.version || pkgVersion();
    const dir = join(String(botDir), 'worlds', 'netease-play');
    const dst = copyPathOf(botDir);
    /* ②-a 宿主还没种这份副本 → 让它自己种，不凭空造 */
    if (!existsSync(dst)) return { ok: true, why: 'noCopy', wrote: false, version: ver };
    const mine = readFileSync(src, 'utf8');
    const theirs = readFileSync(dst, 'utf8');
    mkdirSync(dir, { recursive: true });
    if (theirs.trim() === mine.trim()) {
      writeFileSync(mark, JSON.stringify({ version: ver, at: new Date().toISOString(), chars: countOf(mine), changed: false }) + '\n', 'utf8');
      return { ok: true, why: 'same', wrote: false, version: ver };
    }
    writeFileSync(dst, mine, 'utf8');
    writeFileSync(mark, JSON.stringify({ version: ver, at: new Date().toISOString(), chars: countOf(mine), before: countOf(theirs), changed: true }) + '\n', 'utf8');
    log(`[netease-play] 用法声明已强制替换宿主副本：${countOf(theirs)} 字 → ${countOf(mine)} 字（版本 ${ver}，只换这一次，旧版不留）`);
    return { ok: true, why: 'synced', wrote: true, before: countOf(theirs), after: countOf(mine), version: ver };
  } catch (e) {
    log(`[netease-play] 用法声明同步失败（继续用宿主那份）：${String((e && e.message) || e)}`);
    return { ok: false, why: 'fs', wrote: false, err: String((e && e.message) || e) };
  }
}
