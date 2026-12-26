/**
 * 出包（发布包）—— 照白名单铺一份 → 语法检查 → 扫闸门 → npm pack。
 *
 * 4.0.40 起日志口径变了：发布包**不再剥离日志**，所有日志统一走 `src/log.js`
 * 写进 `data/log/app.log`，只留 4 天（规则见 `docs/日志规则.md`）。
 * 所以这里只做「别把旧的多文件日志带出去」的检查，不做换空壳、不删代码块。
 *
 * 用法：node tools\make-package.mjs            → 铺 → 检查 → npm pack（成品落 dist）
 *      node tools\make-package.mjs --keep     → 保留暂存目录（调试用）
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const keep = process.argv.includes('--keep');
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
const STAGE = join(os.tmpdir(), 'coopanion-pack-' + stamp);

/* ---------- 1. 照 package.json 的 files 白名单铺一份 ---------- */
const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
const DIRS = ['src', 'py', 'webui', 'bin'];
/* 4.0.42：PUBLISH.md 是内部发版手册，不进发布包（用户口径「发版工作不公布出去」） */
const DOCS = ['describe.json', 'CHANGELOG.md', 'ENV_PROMPT.md', 'README.md', 'INSTALL.md', 'docs/日志规则.md'];
const SKIP = [/^py[\\/]_probe_/];

rmSync(STAGE, { recursive: true, force: true });
mkdirSync(STAGE, { recursive: true });

for (const d of DIRS) {
  const from = join(REPO, d);
  if (!existsSync(from)) continue;
  cpSync(from, join(STAGE, d), { recursive: true, filter: (p) => !SKIP.some((re) => re.test(relative(REPO, p))) });
}
for (const f of DOCS) {
  const from = join(REPO, f);
  if (!existsSync(from)) continue;
  const to = join(STAGE, f);
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to);
}
cpSync(join(REPO, 'package.json'), join(STAGE, 'package.json'));

/* ---------- 2. 闸门一：目录里不许再出现旧的多文件日志 ---------- */
const FORBID = [
  { re: /events\.jsonl/, why: '旧日志 events.jsonl' },
  { re: /external\.log/, why: '旧日志 external.log' },
  { re: /intent\.log|dl\.log|panel-durs\.log|vec\.log|mpv\.log|answer-log|identity-errors|lyricwin\.log/, why: '旧日志文件名' },
  { re: /--log-file/, why: 'mpv 落日志文件' },
];
/* 功能数据（不是日志）：向量库、待办队列、听歌采样标记；注释里的说明文字 */
const ALLOW = [/VEC_FILE/, /WANTS/, /MODE_FILE/, /\bnote:/];

const hits = [];
function scan(file) {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  let inBlock = false;
  lines.forEach((ln, i) => {
    const t = ln.trim();
    if (inBlock) { if (t.includes('*/')) inBlock = false; return; }
    if (t.startsWith('/*')) { if (!t.includes('*/')) inBlock = true; return; }
    if (t.startsWith('//') || t.startsWith('*')) return;
    if (ALLOW.some((re) => re.test(ln))) return;
    for (const f of FORBID) if (f.re.test(ln)) { hits.push(`${relative(STAGE, file)}:${i + 1} [${f.why}] ${ln.trim().slice(0, 120)}`); break; }
  });
}
function walk(dir, fn) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, fn);
    else if (/\.(js|mjs|ps1)$/.test(name)) fn(p);
  }
}
walk(STAGE, scan);

/* ---------- 3. 闸门二：每个 .js/.mjs 都要能过 node --check ---------- */
const syntaxBad = [];
(function check(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name); const st = statSync(p);
    if (st.isDirectory()) { check(p); continue; }
    if (!/\.(js|mjs)$/.test(name)) continue;
    try { execSync(`"${process.execPath}" --check "${p}"`, { cwd: STAGE, stdio: 'pipe' }); }
    catch (e) { syntaxBad.push(relative(STAGE, p) + ' :: ' + String(e.stderr || e.message).split(/\r?\n/).slice(0, 3).join(' | ').slice(0, 300)); }
  }
})(STAGE);

/* ---------- 4. 打 tgz（用 node 自带的 npm-cli，避开 npm.cmd 的路径陷阱），成品落 dist ---------- */
const NPM_CLI = join(process.execPath, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js');
let tgz = '';
let tgzOut = '';
try {
  tgz = execSync(`"${process.execPath}" "${NPM_CLI}" pack`, { cwd: STAGE, encoding: 'utf8' }).trim().split(/\r?\n/).pop();
  if (tgz) {
    mkdirSync(join(REPO, 'dist'), { recursive: true });
    tgzOut = join(REPO, 'dist', tgz);
    cpSync(join(STAGE, tgz), tgzOut);
  }
} catch (e) {
  console.error('npm pack 失败：', String(e.message || e));
}

/* ---------- 5. 报告 ---------- */
let files = 0; let bytes = 0;
(function count(d) {
  for (const name of readdirSync(d)) {
    const p = join(d, name); const st = statSync(p);
    if (st.isDirectory()) count(p); else { files++; bytes += st.size; }
  }
})(STAGE);

const report = {
  version: pkg.version,
  stage: STAGE,
  files,
  mb: Number((bytes / 1048576).toFixed(2)),
  log_mode: 'central: src/log.js -> data/log/app.log (keep 4d)',
  forbidden_hits: hits.length,
  hits: hits.slice(0, 40),
  syntax_errors: syntaxBad,
  tgz: tgzOut || '(未生成)',
  tgz_mb: tgzOut ? Number((statSync(tgzOut).size / 1048576).toFixed(2)) : 0,
};
console.log(JSON.stringify(report, null, 2));

if (!keep && !hits.length && !syntaxBad.length && tgzOut) rmSync(STAGE, { recursive: true, force: true });
if (hits.length || syntaxBad.length) process.exitCode = 1;
