/**
 * 陪听 · 面板前端（两个页签）。
 *
 * 契约：默认导出 { panels: { <id>: { mount(ctx) } } }。
 *   ctx.root    唯一挂载点
 *   ctx.ui      宿主组件库
 *   ctx.invoke  打到 World 的 panelInvoke
 *   ctx.interval 宿主管的定时器 —— **不要用裸 setInterval**，切页时宿主清不掉
 *
 * 几个已经踩过的坑，改的时候别踩回去：
 *   1. sheet / segmented / table 返回 {el,...}；button / chip / msgline / statgrid
 *      返回的是**元素本身**，没有 .el。
 *   2. button 的样式参数叫 variant（'plain' | 'primary' | 'danger'），不叫 tone。
 *   3. 默认口径是「按听歌次数」，选择用 localStorage 记住，不再每次跳回去。
 */

const PREFS_KEY = 'netease-play.rank';

/* 4.0.33（用户口径「边框取主题色」）：本机网页版自己跑在 127.0.0.1:58123，拿不到宿主
   注入的主题变量，所以问后台要一份（/api/theme，读的是 theme.json，跟歌词窗同一口径），
   再把 accent / ink / line 这些写成 CSS 变量。宿主面板里没这个接口，直接跳过。
   2026-12-11（用户口径「换色了这边没跟随刷新」）：光在页面露出来时取一次不够 ——
   他在设置页改完颜色，页面还挂在屏幕上就一直不变。改成每 6 秒问一次（纯本地请求），
   只在不隐藏时问，回包跟上次一样就什么都不做。 */
(() => {
  try {
    if (!/^https?:$/.test(String(location.protocol || ''))) return;
    const applyVars = (t) => {
      if (!t || !t.ok) return;
      const root = document.documentElement;
      const set = (k, v) => { if (v) root.style.setProperty(k, v); };
      set('--accent', t.accent);
      set('--accent-2', t.accent2);
      set('--on-accent', t.onAccent);
      set('--ink', t.ink);
      set('--ink-soft', t.inkSoft);
      set('--ink-dim', t.inkDim);
      set('--line', t.line);
      set('--paper', t.paper);
      set('--sheet', t.sheet);
      if (t.dark) root.classList.add('theme-dark'); else root.classList.remove('theme-dark');
    };
    let lastSig = '';
    const load = () => {
      if (document.hidden) return;
      /* 4.0.45：本机接口要令牌了（webapi 回页面时注入 window.__NPR_TOKEN__）；
         宿主面板里没有这个变量，自然不带，走兜底色。 */
      const tok = String(globalThis.__NPR_TOKEN__ || '');
      fetch('/api/theme', { cache: 'no-store', headers: tok ? { 'x-cortico-token': tok } : {} })
        .then((r) => r.json())
        .then((t) => {
          const sig = JSON.stringify(t || {});
          if (sig === lastSig) return;
          lastSig = sig;
          applyVars(t);
        })
        .catch(() => { });
    };
    void load();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void load(); });
    setInterval(load, 6000);
  } catch { /* 拿不到就按兜底色走 */ }
})();

/** 读上次选的口径；读不到就用默认（听歌次数）。 */
function loadPrefs() {
  const fallback = { view: 'tracks', metric: 'listen' };
  try {
    const raw = globalThis.localStorage?.getItem(PREFS_KEY);
    if (!raw) return fallback;
    const j = JSON.parse(raw);
    return {
      view: j.view === 'artists' ? 'artists' : 'tracks',
      metric: j.metric === 'request' ? 'request' : 'listen',
    };
  } catch {
    return fallback;
  }
}

function savePrefs(p) {
  try {
    globalThis.localStorage?.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* 隐私模式 / 配额满了：记不住就算了，不该影响点击 */
  }
}

/**
 * 点歌载荷的唯一出口（0.2.73）。
 *
 * 以前卡① 和卡片5 各写一份：卡① 记得带酷狗 hash/albumId，卡片5 只带 songId；
 * QQ 的 songmid/mediaMid 两边都没带 —— 于是 QQ 榜点歌每次白跑一次搜索（1~1.5 秒，还可能挑错版本）。
 *
 * 现在后端在快照里给每一项附一个 `carry`（`playspec.carryIds` 的结果：各家点歌要的全部键），
 * 这里原样铺开就行。以后加平台，后端 `SOURCES` 里登记什么字段，前端自动跟着传，不用改这里。
 *
 * 注意：`title` 必须 `title || name` —— 卡①/卡片5 的条目只有 `name`，以前只传 `title`
 * 等于没给歌名（后端直接回「没给歌名」）。
 */
/**
 * 4.0.27（用户口径 2026-12-12）：「点击时先看当前音源有没有 ID，有就直接用，没有才走搜索。」
 * 传入一条歌（可能带顶层键、也可能只带 plats/ carry），返回**这一家自己的** id + carry：
 *   · QQ   → songmid + mediaMid（榜单里的 id 是十进制 songid，不能当 songmid 用）
 *   · 酷狗 → hash + albumId + mixSongId
 *   · 网易云 → id
 * 三个都取不到就返回空，调用方自然落到「按歌名歌手搜索」。
 */
function idsForSource(it, s) {
  const o = it || {};
  const c = (o.carry && typeof o.carry === 'object') ? o.carry : {};
  const pick = (...vals) => {
    for (const v of vals) {
      const t = String(v == null ? '' : v).trim();
      if (t) return t;
    }
    return '';
  };
  if (s === 'qq') {
    const songmid = pick(o.songmid, c.songmid);
    const mediaMid = pick(o.mediaMid, c.mediaMid);
    const m = /^\d+$/.test(pick(o.id)) ? '' : pick(o.id);
    const mid = songmid || m;
    return mid ? { id: mid, carry: { songmid: mid, mediaMid } } : { id: '', carry: {} };
  }
  if (s === 'kugou') {
    const hash = pick(o.hash, c.hash);
    const albumId = pick(o.albumId, c.albumId);
    const mixSongId = pick(o.mixSongId, c.mixSongId, o.id);
    if (!hash && !mixSongId) return { id: '', carry: {} };
    return { id: mixSongId || hash, carry: { hash, albumId, mixSongId } };
  }
  if (s === 'qishui') {
    /* 汽水只要那串数字 track_id（页面里可能叫 id / qsId）。 */
    const id = pick(o.qsId, o.id);
    if (!/^\d{6,}$/.test(id)) return { id: '', carry: {} };
    return { id, carry: { id, qsId: id } };
  }
  const id = pick(o.id, c.id);
  return id ? { id, carry: { id } } : { id: '', carry: {} };
}

const PLAY_ID_KEYS = ['id', 'hash', 'albumId', 'mixSongId', 'highHash', 'sqHash', 'songmid', 'mediaMid', 'qsId'];

function playArgsOf(item, extra = {}) {
  const it = item || {};
  /* 0.2.75：`carry` 是后端给的全量键，但**不是每个来源都有这一层**（AI 候选、老的缓存条目只在顶层带）。
     两层都铺：顶层先铺、carry 后铺 —— carry 是快照那一刻的权威值，有就盖掉顶层的。 */
  const top = {};
  for (const k of PLAY_ID_KEYS) if (it[k] != null && it[k] !== '') top[k] = it[k];
  return {
    ...top,
    ...(it.carry || {}),
    title: it.title || it.name || '',
    artist: it.artist || '',
    songId: it.songId || it.id || '',
    ...extra,
  };
}

/**
 * 0.2.59：宿主 `ui.toast` 只活 2 秒（CSS 动画 1.9 秒），而且面板重绘时会提前消失
 * （实测 0.3 秒就看不见了）。用户口径：2 秒看不全，提示要留 3 秒。
 * 这里自己往 `document.body` 上挂一个，卡片怎么重绘都不影响它；连续来两条就替换内容、重新计时。
 */
let npToastEl = null;
let npToastTimer = 0;
let npToastGone = 0;
let npToastLeft = 0;
let npToastAt = 0;
let npToastOn = false;

function clearToastTimers() {
  clearTimeout(npToastTimer);
  clearTimeout(npToastGone);
  npToastTimer = 0;
  npToastGone = 0;
}

function hideToast() {
  clearToastTimers();
  npToastOn = false;
  if (!npToastEl) return;
  npToastEl.classList.remove('show');
  const el = npToastEl;
  npToastEl = null;
  npToastGone = setTimeout(() => { if (el.isConnected) el.remove(); }, 200);
}

/** 0.2.62（用户口径）：3 秒不变，**鼠标悬在提示上看它的时候就不消失**；移开接着走剩下的时间。 */
function startToastTimer(ms) {
  clearToastTimers();
  npToastLeft = Math.max(0, ms);
  npToastAt = Date.now();
  const tick = () => {
    if (!npToastEl) return;
    npToastTimer = setTimeout(() => { hideToast(); }, Math.max(0, npToastLeft));
  };
  tick();
}

function pauseToast() {
  if (!npToastEl || !npToastTimer) return;
  clearTimeout(npToastTimer);
  npToastTimer = 0;
  npToastLeft = Math.max(0, npToastLeft - (Date.now() - npToastAt));
}

function resumeToast() {
  if (!npToastEl || npToastTimer) return;
  npToastAt = Date.now();
  npToastTimer = setTimeout(() => { hideToast(); }, Math.max(0, npToastLeft));
}

/**
 * 0.2.62：提示框可以带**一个按钮**（`action = { label, onClick }`）。
 * 用来接「这首歌在酷狗放不了，但网易云能放」—— 点一下立刻换源播，不用等客户端。
 */
function toast(message, kind, action) {
  const text = message == null ? '' : String(message);
  if (!text && !action) return;
  if (!npToastEl || !npToastEl.isConnected) {
    npToastEl = document.createElement('div');
    npToastEl.addEventListener('mouseenter', pauseToast);
    npToastEl.addEventListener('mouseleave', resumeToast);
    document.body.appendChild(npToastEl);
  }
  npToastEl.className = kind === 'bad' ? 'np-toast bad' : 'np-toast';
  npToastEl.replaceChildren();
  const span = document.createElement('span');
  span.className = 'np-toast-txt';
  span.textContent = text;
  npToastEl.appendChild(span);
  if (action && action.label) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'np-toast-btn';
    btn.textContent = action.label;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      hideToast();
      try { if (action.onClick) action.onClick(); } catch { /* 点一下没成不该炸掉面板 */ }
    });
    npToastEl.appendChild(btn);
  }
  void npToastEl.offsetWidth; // 让 transition 每次从头走
  npToastEl.classList.add('show');
  npToastOn = true;
  startToastTimer(3000);
}

const SOURCE_NAME = { netease: '网易云', kugou: '酷狗' };

/** 点了「换源放」：只走 MPV，不拉客户端、不等客户端起来。 */
async function playAltFromToast(r, invoke, zh) {
  const alt = r && r.alt;
  if (!alt) return;
  const name = SOURCE_NAME[String(alt.kind || '')] || '另一源';
  toast(zh ? `正在换${name}放…` : 'Switching source…', 'ok');
  try {
    const res = await invoke('play', [{
      title: alt.title || r.title,
      artist: alt.artist || r.artist,
      songId: alt.id || alt.hash || '',
      id: alt.id || '',
      hash: alt.hash || '',
      highHash: alt.highHash || '',
      sqHash: alt.sqHash || '',
      albumId: alt.albumId || '',
      mixSongId: alt.mixSongId || '',
      /* 0.2.75：换到 QQ 时这两个 mid 也得跟着走，否则落到盲搜。 */
      songmid: alt.songmid || '',
      mediaMid: alt.mediaMid || '',
      source: alt.kind || '',
      /* 换源按钮给的就是另一端能放的那一条（有明确 ID）—— 同样只按 ID 放，别再搜。 */
      direct: Boolean(alt.id || alt.hash || alt.songmid),
      forceBackend: alt.backend
        || (alt.kind === 'netease' ? 'mpv-netease' : (alt.kind === 'qq' ? 'mpv-qq' : 'mpv-kugou')),
    }]);
    if (res && res.ok) toast(res.message || (zh ? `已换${name}放` : 'Playing'), 'ok');
    else toast((res && (res.error || res.message)) || (zh ? `换${name}也没放成` : 'Failed'), 'bad');
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), 'bad');
  }
}

/** 0.2.92：把底层原始报错（尤其 `signal is aborted without reason`）翻成一句人话。 */
function friendlyErr(msg, zh) {
  const s = String(msg == null ? '' : msg).trim();
  if (!s) return zh ? '没成功，再试一次' : 'Failed — try again';  if (/abort|aborted/i.test(s)) {
    return zh ? '这次请求被中断了（可能是刚切页/重连），再点一次' : 'Request interrupted — try again';
  }
  if (/ETIMEDOUT|timeout/i.test(s)) return zh ? '等太久超时了，再点一次' : 'Timed out — try again';
  /* 后端「搜不到完全对得上的版本，请按候选定准歌名/歌手」是留给 AI 的话（让它拿候选重调），
     不该念给用户听。页面上点歌本来就带 ID，真会走到这里只剩「这条没资源」。 */
  if (/请按候选定准歌名|没有完全对得上的版本/.test(s)) {
    return zh ? '这一版没有可播的资源，换一个音源试试' : 'No playable source for this version';
  }
  return s;
}

/** 2026-12-06（用户口径）：在「网易云 / 酷狗 / QQ」某一栏点歌失败时，别把后端的原始报错
 *  （「这一版没有酷狗 hash，放不了」）念给用户听，直接说清两件事：
 *  这个源没有这首歌 / 这个源要 VIP，然后让他换其他源。 */
const FAIL_SRC_NAME = { netease: '网易云', kugou: '酷狗', qq: 'QQ音乐', qishui: '汽水' };
function explainFail(msg, srcWant, zh) {
  const s = String(msg == null ? '' : msg).trim();
  if (!srcWant || !FAIL_SRC_NAME[srcWant]) return friendlyErr(s, zh);
  const nm = FAIL_SRC_NAME[srcWant];
  /* 4.0.42：整行按当前源去搜、但没搜到完全一致的版本 —— 也要说成「这一家没有」，
     别把后端留给 AI 的那句「请按候选定准歌名」念给用户。 */
  if (/请按候选定准歌名|没有完全对得上的版本|搜不到完全一致/i.test(s)) {
    return zh ? `${nm}没搜到完全一致的版本，请选其他源播放` : `${nm} has no exact match — pick another source`;
  }
  if (/VIP|会员|版权|试听|付费|不能播|无法播放/i.test(s)) {
    return zh ? `${nm}这个源要 VIP / 版权受限，请选其他源播放` : `${nm} needs VIP / is restricted — pick another source`;
  }
  if (/没有|搜不到|缺|放不了|不存在|no such|not found/i.test(s)) {
    return zh ? `${nm}没有这首歌，请选其他源播放` : `${nm} has no such track — pick another source`;
  }
  return friendlyErr(s, zh);
}

/** 点歌结果统一出口：失败且另一源能放 → 提示框上挂「换源放」按钮。
 *  `via`（4.0.0 用户口径）：这一首是用什么放起来的，如 `MPV · 酷狗`。
 *  给了就用它当成功文案 —— 点歌后弹一条「正在用 MPV · 酷狗 播放」，3 秒即走。 */
function showPlayResult(r, invoke, zh, via, srcWant) {
  const ok = !!(r && r.ok);
  const viaName = String(via == null ? '' : via).trim();
  const msg = (ok && viaName)
    ? (zh ? `正在用 ${viaName} 播放` : `Playing via ${viaName}`)
    : ((r && (r.message || r.error))
      || (ok ? (zh ? '已开始播放' : 'Playing') : (zh ? '播放失败' : 'Failed')));
  /* 后端附带的一条提醒（如「QQ 登录态过期，只能试听 60 秒」）：
     单独再弹一次，别被上面那条「已开始播放」盖掉；语音由后端自己念。 */
  if (r && r.notice && r.notice.text) {
    setTimeout(() => toast(String(r.notice.text), 'bad'), 80);
  }
  /* 在某一栏点歌失败 → 统一说「本源没有这首歌 / 要 VIP，请选其他源播放」 */
  const failText = (m) => (srcWant ? explainFail(m, srcWant, zh) : friendlyErr(m, zh));
  if (!ok && r && r.alt) {
    toast(failText((r && (r.error || r.message)) || msg), 'bad', {
      label: r.altLabel || (zh ? `换${SOURCE_NAME[String(r.alt.kind || '')] || '源'}放` : 'Switch source'),
      onClick: () => { void playAltFromToast(r, invoke, zh); },
    });
    return;
  }
  toast(ok ? msg : failText(msg), ok ? 'ok' : 'bad');
}

/** 共用的「音乐控件」= 陪听记忆页右下角那条 QQ 风格播放条。
 *  排行榜页直接把它搬过来用（4.0.23 用户口径）：外观、动作、队列抽屉、下载进度都一套。
 *  opts.loadCovers: 软件页签里把 CDN 图换成 dataURL 的加载器（网页里不用传，直接 src）。
 *  返回 { player, mask, panel, paint, sync }，调用方把三个 DOM 挂进自己的布局即可。
 */
function createPlayerBar(ctx, opts = {}) {
  const zh = String(ctx.language ?? 'zh').toLowerCase().startsWith('zh');
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, cls, txt) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (txt != null) n.textContent = String(txt);
    return n;
  };
  const ic = (paths, size = 15, filled = false) => {
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('width', String(size));
    s.setAttribute('height', String(size));
    s.setAttribute('fill', filled ? 'currentColor' : 'none');
    s.setAttribute('stroke', filled ? 'none' : 'currentColor');
    s.setAttribute('stroke-width', '1.8');
    s.setAttribute('stroke-linecap', 'round');
    s.setAttribute('stroke-linejoin', 'round');
    for (const d of paths) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      s.appendChild(p);
    }
    return s;
  };
  const fmtClock = (sec) => {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const PALETTE = [
    ['#e8efff', '#3b6ad6'], ['#e6f7ef', '#1f9d63'], ['#fff1e3', '#c9741a'],
    ['#fdeaf1', '#c2386f'], ['#efe9ff', '#6748c9'], ['#e9f4fb', '#2277a8'],
  ];
  const letterColors = (t) => {
    const s = String(t || '♪');
    let h = 0;
    for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) % 997;
    return PALETTE[h % PALETTE.length];
  };

  let cur = null;
  let coverUrl = '';
  const coverCache = new Map();          // url → dataUrl（软件页签）
  const coverQueue = [];
  const coverTries = new Map();          // url → 试了几次（失败的最多再补两轮）
  let barSet = null;                     // 播放条左封面当前的贴图函数
  let barUrl = '';                       // 那块封面在等哪个 URL
  let coverBusy = false;
  const paintCover = (box, letterEl, url) => {
    const u = String(url || '');
    const [bg, fg] = letterColors(String((cur && cur.title) || '♪'));
    box.style.background = bg;
    box.style.color = fg;
    if (!u) { letterEl.textContent = (cur && cur.title ? String(cur.title).slice(0, 1) : '♪'); return; }
    letterEl.textContent = (cur && cur.title ? String(cur.title).slice(0, 1) : '♪');
    let img = box.querySelector('img.npr-cvi');
    const set = (src) => {
      if (!img) {
        img = document.createElement('img');
        img.className = 'npr-cvi';
        img.alt = '';
        img.addEventListener('load', () => img.classList.add('on'), { once: true });
        box.append(img);
      }
      img.src = src;
    };
    if (typeof opts.loadCovers !== 'function') { set(u); return; }
    if (coverCache.has(u)) { set(coverCache.get(u)); return; }
    /* 2026-12-09：取回来的图直接贴到这块 img 上，别等下一轮重画；
       没取到的地址最多再补两轮（以前失败就永远留首字） */
    barSet = set;
    barUrl = u;
    if (!coverQueue.includes(u)) coverQueue.push(u);
    flushCoverQueue();
  };
  const flushCoverQueue = () => {
    if (coverBusy || !coverQueue.length || typeof opts.loadCovers !== 'function') return;
    coverBusy = true;
    const batch = coverQueue.splice(0, 20);
    Promise.resolve(opts.loadCovers(batch)).then((by) => {
      for (const [u, d] of Object.entries(by || {})) {
        coverCache.set(u, d);
        if (barSet && barUrl === u) barSet(d);
      }
      for (const u of batch) {
        if (coverCache.has(u)) continue;
        const n = (coverTries.get(u) || 0) + 1;
        coverTries.set(u, n);
        if (n <= 2 && !coverQueue.includes(u)) coverQueue.push(u);
      }
    }).catch(() => {}).finally(() => { coverBusy = false; flushCoverQueue(); });
  };

  /* ---------- 播放条 ---------- */
  const player = el('div', 'npr-player');
  const pLeft = el('div', 'npr-pleft');
  const pCv = el('div', 'npr-pcv');
  const pCvLetter = el('span', 'npr-cvl', '♪');
  pCv.append(pCvLetter);
  const pMeta = el('div', 'npr-pmeta');
  const pNm = el('div', 'npr-pnm', zh ? '没在放歌' : 'Nothing playing');
  const pAr = el('div', 'npr-par', '');
  /* 4.0.41（用户口径 2026-12-25）：两颗标签的样式分工要固定 ——
     第一颗是「当前选择的源」，用白底白框那款（npr-psrc2）；第二颗是「实际播放的源」，用带底色那款（npr-psrc）。 */
  const pSrcTag = el('span', 'npr-psrc2', '');
  const pSrcTag2 = el('span', 'npr-psrc', '');
  const pSub = el('div', 'npr-psub');
  const pNmRow = el('div', 'npr-pnmrow');
  pNmRow.append(pNm, pAr);
  pSub.append(pSrcTag, pSrcTag2);
  pMeta.append(pNmRow, pSub);
  pLeft.append(pCv, pMeta);

  const pMid = el('div', 'npr-pmid');
  const pBtns = el('div', 'npr-pbtns');
  const pMode = el('button', 'npr-icobtn');
  pMode.type = 'button';
  pMode.title = zh ? '播放模式' : 'Mode';
  pMode.append(ic(['M16 4l3 3-3 3', 'M4 7h4c4 0 5 10 9 10h2', 'M16 20l3-3-3-3', 'M4 17h4'], 20));
  const pPrev = el('button', 'npr-icobtn');
  pPrev.type = 'button';
  pPrev.title = zh ? '上一首' : 'Previous';
  pPrev.append(ic(['M18 6v12L8 12z', 'M6 6v12'], 20));
  const pPlay = el('button', 'npr-pplay');
  pPlay.type = 'button';
  pPlay.title = zh ? '播放 / 暂停' : 'Play / Pause';
  const pIconPlay = ic(['M8 5.5v13l11-6.5z'], 20, true);
  const pIconPause = ic(['M8 5.5h3.2v13H8z', 'M13.2 5.5h3.2v13h-3.2z'], 20, true);
  pPlay.append(pIconPlay, pIconPause);
  pIconPause.style.display = 'none';
  const pNext = el('button', 'npr-icobtn');
  pNext.type = 'button';
  pNext.title = zh ? '下一首' : 'Next';
  pNext.append(ic(['M6 6v12l10-6z', 'M18 6v12'], 20));
  pBtns.append(pMode, pPrev, pPlay, pNext);

  const pProg = el('div', 'npr-prog');
  const pCurT = el('span', 'npr-pt', '0:00');
  const pBarEl = el('div', 'npr-pbar');
  const pFill = el('i', '');
  const pDot = el('b', '');
  pBarEl.append(pFill, pDot);
  const pDurT = el('span', 'npr-pt', '0:00');
  pProg.append(pCurT, pBarEl, pDurT);
  pMid.append(pBtns, pProg);

  const pRight = el('div', 'npr-pright');
  const pVol = el('button', 'npr-icobtn npr-volbtn');
  pVol.type = 'button';
  pVol.title = zh ? '音量' : 'Volume';
  const icVolOn = ic(['M4 9.5h3l4-3.2v11.4l-4-3.2H4z', 'M15.2 9.2a4 4 0 010 5.6', 'M17.8 6.8a7.4 7.4 0 010 10.4'], 19);
  const icVolOff = ic(['M4 9.5h3l4-3.2v11.4l-4-3.2H4z', 'M15 9.6l4.4 4.4', 'M19.4 9.6L15 14'], 14);
  pVol.append(icVolOn, icVolOff);
  icVolOff.style.display = 'none';
  const pVolPop = el('div', 'npr-volpop');
  const pVolVal = el('span', 'npr-volval', '60');
  const pVolWrap = el('span', 'npr-volrwrap');
  const pVolRange = document.createElement('input');
  pVolRange.type = 'range';
  pVolRange.min = '0';
  pVolRange.max = '100';
  pVolRange.step = '1';
  pVolRange.value = '60';
  pVolRange.className = 'npr-volr';
  pVolWrap.append(pVolRange);
  pVolPop.append(pVolVal, pVolWrap);
  const pDl = el('button', 'npr-icobtn');
  pDl.type = 'button';
  pDl.title = zh ? '下载当前这首' : 'Download';
  pDl.append(ic(['M12 4v10', 'M8 10.5l4 4 4-4', 'M5 19.5h14'], 20));
  const pOpen = el('button', 'npr-icobtn');
  pOpen.type = 'button';
  pOpen.title = zh ? '播放队列' : 'Queue';
  pOpen.append(ic(['M4 6h11', 'M4 12h11', 'M4 18h7', 'M17.5 10.5v8l5-4z'], 20));
  pRight.append(pVol, pVolPop, pDl, pOpen);
  player.append(pLeft, pMid, pRight);

  /* ---------- 播放队列抽屉 ---------- */
  const qpMask = el('div', 'npr-qpmask');
  const qp = el('div', 'npr-qp');
  const qpHd = el('div', 'npr-qphd');
  const qpTitle = el('div', 'npr-qptitle', zh ? '播放队列' : 'Queue');
  const qpGr = el('span', 'npr-qpgr');
  const qpIcons = el('div', 'npr-qpic');
  const qpClose = el('button', 'npr-icobtn on');
  qpClose.type = 'button';
  qpClose.title = zh ? '收起' : 'Close';
  qpClose.append(ic(['M6 6l12 12', 'M18 6L6 18'], 14));
  qpIcons.append(qpClose);
  qpHd.append(qpTitle, qpGr, qpIcons);
  const qpSubT = el('div', 'npr-qpsub', '');
  const qpList = el('div', 'npr-qplist');
  qp.append(qpHd, qpSubT, qpList);

  const setPct = (v) => {
    const p = Math.max(0, Math.min(1, Number(v) || 0));
    pFill.style.width = `${p * 100}%`;
    pDot.style.left = `${p * 100}%`;
  };

  const paint = (nIn) => {
    let n = nIn;
    const prev = cur;
    if (n && !String(n.artist || '').trim() && prev && String(prev.artist || '').trim()
        && String(n.title || '') === String(prev.title || '')) {
      n = { ...n, artist: prev.artist };
    }
    cur = n || null;
    const title = String((n && n.title) || '');
    const artist = String((n && (n.artist || n.via)) || '');
    const playing = !!(n && n.playing);
    const localNow = n && n.localFile === true;
    pNm.textContent = title || (zh ? '没在放歌' : 'Nothing playing');
    pAr.textContent = artist;
    const localLabel = zh ? 'MPV · 本地' : 'MPV · Local';
    const pkSrc = String((n && (n.cfgSource || n.source)) || '');
    /* 第一颗永远是「当前选择的源」—— 颜色也跟着这一档走：本地播放时它照样是网易云红。 */
    const pkAlias = ({ netease: 'ne', kugou: 'kg', qq: 'qq', qishui: 'qs' }[pkSrc] || '');
    /* 4.0.30（用户口径）：第一颗标签写播放器卡里选的那一档；临时接管只影响第二颗。 */
    const cfgLabel = String((n && (zh ? (n.cfgLabel || '') : (n.cfgLabelEn || n.cfgLabel || ''))) || '');
    const forced = Boolean(cfgLabel) && String((n && n.cfgBackend) || '') !== String((n && n.backend) || '');
    /* 4.0.41（用户口径 2026-12-25）：第一颗永远是「当前选择的源」（cfgLabel），
       本地播放/临时接管只影响第二颗。 */
    const pkLabel = cfgLabel
      || String((n && (zh ? (n.label || n.backend) : (n.labelEn || n.label || n.backend))) || '');
    pSrcTag.textContent = pkLabel;
    pSrcTag.hidden = !pkLabel;
    pSrcTag.classList.remove('ne', 'kg', 'qq', 'qs');
    if (pkAlias) pSrcTag.classList.add(pkAlias);
    const trSrc = String((n && n.trackSource) || '');
    /* 第二颗是「实际播放的源」：本地 mp3 就不带任何一家的颜色，走默认灰底。 */
    const trAlias = localNow ? '' : ({ netease: 'ne', kugou: 'kg', qq: 'qq', qishui: 'qs' }[trSrc] || '');
    const trName = zh
      ? ({ netease: '网易云', kugou: '酷狗', qq: 'QQ音乐', qishui: '汽水' }[trSrc] || '')
      : ({ netease: 'NetEase', kugou: 'Kugou', qq: 'QQ', qishui: 'Qishui' }[trSrc] || '');
    const isMpvNow = String((n && n.backend) || '').startsWith('mpv');
    /* 第二颗：实际在放的来源（本地 mp3 → MPV · 本地）。 */
    const trLabel = localNow ? localLabel : (trName ? `${isMpvNow ? 'MPV · ' : ''}${trName}` : '');
    void forced;
    pSrcTag2.textContent = trLabel;
    pSrcTag2.hidden = !trLabel;
    pSrcTag2.classList.remove('ne', 'kg', 'qq', 'qs');
    if (trAlias) pSrcTag2.classList.add(trAlias);
    pIconPlay.style.display = playing ? 'none' : '';
    pIconPause.style.display = playing ? '' : 'none';
    pPlay.classList.toggle('on', playing);
    const dur = Number((n && (n.durSec || n.dur)) || 0);
    const pos = Number((n && (n.posSec != null ? n.posSec : n.pos)) || 0);
    pDurT.textContent = dur ? fmtClock(dur) : '0:00';
    pCurT.textContent = dur ? fmtClock(pos) : '0:00';
    setPct(dur ? pos / dur : 0);
    const cv = String((n && n.cover) || '');
    if (cv !== coverUrl || !pCv.querySelector('img.npr-cvi')) {
      coverUrl = cv;
      paintCover(pCv, pCvLetter, cv);
    }
    const vol = Number(n && n.volume);
    const muted = !!(n && n.muted) || (Number.isFinite(vol) && vol <= 0);
    if (Number.isFinite(vol)) {
      pVolRange.value = String(Math.max(0, Math.min(100, Math.round(vol))));
      pVolVal.textContent = String(Math.round(vol));
    }
    icVolOn.style.display = muted ? 'none' : '';
    icVolOff.style.display = muted ? '' : 'none';
    pVol.classList.toggle('mute', muted);
    if (qp.classList.contains('on')) renderQueue();
  };

  const ctlSend = async (action, extra) => {
    try {
      const r = await ctx.invoke('ctl', [{ action, ...(extra || {}) }]);
      if (r && r.ctl) paint(r.ctl);
      if (r && r.ok === false && r.error) toast(String(r.error), 'bad');
      return r;
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'bad');
      return null;
    }
  };
  const sync = async () => { try { paint(await ctx.invoke('ctlState', [])); } catch { /* 读不到就先空着 */ } };

  pPrev.addEventListener('click', () => void ctlSend('prev'));
  pNext.addEventListener('click', () => void ctlSend('next'));
  pPlay.addEventListener('click', () => void ctlSend('toggle'));
  pMode.addEventListener('click', () => {
    const now = String((cur && cur.mode) || 'off');
    const next = { off: 'loop', loop: 'shuffle', shuffle: 'single', single: 'off' }[now] || 'loop';
    void ctlSend('mode', { mode: next });
  });
  pBarEl.addEventListener('click', (ev) => {
    const rect = pBarEl.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    const dur = Number((cur && (cur.durSec || cur.dur)) || 0);
    if (!dur) return;
    setPct(ratio);
    pCurT.textContent = fmtClock(dur * ratio);
    void ctlSend('seek', { sec: Math.round(dur * ratio) });
  });

  /* 音量 */
  let volTimer = 0;
  pVol.addEventListener('click', (ev) => { ev.stopPropagation(); pVolPop.classList.toggle('on'); });
  pVolPop.addEventListener('click', (ev) => ev.stopPropagation());
  pVolRange.addEventListener('input', () => {
    const v = Number(pVolRange.value) || 0;
    pVolVal.textContent = String(v);
    icVolOn.style.display = v > 0 ? '' : 'none';
    icVolOff.style.display = v > 0 ? 'none' : '';
    clearTimeout(volTimer);
    volTimer = setTimeout(() => { void ctlSend('volume', { volume: v }); }, 160);
  });
  ctx.root.addEventListener('click', () => pVolPop.classList.remove('on'));

  /* 下载进度框 */
  const dlBox = el('div', 'np-dlt');
  dlBox.hidden = true;
  const dlTitle = el('div', 'np-dlt-t', '');
  const dlName = el('div', 'np-dlt-n', '');
  const dlBar = el('div', 'np-dlt-bar');
  const dlFill = el('div', 'np-dlt-fill');
  dlBar.append(dlFill);
  const dlMeta = el('div', 'np-dlt-m', '');
  const dlClose = el('button', 'np-dlt-x', '×');
  dlClose.type = 'button';
  dlClose.addEventListener('click', () => { dlBox.hidden = true; });
  dlBox.append(dlTitle, dlName, dlBar, dlMeta, dlClose);
  document.body.append(dlBox);
  let dlHide = 0;
  const dlPaint = (j, name) => {
    const st = String((j && j.state) || '');
    const pct = Math.max(0, Math.min(100, Number(j && j.pct) || 0));
    clearTimeout(dlHide);
    dlBox.hidden = false;
    dlBox.classList.toggle('np-dlt-done', st === 'done');
    dlBox.classList.toggle('np-dlt-bad', st === 'error');
    dlName.textContent = String((j && j.title) || name || '—');
    if (st === 'done') {
      dlTitle.textContent = zh ? '下载完成' : 'Downloaded';
      dlFill.style.width = '100%';
      dlMeta.textContent = String((j && j.file) || '');
      dlHide = setTimeout(() => { dlBox.hidden = true; }, 3500);
      return;
    }
    if (st === 'error') {
      dlTitle.textContent = zh ? '下载失败' : 'Download failed';
      dlFill.style.width = '0%';
      dlMeta.textContent = String((j && j.error) || '');
      dlHide = setTimeout(() => { dlBox.hidden = true; }, 5000);
      return;
    }
    dlTitle.textContent = st === 'downloading' ? (zh ? '正在下载' : 'Downloading') : (zh ? '准备中' : 'Preparing');
    dlFill.style.width = `${pct}%`;
    dlMeta.textContent = `${pct}%${j && j.note ? ` · ${j.note}` : ''}`;
  };
  const dlWatch = async (name) => {
    let j = null;
    try { j = await ctx.invoke('dlStatus', [{}]); } catch { j = null; }
    if (!j) { dlPaint({ state: 'error', error: zh ? '后台没回应（读不到下载状态）' : 'No response' }, name); return; }
    dlPaint(j, name);
    if (j.state === 'downloading' || j.state === 'preparing') setTimeout(() => { void dlWatch(name); }, 900);
  };
  pDl.addEventListener('click', async () => {
    try {
      const probe = await Promise.race([
        ctx.invoke('dlStatus', [{}]),
        new Promise((_, rej) => { setTimeout(() => rej(new Error('timeout')), 3000); }),
      ]).catch(() => null);
      if (!probe) { dlPaint({ state: 'error', error: zh ? '面板和后台断了，重载一次插件' : 'Backend lost' }); return; }
      const name = String((probe && probe.title) || (cur && cur.title) || '');
      dlPaint({ state: 'preparing' }, name);
      const r = await ctx.invoke('dlStart', [{}]);
      if (r && r.ok === false) {
        dlPaint({ state: 'error', error: String(r.error || (zh ? '没能开始下载' : 'Could not start')) }, name);
        return;
      }
      if (r && r.already) {
        dlPaint({ state: 'done', title: name, file: String(r.file || '') || String((probe && probe.file) || '') }, name);
        return;
      }
      void dlWatch(name);
    } catch (e) {
      dlPaint({ state: 'error', error: e instanceof Error ? e.message : String(e) });
    }
  });

  /* 队列抽屉 */
  let qpShown = 30;
  let qpSig = '';
  const qCovers = new Map();
  const qNodes = new Map();   // 2026-12-09：URL → 这一屏里的 <img>，不用 CSS 转义拼选择器（那一步偶尔会漏匹配）
  const qTries = new Map();
  const qQueue = [];
  let qBusy = false;
  const qApply = (u) => {
    const d = qCovers.get(u);
    if (!d) return false;
    for (const img of (qNodes.get(u) || [])) img.src = d;
    return true;
  };
  const qFlush = () => {
    if (qBusy || !qQueue.length || typeof opts.loadCovers !== 'function') return;
    qBusy = true;
    const batch = qQueue.splice(0, 20);
    Promise.resolve(opts.loadCovers(batch)).then((by) => {
      for (const [u, d] of Object.entries(by || {})) {
        qCovers.set(u, d);
        qApply(u);
      }
      /* 没取到的再试一轮（最多两轮），别让队列里整片都是首字色块 */
      for (const u of batch) {
        if (qCovers.has(u)) continue;
        const n = (qTries.get(u) || 0) + 1;
        qTries.set(u, n);
        if (n <= 2 && !qQueue.includes(u)) qQueue.push(u);
      }
    }).catch(() => {
      for (const u of batch) {
        const n = (qTries.get(u) || 0) + 1;
        qTries.set(u, n);
        if (n <= 2 && !qQueue.includes(u)) qQueue.push(u);
      }
    }).finally(() => { qBusy = false; qFlush(); });
  };
  function renderQueue() {
    const q = (cur && Array.isArray(cur.queue) && cur.queue) || [];
    const idx = Number(cur && cur.queueIndex);
    if (qpShown < 30) qpShown = 30;
    const sig = `${q.map((x) => `${x.title}|${x.artist || ''}|${x.source || ''}|${x.cover ? 1 : 0}`).join('§')}#${idx}#${qpShown}`;
    if (sig === qpSig) return;
    qpSig = sig;
    qpSubT.textContent = zh ? `共 ${q.length} 首歌曲` : `${q.length} songs`;
    const keepTop = qpList.scrollTop || 0;
    qpList.replaceChildren();
    qNodes.clear();
    if (!q.length) {
      qpList.append(el('div', 'npr-qempty', zh ? '队列还是空的，点歌就会排进来' : 'Queue is empty'));
      return;
    }
    q.slice(0, qpShown).forEach((x, i) => {
      const row = el('div', 'npr-qrow');
      if (i === idx) row.classList.add('on');
      const [bg, fg] = letterColors(x.title || '?');
      const cv = el('span', 'npr-qcv');
      cv.style.background = bg;
      cv.style.color = fg;
      cv.textContent = String(x.title || '?').slice(0, 1);
      if (x.cover) {
        /* 2026-12-09：这里以前建的是 `.npr-cvi`（默认 opacity:0，只有 `.on` 才淡入），
           图其实已经贴上去了、字也被清空了，看着就是一块空白色块 —— 就是「读取不到图片」的真凶。
           照榜单行那样直接带 `on`。 */
        const img = el('img', 'npr-cvi on');
        img.alt = '';
        img.style.width = '100%';
        img.style.height = '100%';
        img.style.objectFit = 'cover';
        img.style.borderRadius = 'inherit';
        img.addEventListener('load', () => { cv.textContent = ''; cv.append(img); }, { once: true });
        if (typeof opts.loadCovers === 'function') {
          const u = String(x.cover);
          if (qCovers.has(u)) img.src = qCovers.get(u);
          else {
            const list = qNodes.get(u) || [];
            list.push(img);
            qNodes.set(u, list);
            if (!qQueue.includes(u)) qQueue.push(u);
          }
        } else {
          img.src = String(x.cover);
        }
        if (!img.src && typeof opts.loadCovers !== 'function') img.src = String(x.cover);
        cv.append(img);
      }
      const box = el('span', 'npr-qt');
      const line1 = el('span', 'npr-qn');
      line1.append(el('span', 'npr-qnm', x.title || ''));
      const srcKey = String(x.source || '').toLowerCase();
      const tagTxt = ({ netease: '网易云', kugou: '酷狗', qq: 'QQ', qishui: '汽水' })[srcKey] || '';
      if (tagTxt) line1.append(el('span', `npr-qtag ${srcKey === 'netease' ? 'ne' : srcKey}`, tagTxt));
      const del = el('button', 'npr-qdel');
      del.type = 'button';
      del.title = zh ? '从队列移除' : 'Remove';
      del.append(ic(['M6.5 6.5l11 11', 'M17.5 6.5l-11 11'], 12));
      del.addEventListener('click', (ev) => { ev.stopPropagation(); void ctlSend('remove', { index: i }).then(renderQueue); });
      box.append(line1, el('span', 'npr-qar', x.artist || ''));
      row.append(cv, box, del);
      row.addEventListener('click', () => {
        row.classList.add('tap');
        setTimeout(() => row.classList.remove('tap'), 320);
        void ctlSend('jump', { index: i }).then(renderQueue);
      });
      qpList.append(row);
    });
    if (q.length > qpShown) {
      qpList.append(el('div', 'npr-qmore',
        zh ? `已显示 ${qpShown} / ${q.length} 首 · 继续往下滚加载` : `${qpShown} of ${q.length} · scroll for more`));
    }
    if (keepTop) qpList.scrollTop = Math.min(keepTop, Math.max(0, qpList.scrollHeight - qpList.clientHeight));
    qFlush();
  }
  qpList.addEventListener('scroll', () => {
    const q = (cur && Array.isArray(cur.queue) && cur.queue) || [];
    if (qpShown >= q.length) return;
    if (qpList.scrollHeight - qpList.scrollTop - qpList.clientHeight > 260) return;
    const t = qpList.scrollTop;
    qpShown += 30;
    qpList.scrollTop = t;
    renderQueue();
  }, { passive: true });
  const closeQueue = () => { qpMask.classList.remove('on'); qp.classList.remove('on'); };
  qpMask.addEventListener('click', closeQueue);
  qpClose.addEventListener('click', closeQueue);
  pOpen.addEventListener('click', async () => {
    if (!cur) await sync();
    const n = (cur && Array.isArray(cur.queue) && cur.queue.length) || 0;
    const idx = Number(cur && cur.queueIndex);
    qpShown = Math.min(n || 30, Math.max(30, Number.isFinite(idx) ? idx + 10 : 30));
    qpList.scrollTop = 0;
    renderQueue();
    qpMask.classList.add('on');
    qp.classList.add('on');
    const seekCur = () => {
      const br = qpList.getBoundingClientRect();
      const row = qpList.querySelector('.npr-qrow.on');
      if (!row || !br.height) return;
      const rr = row.getBoundingClientRect();
      if (rr.top < br.top || rr.bottom > br.bottom) {
        qpList.scrollTop += rr.top - br.top - (br.height - rr.height) / 2;
      }
    };
    seekCur();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(seekCur);
  });

  void sync();
  ctx.interval(() => {
    try {
      if (!ctx.root || ctx.root.isConnected === false) return;
      if (ctx.root.getClientRects && ctx.root.getClientRects().length === 0) return;
    } catch { /* 量不到就算了 */ }
    void sync();
  }, 3000);

  return { player, mask: qpMask, panel: qp, paint, sync };
}

export default {
  panels: {
    rank: {
      /**
       * 4.0.0（用户口径）：「陪听记忆」整页换成 QQ 音乐那套 ——
       *   左栏导航（四格统计 + 点击 / 最近播放 / 本地和下载 + 按音源三组）
       *   + 固定十行列表（54px 通栏、隔行浅灰、封面色块）
       *   + 歌手视图（右上角那个人形图标切）
       *   + 搜索「本地 / 全网」二选一（全网借用音乐搜索后端）
       *   + 右下角仿 QQ 播放条（接 ctl）
       * 样式表在 webui/panel.css 的 .npr-* 段。
       */
      mount(ctx) {
        const zh = String(ctx.language ?? 'zh').toLowerCase().startsWith('zh');
        const root = ctx.root;
        const NS = 'http://www.w3.org/2000/svg';

        const el = (tag, cls, txt) => {
          const n = document.createElement(tag);
          if (cls) n.className = cls;
          if (txt != null) n.textContent = String(txt);
          return n;
        };
        const ic = (paths, size = 15, filled = false) => {
          const s = document.createElementNS(NS, 'svg');
          s.setAttribute('viewBox', '0 0 24 24');
          s.setAttribute('width', String(size));
          s.setAttribute('height', String(size));
          s.setAttribute('fill', filled ? 'currentColor' : 'none');
          s.setAttribute('stroke', filled ? 'none' : 'currentColor');
          s.setAttribute('stroke-width', '1.8');
          s.setAttribute('stroke-linecap', 'round');
          s.setAttribute('stroke-linejoin', 'round');
          for (const d of paths) {
            const p = document.createElementNS(NS, 'path');
            p.setAttribute('d', d);
            s.appendChild(p);
          }
          return s;
        };
        const fmtClock = (sec) => {
          const s = Math.max(0, Math.round(Number(sec) || 0));
          return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
        };
        /* 4.0.37（用户口径 2026-12-21）：原来直接切 ISO 字符串（UTC），后台放的歌
           记的是 UTC 时间，列表里就显示成「12-20」，比本地时间差 8 小时、还丢了时分。
           现在按本地时区出：今天的只显示时分（03:31），更早的显示「月-日 时:分」。 */
        const md = (v) => {
          if (v === undefined || v === null || v === '') return '';
          const d = v instanceof Date ? v : new Date(typeof v === 'number' ? v : String(v));
          if (!d || Number.isNaN(d.getTime())) {
            const s = String(v || '');
            return s.length >= 10 ? s.slice(5, 10) : '';
          }
          const now = new Date();
          const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
          const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
          if (sameDay) return hm;
          const mo = String(d.getMonth() + 1).padStart(2, '0');
          const da = String(d.getDate()).padStart(2, '0');
          return d.getFullYear() === now.getFullYear() ? `${mo}-${da} ${hm}` : `${d.getFullYear()}-${mo}-${da}`;
        };

        /* ---------------- 封面（4.0.0 收尾第二步） ----------------
         * 图由后端 'cover' 方法落到 下载目录/封面（同 URL 只存一份），这里拿 data URL 塞进 <img>。
         * 每张只取一次（coverTried），取到就进 coverCache，重画列表时不重复请求；
         * 取不到的保持首字色块，不重试。
         */
        const coverCache = new Map();   // url -> dataUrl
        const coverTried = new Set();   // 已经问过后端（含失败）
        const coverKeyCache = new Map();// '歌名|歌手' -> dataUrl（按歌名现搜出来的）
        const coverKeyTried = new Set();
        /* 4.0.2（用户口径 2026-12-06）：歌手头像「一次取终身」——
           后端 data/artist-covers.json 记着谁已经有图、谁取过但没图，
           这里只负责把这次要显示的一批问一次；取到就画，没取到就永远首字色块。 */
        const artistCache = new Map();  // 歌手名 -> dataUrl
        const artistTried = new Set();  // 本轮已经问过后端的（含没取到的）
        let coverBusy = false;
        const keyOfBox = (n) => `${(n.dataset && n.dataset.ct) || ''}|${(n.dataset && n.dataset.ca) || ''}`;
        /* 缓存封顶（条数）：页面滚到底会不停加行，不封顶内存能顶到几百 MB。
           超了就丢最早的，同时把 tried 标记清掉 —— 再滚回来会重新问一次后端，
           后端命中磁盘文件，很快，也不会重复联网。 */
        const COVER_MEM_MAX = 240;
        let coverMemBytes = 0;
        /* 列表分批渲染：先 30 行，滚到底再加 30；滚远了的行把图片摘掉（首字占位还在），
           滚回来按需再挂 —— 这样几千首的库也不会一次把图和 DOM 全塞进内存。 */
        const LIST_PAGE = 30;
        let listShown = LIST_PAGE;
        let listKey = '';
        let listRowsAll = [];
        const noteCover = (map, tried, key, val) => {
          if (!key || !val) return;
          if (map.has(key)) { coverMemBytes -= String(map.get(key) || '').length || 0; map.delete(key); }
          map.set(key, val);
          coverMemBytes += String(val).length;
          while (map.size > COVER_MEM_MAX) {
            const k = map.keys().next().value;
            const v = map.get(k);
            map.delete(k);
            coverMemBytes -= String(v || '').length || 0;
            if (tried) tried.delete(k);
          }
        };

        const setCoverImg = (box, dataUrl) => {
          if (!box || !dataUrl) return;
          let img = box.querySelector ? box.querySelector('img.npr-cvi') : null;
          if (!img) {
            img = document.createElement('img');
            img.className = 'npr-cvi';
            img.alt = '';
            img.addEventListener('load', () => img.classList.add('on'), { once: true });
            box.append(img);
          }
          if (img.getAttribute('src') === dataUrl) { img.classList.add('on'); return; }
          img.src = dataUrl;
        };

        /* 画封面格子：有色底和首字当占位；有图地址就挂 data-cover 等批量回填，
           没有地址也挂上 data-ct/data-ca + data-cs（音源）—— 后端按「歌名+歌手」去**这一家**现搜一张存到本地。
           4.0.0（用户口径 2026-12-05）：哪家的歌就去哪家取图，不跨家兜底。 */
        const coverBox = (cls, title, url, artist, local, src, noSearch) => {
          const box = el('span', cls);
          const [bg, fg] = colorOf(title || '?');
          box.style.background = bg;
          box.style.color = fg;
          box.textContent = String(title || '?').slice(0, 1);
          const u = String(url || '');
          if (u && box.dataset) {
            box.dataset.cover = u;
            /* 后端已确认这张图在本地磁盘上 → 走「立即读」通道，不排那屏的慢队列 */
            if (local) box.dataset.cl = '1';
          } else if (box.dataset && !noSearch) {
            /* 4.0.21：noSearch 的格子（此刻页播放队列）**不挂 data-ct** ——
               挂了就等于让后端按歌名去现搜一张，每源 600ms 一条，
               队列一百多行时看着就是一行一行慢慢长出来。缺图就停在这个首字色块上。 */
            box.dataset.ct = String(title || '');
            box.dataset.ca = String(artist || '');
            const s0 = String(src || '').toLowerCase();
            if (s0 === 'netease' || s0 === 'kugou' || s0 === 'qq') box.dataset.cs = s0;
          }
          return box;
        };

        /* 只给「视野附近」的格子取图；滚出两屏的把 img 摘掉（首字占位还在），省内存。
           三栏搜索页每栏自己滚、行数少，不做这层过滤。 */
        const COVER_PAD = 600;
        const nearView = (n) => {
          if (!n || !n.getBoundingClientRect) return true;
          const box = listBox;
          if (!box) return true;
          /* 不在列表里的（底部播放条、三栏、队列抽屉）不受列表滚动影响，照常取图 */
          if (typeof box.contains === 'function' && !box.contains(n)) return true;
          if (box.classList && box.classList.contains('isnet')) return true;
          const b = box.getBoundingClientRect ? box.getBoundingClientRect() : null;
          if (!b || !b.height) return true;
          const r = n.getBoundingClientRect();
          return r.bottom > b.top - COVER_PAD && r.top < b.bottom + COVER_PAD;
        };
        const pruneFarCovers = () => {
          const box = listBox;
          if (!box || !box.querySelectorAll || !box.getBoundingClientRect) return;
          if (box.classList && box.classList.contains('isnet')) return;
          const b = box.getBoundingClientRect();
          if (!b || !b.height) return;
          for (const img of box.querySelectorAll('img.npr-cvi')) {
            const host = img.parentElement;
            if (!host || !host.getBoundingClientRect) continue;
            const r = host.getBoundingClientRect();
            if (r.bottom < b.top - COVER_PAD * 2 || r.top > b.bottom + COVER_PAD * 2) {
              img.remove();
              if (host.dataset) host.dataset.unloaded = '1';
            }
          }
        };

        /* 一次把当前文档里所有带 data-cover 的格子补齐（没缓存的按批请求，每批 60） */
        const flushCovers = async () => {
          /* 上一批还在路上：等它回来再来一趟，别把这一屏的格子漏掉 */
          if (coverBusy) { setTimeout(() => { void flushCovers(); }, 120); return; }
          const rootEl = ctx.root;
          const nodes = rootEl && rootEl.querySelectorAll
            ? [...rootEl.querySelectorAll('[data-cover],[data-ct],[data-an]')] : [];
          if (!nodes.length) return;
          const needFast = [];  // 本地磁盘上已有 → 一次并行读，几十毫秒全画上
          const needNet = [];   // 本地没有、得联网取（慢，小批）
          const needKeys = [];  // 连地址都没有 → 按歌名现搜（最慢，1 次一批）
          const needArtists = []; // 歌手头像：后端按「记录端优先」取，一个歌手只取一次
          for (const n of nodes) {
            /* 滚远了、图被摘掉的先不管，等它回到视野再取 */
            if (n.dataset && n.dataset.unloaded === '1') continue;
            if (!nearView(n)) continue;
            /* 歌手卡：没有现成地址、也没判过「没图」的，才问一次 */
            const an = n.dataset && n.dataset.an;
            if (an) {
              if (artistCache.has(an)) { setCoverImg(n, artistCache.get(an)); continue; }
              if (!artistTried.has(an) && needArtists.length < 6) {
                artistTried.add(an);
                needArtists.push({ name: an, src: (n.dataset && n.dataset.as) || '' });
              }
              continue;
            }
            const u = n.dataset && n.dataset.cover;
            if (u) {
              if (coverCache.has(u)) { setCoverImg(n, coverCache.get(u)); continue; }
              if (coverTried.has(u)) continue;
              /* 用户口径：本地有的立即显示 —— 这批不做降速，也不跟联网的抢队 */
              const fast = n.dataset && n.dataset.cl === '1';
              const arr = fast ? needFast : needNet;
              if (arr.length >= (fast ? 48 : 10)) continue;
              coverTried.add(u);
              arr.push(u);
              continue;
            }
            const t = n.dataset && n.dataset.ct;
            if (!t) continue;
            const k = keyOfBox(n);
            if (coverKeyCache.has(k)) { setCoverImg(n, coverKeyCache.get(k)); continue; }
            if (!coverKeyTried.has(k) && needKeys.length < 6) {
              coverKeyTried.add(k);
              needKeys.push({
                title: t,
                artist: (n.dataset && n.dataset.ca) || '',
                source: (n.dataset && n.dataset.cs) || '',
              });
            }
          }
          const paint = () => {
            for (const n of nodes) {
              const an = n.dataset && n.dataset.an;
              if (an) { if (artistCache.has(an)) setCoverImg(n, artistCache.get(an)); continue; }
              const u = n.dataset && n.dataset.cover;
              if (u) { if (coverCache.has(u)) setCoverImg(n, coverCache.get(u)); continue; }
              const t = n.dataset && n.dataset.ct;
              if (!t) continue;
              const k = keyOfBox(n);
              if (coverKeyCache.has(k)) setCoverImg(n, coverKeyCache.get(k));
            }
          };
          if (!needFast.length && !needNet.length && !needKeys.length && !needArtists.length) return;
          coverBusy = true;
          try {
            /* ① 本地已有：走 coverLocal，只读磁盘，不联网不限速 */
            if (needFast.length) {
              const r = await ctx.invoke('coverLocal', [{ urls: needFast }]);
              for (const [u, d] of Object.entries((r && r.map) || {})) noteCover(coverCache, coverTried, u, d);
              paint();
            }
            /* ② 本地没有的地址：小批联网取 */
            if (needNet.length) {
              const r = await ctx.invoke('cover', [{ urls: needNet }]);
              for (const [u, d] of Object.entries((r && r.map) || {})) noteCover(coverCache, coverTried, u, d);
              paint();
            }
            /* ③ 连地址都没有的：按歌名+歌手现搜，一次一批（后端按家限速、三家并行查） */
            if (needKeys.length) {
              const r = await ctx.invoke('cover', [{ urls: [], items: needKeys }]);
              const bk = (r && r.byKey) || {};
              for (const [k, d] of Object.entries(bk)) noteCover(coverKeyCache, coverKeyTried, k, d);
              paint();
            }
            /* ④ 歌手头像：后端按「先记录的那一端」去找，找到就落盘并存进索引，
               以后这个歌手永远直接读本地那张（用户口径：只取一次，不再刷新）。 */
            if (needArtists.length) {
              const r = await ctx.invoke('artistCover', [{ items: needArtists }]);
              for (const [k, d] of Object.entries((r && r.map) || {})) noteCover(artistCache, null, k, d);
              paint();
            }
          } catch { /* 图不是必需品，失败就首字 */ }
          coverBusy = false;
          /* 一屏太多（三栏 180 行）就接着把剩下的取完 */
          const more = (wantFast) => nodes.some((n) => {
            if (n.dataset && n.dataset.unloaded === '1') return false;
            if (!nearView(n)) return false;
            /* 歌手卡：还没试过的接着取（一批 6 个，取完这一批再来下一批） */
            const an = n.dataset && n.dataset.an;
            if (an) return !artistCache.has(an) && !artistTried.has(an);
            const u = n.dataset && n.dataset.cover;
            const fast = Boolean(n.dataset && n.dataset.cl === '1');
            if (wantFast !== fast) return false;
            if (u) return !coverCache.has(u) && !coverTried.has(u);
            if (fast || wantFast) return false;
            const t = n.dataset && n.dataset.ct;
            if (!t) return false;
            const k = keyOfBox(n);
            return !coverKeyCache.has(k) && !coverKeyTried.has(k);
          });
          /* 本地还有剩下的：30ms 就接着来（磁盘读，没压力）；
             只剩联网的就慢一点 —— 每批隔 400ms，网易云对高频请求会直接回 405。 */
          if (more(true)) setTimeout(flushCovers, 30);
          else if (more(false)) setTimeout(flushCovers, 400);
        };
        const PALETTE = [
          ['#e9eef8', '#45628f'], ['#fbeae4', '#a9573c'], ['#e6f1e8', '#3f7a52'], ['#f1e9f7', '#71508a'],
          ['#fbf1dd', '#8a6a33'], ['#e6f0f2', '#3d7280'], ['#f7e9ef', '#9c4867'], ['#eceef1', '#5b6270'],
        ];
        const hashOf = (s) => { let h = 0; for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; };
        const colorOf = (s) => PALETTE[hashOf(String(s || '?')) % PALETTE.length];

        /* ---------- 状态 ---------- */
        let snap = null;
        let localList = null;
        let netRows = null;
        let netWhy = '';
        /* 全网结果按音源分组存（照「音乐搜索」页的样子，三家各成一块，纵向排下来）。
           netRows 仍是合并后的一维表，只用来算「本地」过滤的计数。 */
        let netCols = null;
        /* 每栏的翻页状态：滚到栏底就按 page+1 再要一批，直到够 total 或取空。
           done / loading 都在这一栏自己的小表里，互不影响。 */
        let netMore = {};
        let nav = 'listen';   // count | listen | local | ne | kg | qq
        let view = 'list';    // list | artist
        let scope = 'local';  // local | net
        let kwText = '';
        let curArtist = '';
        let busyPlay = false;
        let cur = null;       // ctl 状态
        /* 4.0.43c（用户口径 2026-12-26）：上一次看到的流水版本号（后端 ctlState 带回来的 playVer）。
           变了 = 流水里多了一条记录 → 重取快照。不再靠「是不是切歌」去猜动作。 */
        let playVerSeen = '';
        let seen = '';        // 当前曲 key，用来判断列表高亮

        const SRC_TAG = { ne: zh ? '网易云' : 'NE', kg: zh ? '酷狗' : 'KG', qq: 'QQ', qs: zh ? '汽水' : 'QS' };
        /* 同一份代码也跑在「网页版」里（见 _build_web.mjs 的假 ctx）：
           网页比宿主面板宽，能摆三列时长，所以这里留一个开关分开画。 */
        const isWeb = !!(ctx && ctx.web);

        /* ---------- 数据归一 ---------- */
        const srcsOf = (x) => {
          const out = new Set();
          const map = { netease: 'ne', kugou: 'kg', qq: 'qq', qishui: 'qs' };
          for (const c of (x && x.clients) || []) {
            const t = String(c);
            /* 4.0.41：本地文件不是任何一家音源，别被下面的 else 归到网易云。 */
            if (t === 'local') continue;
            if (t.includes('qishui')) out.add('qs');
            else if (t.includes('qq')) out.add('qq');
            else if (t.includes('kugou')) out.add('kg');
            else out.add('ne');
          }
          for (const k of Object.keys((x && x.durByClient) || {})) if (map[k]) out.add(map[k]);
          return [...out];
        };
        /* 三端时长：同一首歌在 网易云 / 酷狗 / QQ 各记一份（data\track-dur.json）。
           2026-12-05 用户口径：
             · 记忆页（宿主面板）时长列 → 只显示「当前播放器音源」那一份，缺的就留空；
             · 网页版 → 三列全摆出来，点任意一个时间 → 用当前音源直接把这首放起来。 */
        const DUR_SRC = ['netease', 'kugou', 'qq', 'qishui'];
        const DUR_TAG = { netease: zh ? '网易云' : 'NE', kugou: zh ? '酷狗' : 'KG', qq: 'QQ', qishui: zh ? '汽水' : 'QS', local: zh ? '本地' : 'Local' };
        /* 播放条上那颗小标签的文案（`ctlState.label`，如「MPV · 酷狗」），点歌弹提示也用它 */
        let curPlayerLabel = '';
        /** 点某一首时「用什么放」的人话：跟当前播放器同源就照抄标签，否则按 MPV·源 推一个 */
        const viaLabelOf = (srcW) => {
          const s = String(srcW || '');
          if (!s) return '';
          if (s === nowDurSrc() && curPlayerLabel) return curPlayerLabel;
          return `MPV · ${DUR_TAG[s] || s}`;
        };
        /* 左栏那三栏（网易云 / 酷狗 / QQ音乐）对应的完整源名。
           2026-12-06（用户口径）：点了哪一栏，栏里的歌就用哪一家的源放，
           时长列也只显示这一家记到的；不再跟着「播放器」卡里选的档位走。 */
        const NAV_SRC = { ne: 'netease', kg: 'kugou', qq: 'qq', qs: 'qishui' };
        const durSec = (x, k) => Number((x && x.durByClient && x.durByClient[k] && x.durByClient[k].sec) || 0);
        const nowDurSrc = () => {
          const s = String((snap && snap.playerSource) || '');
          return DUR_SRC.includes(s) ? s : 'netease';
        };
        /* 2026-12-06（用户口径）：「我把源换成酷狗了，点播放它先跳一个用网易云播放」——
           在听歌排名页，主人此刻选的栏 / 播放器那一档才是要用的源；
           记录自己身上存的老源（item.source）只在前面都拿不到时兜底。 */
        const srcWantDefault = () => (NAV_SRC[nav] || nowDurSrc() || '');
        /* 记忆页口径：按「当前选中的那一栏的音源」取时长 —— 2026-12-06（用户口径）
           「点了源以后，只显示当前选的那个记录的时间」。不在三栏里（点击/最近播放/本地）
           就还是跟播放器那档。没记到这首的时长就留空。 */
        /* 4.0.37（用户口径 2026-12-21）：「时长」不能只认当前播放器那个源 —— 后台放的歌
           经常是酷狗/网易云的，播放器那档是 QQ，一格就空着（用户截图里第二首就是这样）。
           不在三栏里（点击 / 最近播放 / 记录）→ 先用这首歌自己最近放过的那个源，
           再按 durByClient 里 at 最新的一格，最后任一源，谁有就显示谁。 */
        const durOf = (x) => {
          const navSrc = NAV_SRC[nav];
          if (navSrc) { const s = durSec(x, navSrc); return s ? fmtClock(s) : ''; }
          const dbc = (x && x.durByClient) || {};
          let s = durSec(x, String((x && x.source) || ''));
          if (!s) {
            let best = '', bestAt = '';
            for (const k of Object.keys(dbc)) {
              const sec = Number(dbc[k] && dbc[k].sec) || 0;
              if (!sec) continue;
              const at = String((dbc[k] && dbc[k].at) || '');
              if (at >= bestAt) { bestAt = at; best = k; }
            }
            s = best ? Number(dbc[best].sec) : 0;
          }
          if (!s) for (const k of DUR_SRC) { const sec = durSec(x, k); if (sec) { s = sec; break; } }
          return s ? fmtClock(s) : '';
        };
        const sourceOf = (t) => {
          if (t && t.source) return String(t.source);
          const cs = srcsOf(t);
          if (!cs.length) return '';
          if (cs.includes('ne')) return 'netease';
          if (cs.includes('kg')) return 'kugou';
          if (cs.includes('qq')) return 'qq';
          return 'qishui';
        };
        /* 4.0.36（用户口径）：记忆表在「听歌」前面加一列音源。
           一首歌可能被多家放过，按 durByClient 里最后一次播放时间取「最近那家」；
           没有时间就用客户端集合的第一家，再不行退回记录自身的 source。 */
        /* 4.0.41（用户口径 2026-12-25）：本地 mp3 也算「这一首实际被谁放过」的一路 ——
           它的 durByClient.local 有 at，排行/记忆页才能说清「最后是本地放的」。 */
        const ALL_DUR_SRC = [...DUR_SRC, 'local'];
        const playSrcOf = (x) => {
          const d = (x && x.durByClient) || {};
          let latest = '';
          let at = '';
          for (const k of ALL_DUR_SRC) {
            const v = d[k];
            if (!v) continue;
            const t = String(v.at || '');
            if (!latest || t > at) { latest = k; at = t; }
          }
          if (latest) return latest;
          if (((x && x.clients) || []).map(String).includes('local')) return 'local';
          const cs = srcsOf(x);
          return ({ ne: 'netease', kg: 'kugou', qq: 'qq', qs: 'qishui' }[cs[0]] || '') || sourceOf(x);
        };
        const playSrcLabel = (x) => (DUR_TAG[playSrcOf(x)] || '');
        /* 4.0.42（用户口径 2026-12-25）：记忆页「按音源」分栏读的是**这一源自己的记录** ——
           只要在这家正确播放过就有一条；别家也播过，就在别家那一栏另有一条。
           行里的 ID / 时长 / 最近时间都换成这一源那份；「听歌」次数仍用这首歌的总次数（用户口径）。
           没有这一源的记录（durByClient 没留、累计秒为 0、clients 里也没这家）就返回 null。 */
        const srcRecOf = (x, src) => {
          const d = ((x && x.durByClient) || {})[src];
          const acc = Number(((x && x.byClient) || {})[src]) || 0;
          const sec = Number((d && d.sec) || 0);
          const cs = ((x && x.clients) || []).map(String)
            .map((c) => c.replace(/^mpv-/, '').replace(/-client$/, ''));
          if (!(sec > 0 || acc > 0 || cs.includes(src))) return null;
          const id = String((d && d.id) || '');
          const sid = String((d && d.sid) || '');
          return {
            ...x,
            id,
            songId: id,
            hash: /^[0-9a-f]{32}$/i.test(sid) ? sid : '',
            songmid: src === 'qq' ? String((d && d.qmid) || id) : '',
            qmid: src === 'qq' ? String((d && d.qmid) || id) : '',
            source: src,
            durByClient: d ? { [src]: d } : {},
            byClient: acc > 0 ? { [src]: acc } : {},
            lastListenAt: String((d && d.at) || x.lastListenAt || x.lastAt || ''),
          };
        };
        /* 这一栏的所有记录（顺序沿用 songs() 的听歌次数排序）。 */
        const srcRows = (src) => songs().map((x) => srcRecOf(x, src)).filter(Boolean);
        /* 这一栏的源手上有没有能直放的 ID（规则照抄后端 playerplay 的判定）：
           网易云认数字 songId；酷狗只认 32 位 hash；QQ 认 songmid；汽水认 17~20 位数字 track_id。
           没有就别标 direct —— 让后端按歌名去那一家搜一版，总比回「缺 ID」强。 */
        const idReadyFor = (item, src) => {
          const a = item || {};
          const sid = String(a.songId || a.id || '');
          if (src === 'netease') return /^\d{4,}$/.test(sid);
          if (src === 'kugou') return /^[0-9a-f]{32}$/i.test(sid) || /^[0-9a-f]{32}$/i.test(String(a.hash || ''));
          if (src === 'qq') return /^[0-9A-Za-z]{10,}$/.test(String(a.songmid || a.qmid || ''));
          /* 4.0.43（用户报障 2026-12-26）：以前这里没有汽水，汽水栏/流水行点下去一律不标 direct，
             后端拿歌名去汽水搜一版 —— 记录名是下载文件名（`当年情….m4a`）时就只剩「没搜到完全一致的版本」。
             汽水 track_id 是 17~20 位纯数字（见 src\sourceid.js 的形状规范），有这个就直接按 ID 放。 */
          if (src === 'qishui') return /^\d{17,20}$/.test(sid) || /^\d{17,20}$/.test(String(a.qsId || a.sid || ''));
          return false;
        };
        const songs = () => (snap && snap.tracksByListen) || [];
        const reqs = () => (snap && snap.tracks) || [];
        const artists = () => (snap && snap.artistsByListen) || [];
        /* 4.0.43（用户口径 2026-12-26）：逐次播放流水账 —— 一行一次起播，最近的在前（后端只留 500 行）。 */
        const plays = () => (snap && snap.plays) || [];
        /* 后端还是旧版（没这个字段）时退回老口径：按时间倒序的曲目表。
           宿主没重启前页面不能整页空白，等重启后自动切到流水账。 */
        const playsReady = () => Array.isArray(snap && snap.plays);

        /* ---------- 骨架 ---------- */
        const wrap = el('div', isWeb ? 'npr web3' : 'npr');
        const side = el('aside', 'npr-side');
        const mainEl = el('div', 'npr-main');

        const head = el('div', 'npr-hd');
        head.append(el('h1', 'npr-h1', zh ? '陪听记忆' : 'Listening memory'));
        const stats = el('div', 'npr-stats');
        const stat = (label) => {
          const box = el('div', 'npr-stat');
          const b = el('b', 'npr-statv', '0');
          box.append(b, el('span', 'npr-statk', label));
          stats.append(box);
          return b;
        };
        const sReq = stat(zh ? '总点歌' : 'Requests');
        const sLis = stat(zh ? '总听歌' : 'Listens');
        const sArt = stat(zh ? '歌手' : 'Artists');
        const sDur = stat(zh ? '累计时长' : 'Hours');
        head.append(stats);
        side.append(head);

        const navBtns = {};
        const navItem = (key, label, icon, dot) => {
          const b = el('button', 'npr-nav');
          b.type = 'button';
          if (dot) { const d = el('i', 'npr-dot'); d.style.background = dot; b.append(d); }
          else if (icon) b.append(icon);
          b.append(el('span', 'npr-navt', label));
          const em = el('em', 'npr-nave', '');
          b.append(em);
          b.addEventListener('click', () => {
            nav = key;
            view = 'list';
            /* 点左栏顺手把搜索框清空：留着上一个关键词会把列表过滤成空的，像点了没反应。
               输入框不需要 focus 也能清，X 的显隐跟着走。 */
            kw.value = '';
            kwText = '';
            netRows = null;
            netCols = null;
            netMore = {};
            netWhy = '';
            histOpen = false;
            paintKwX();
            renderHist();
            /* 点左栏就回本地列表：在全网搜索态下点这些按钮，以前页面被全网结果盖着不动，
               像点了没反应。切回 local 连分段按钮的高亮和输入框提示一起复位。 */
            if (scope !== 'local') setScope('local');
            paintNav();
            render();
            /* 4.0.42（用户口径 2026-12-25）：点左栏这几项就顺手重取一次快照 ——
               以前只按缓存里的旧 snapshot 重排，新点/新听要切页签再点回来才出现。
               只刷这一次，不做常驻轮询（整表打开后仍然不整体刷新）。 */
            void tick();
            /* 2026-12-08（用户口径）：「每次点那个本地的时候都刷新一下本地歌曲」——
               下载目录里新下的歌、外面手动丢进去的歌，点一次左栏就重新读一遍目录，
               不用等重挂面板。（后端 rankLocalFiles 每次都真读目录，不发网络请求，很轻。） */
            if (key === 'local') void tickLocal();
          });
          navBtns[key] = { b, em };
          side.append(b);
          return b;
        };
        const paintNav = () => {
          for (const k of Object.keys(navBtns)) navBtns[k].b.classList.toggle('on', k === nav && view === 'list');
        };

        const navRecord = navItem('record', zh ? '播放记录' : 'Play history',
          ic(['M12 3.8a8.2 8.2 0 110 16.4 8.2 8.2 0 010-16.4', 'M12 7.6V12l3 2']));
        const navCount = navItem('count', zh ? '点击' : 'Requests',
          ic(['M12 4v10', 'M8 10l4 4 4-4', 'M5 20h14']));
        const navListen = navItem('listen', zh ? '听歌历史' : 'History',
          ic(['M12 3.8a8.2 8.2 0 110 16.4 8.2 8.2 0 010-16.4', 'M12 7.6V12l3 2']));
        const navLocal = navItem('local', zh ? '本地和下载' : 'Local',
          ic(['M12 4v10', 'M8 10.5l4 4 4-4', 'M5 19.5h14']));

        side.append(el('div', 'npr-sect', zh ? '按音源' : 'By source'));
        navItem('ne', zh ? '网易云' : 'NetEase', null, 'var(--npr-ne)');
        navItem('kg', zh ? '酷狗' : 'Kugou', null, 'var(--npr-kg)');
        navItem('qq', 'QQ音乐', null, 'var(--npr-qq)');
        navItem('qs', zh ? '汽水' : 'Qishui', null, 'var(--npr-qs)');

        const foot = el('div', 'npr-foot', '');
        side.append(foot);

        /* ---------- 顶栏 ---------- */
        const bar = el('div', 'npr-bar');
        const vTitle = el('h2', 'npr-vtitle', '');
        const vCnt = el('span', 'npr-vcnt', '');
        const grow = el('span', 'npr-grow');
        const searchBox = el('div', 'npr-search');
        const seg = el('span', 'npr-seg');
        const segLocal = el('button', 'npr-segb on', zh ? '本地' : 'Local');
        const segNet = el('button', 'npr-segb', zh ? '全网' : 'Web');
        segLocal.type = 'button';
        segNet.type = 'button';
        seg.append(segLocal, segNet);
        const kw = document.createElement('input');
        kw.className = 'npr-kw';
        kw.type = 'search';
        kw.placeholder = zh ? '搜索歌名或歌手' : 'Search title or artist';
        searchBox.append(seg, ic(['M11 4.5a6.5 6.5 0 100 13 6.5 6.5 0 000-13', 'M20 20l-3.6-3.6'], 13), kw);
        /* 搜索框右侧那个 X：一键清空关键词，顺便把全网结果收回初始态 */
        const kwX = el('button', 'npr-kwx');
        kwX.type = 'button';
        kwX.title = zh ? '清除搜索' : 'Clear search';
        kwX.append(ic(['M6 6l12 12', 'M18 6l-12 12'], 11));
        searchBox.append(kwX);
        const btnList = el('button', 'npr-icobtn on');
        btnList.type = 'button';
        btnList.title = zh ? '歌曲视图' : 'Song view';
        btnList.append(ic(['M4 6h16', 'M4 12h16', 'M4 18h10']));
        const btnArtist = el('button', 'npr-icobtn');
        btnArtist.type = 'button';
        btnArtist.title = zh ? '歌手视图' : 'Artist view';
        btnArtist.append(ic([
          'M5.8 5a3.4 3.4 0 106.8 0 3.4 3.4 0 10-6.8 0',
          'M3.4 19.2c.6-3.3 2.9-5.2 5.8-5.2s5.2 1.9 5.8 5.2',
          'M16.2 6.2a3 3 0 010 5.6',
          'M18.4 19.2c-.3-2.6-1.3-4.4-2.8-5.4',
        ]));
        bar.append(vTitle, vCnt, grow, searchBox, btnList, btnArtist);
        /* 搜索历史行：本地 / 全网各存 10 条，点一条直接复搜（没历史时整行不占位） */
        const histWrap = el('div', 'npr-hist');

        /* ---------- 列表 ---------- */
        const thead = el('div', 'npr-thead');
        const thNum = el('span', 'npr-th', '#');
        const thMid = el('span', 'npr-th', zh ? '歌名 / 歌手' : 'Title / Artist');
        const thS = el('span', 'npr-th r npr-ths', zh ? '音源' : 'Source');
        const thN = el('span', 'npr-th r npr-thn', '');
        const thD = el('span', 'npr-th r npr-thk', '');
        const thT = el('span', 'npr-th r npr-tht', '');
        thead.classList.add('with-src');
        /* 网页版才有这三列（网易云 / 酷狗 / QQ），点列头就按那一端看时长。
           面板那边这三颗一直藏着，只留中间那一个「时长」。 */
        const thD3 = DUR_SRC.map((k) => {
          const s = el('span', 'npr-th r npr-thd', DUR_TAG[k]);
          s.dataset.k = k;
          s.title = zh ? `这一列是 ${DUR_TAG[k]} 记到的时长` : `${DUR_TAG[k]} durations`;
          return s;
        });
        if (isWeb) thead.append(thNum, thMid, thS, thN, thD, ...thD3, thT);
        else thead.append(thNum, thMid, thS, thN, thD, thT);
        const listBox = el('div', 'npr-list');
        /* 列表出竖向滚动条时，行内容的可用宽度会比表头窄一条滚动条 ——
           不把这个差补到表头右侧，越靠右的列歪得越多（用户 2026-12-05 提的「标签没对齐」）。 */
        const syncHeadPad = () => {
          const w = Math.max(0, (listBox.offsetWidth || 0) - (listBox.clientWidth || 0));
          thead.style.paddingRight = w ? `${w}px` : '';
          /* 表头与列表左右起点也要一致：# 列表头这颗用左 padding 顶一下 */
          const numTh = thead.firstElementChild;
          if (numTh) numTh.style.paddingLeft = '12px';
        };
        try {
          const win = (root.ownerDocument && root.ownerDocument.defaultView) || globalThis;
          win.addEventListener('resize', syncHeadPad);
        } catch { /* 拿不到窗口就算了，单帧对齐也够 */ }

        /* ---------- 歌手视图 ---------- */
        const aview = el('div', 'npr-aview');
        const alist = el('div', 'npr-alist');
        const adetail = el('div', 'npr-adetail');
        const adHead = el('div', 'npr-adhd');
        const adName = el('span', 'npr-adnm', '');
        const adSub = el('span', 'npr-adsub', '');
        adHead.append(adName, adSub);
        const adList = el('div', 'npr-adlist');
        /* 4.0.37（用户口径 2026-12-21）：歌手详情上面加一排字段名，和下面各行同宽同间距 ——
           点歌名=按当前音源搜/直放，点「音源」=直接用那一家放。 */
        const aHead = el('div', 'npr-ahead');
        aHead.append(
          el('span', 'npr-ai', '#'),
          el('span', 'npr-an2', zh ? '歌名' : 'Title'),
          el('span', 'npr-asrc', zh ? '音源' : 'Src'),
          el('span', 'npr-acnt', zh ? '听歌' : 'Plays'),
          el('span', 'npr-adur', zh ? '时长' : 'Time'),
          el('span', 'npr-atm', zh ? '最近' : 'Last'),
        );
        const aTip = el('div', 'npr-atip', zh
          ? '点歌名：按当前音源搜索或直接播放；点音源：直接用那一家放。'
          : 'Click a title to play with the current source; click a source to play with it.');
        adetail.append(adHead, aHead, aTip, adList);
        aview.append(alist, adetail);

        /* ---------- 播放条 ---------- */
        const player = el('div', 'npr-player');
        const pLeft = el('div', 'npr-pleft');
        /* 首字单独放一个 span：以前直接写 pCv.textContent，每 3 秒刷新一次播放状态
           就会把已经挂上去的封面 <img> 一起清掉再重挂（dataURL 重新解码），
           看起来就是封面在不停闪。现在只改这个 span，图不动。 */
        const pCv = el('div', 'npr-pcv');
        const pCvLetter = el('span', 'npr-cvl', '♪');
        pCv.append(pCvLetter);
        const pMeta = el('div', 'npr-pmeta');
        const pNm = el('div', 'npr-pnm', zh ? '没在放歌' : 'Nothing playing');
        const pAr = el('div', 'npr-par', '');
        /* 2026-12-05（用户口径）：歌手旁边挂一颗小标签，写明现在用的是哪个播放器
           （`ctlState` 已经有 label / source，直接照抄，不再自己拼一份文案）。 */
        /* 4.0.41（用户口径 2026-12-25）：样式分工固定 —— 第一颗「当前选择的源」用白底白框那款，
           第二颗「实际播放的源」用带底色那款。以前两颗款式反了，本地一放两颗都变灰。 */
        const pSrcTag = el('span', 'npr-psrc2', '');
        /* 2026-12-05（用户口径）：第二条 —— 这首**实际**是从哪家放的。
           前一条是播放器卡里选的档位（可能和实际不一致），这一条只认 ctlState.trackSource。 */
        const pSrcTag2 = el('span', 'npr-psrc', '');
        const pSub = el('div', 'npr-psub');
        /* 2026-12-06（用户口径）：「位置显示到歌曲后面，不要和播放器混一起」——
           歌手挪到歌名那一行（歌名 + 歌手），第二行只留播放器 / 实际音源两颗标签。 */
        const pNmRow = el('div', 'npr-pnmrow');
        pNmRow.append(pNm, pAr);
        pSub.append(pSrcTag, pSrcTag2);
        pMeta.append(pNmRow, pSub);
        pLeft.append(pCv, pMeta);

        const pMid = el('div', 'npr-pmid');
        const pBtns = el('div', 'npr-pbtns');
        const pMode = el('button', 'npr-icobtn');
        pMode.type = 'button';
        pMode.title = zh ? '播放模式' : 'Mode';
        pMode.append(ic(['M16 4l3 3-3 3', 'M4 7h4c4 0 5 10 9 10h2', 'M16 20l3-3-3-3', 'M4 17h4'], 20));
        const pPrev = el('button', 'npr-icobtn');
        pPrev.type = 'button';
        pPrev.title = zh ? '上一首' : 'Previous';
        pPrev.append(ic(['M18 6v12L8 12z', 'M6 6v12'], 20));
        const pPlay = el('button', 'npr-pplay');
        pPlay.type = 'button';
        pPlay.title = zh ? '播放 / 暂停' : 'Play / Pause';
        const pIconPlay = ic(['M8 5.5v13l11-6.5z'], 20, true);
        const pIconPause = ic(['M8 5.5h3.2v13H8z', 'M13.2 5.5h3.2v13h-3.2z'], 20, true);
        pPlay.append(pIconPlay, pIconPause);
        pIconPause.style.display = 'none';
        const pNext = el('button', 'npr-icobtn');
        pNext.type = 'button';
        pNext.title = zh ? '下一首' : 'Next';
        pNext.append(ic(['M6 6v12l10-6z', 'M18 6v12'], 20));
        pBtns.append(pMode, pPrev, pPlay, pNext);

        const pProg = el('div', 'npr-prog');
        const pCur = el('span', 'npr-pt', '0:00');
        const pBarEl = el('div', 'npr-pbar');
        const pFill = el('i', '');
        const pDot = el('b', '');
        pBarEl.append(pFill, pDot);
        const pDur = el('span', 'npr-pt', '0:00');
        pProg.append(pCur, pBarEl, pDur);
        pMid.append(pBtns, pProg);

        const pRight = el('div', 'npr-pright');
        /* 音量：喇叭按钮 + 点开的竖条（照用户口径，放在「下载」前面） */
        const pVol = el('button', 'npr-icobtn npr-volbtn');
        pVol.type = 'button';
        pVol.title = zh ? '音量' : 'Volume';
        const icVolOn = ic([
          'M4 9.5h3l4-3.2v11.4l-4-3.2H4z',
          'M15.2 9.2a4 4 0 010 5.6',
          'M17.8 6.8a7.4 7.4 0 010 10.4',
        ], 19);
        const icVolOff = ic([
          'M4 9.5h3l4-3.2v11.4l-4-3.2H4z',
          'M15 9.6l4.4 4.4',
          'M19.4 9.6L15 14',
        ], 14);
        pVol.append(icVolOn, icVolOff);
        icVolOff.style.display = 'none';
        const pVolPop = el('div', 'npr-volpop');
        const pVolVal = el('span', 'npr-volval', '60');
        const pVolWrap = el('span', 'npr-volrwrap');
        const pVolRange = document.createElement('input');
        pVolRange.type = 'range';
        pVolRange.min = '0';
        pVolRange.max = '100';
        pVolRange.step = '1';
        pVolRange.value = '60';
        pVolRange.className = 'npr-volr';
        pVolWrap.append(pVolRange);
        pVolPop.append(pVolVal, pVolWrap);
        const pDl = el('button', 'npr-icobtn');
        pDl.type = 'button';
        pDl.title = zh ? '下载当前这首' : 'Download';
        pDl.append(ic(['M12 4v10', 'M8 10.5l4 4 4-4', 'M5 19.5h14'], 20));
        const pOpen = el('button', 'npr-icobtn');
        pOpen.type = 'button';
        pOpen.title = zh ? '播放队列' : 'Queue';
        pOpen.append(ic(['M4 6h11', 'M4 12h11', 'M4 18h7', 'M17.5 10.5v8l5-4z'], 20));
        pRight.append(pVol, pVolPop, pDl, pOpen);

        player.append(pLeft, pMid, pRight);

        /* ---------- 播放队列弹窗（照 QQ 那个「播放队列」抽屉） ---------- */
        const qpMask = el('div', 'npr-qpmask');
        const qp = el('div', 'npr-qp');
        const qpHd = el('div', 'npr-qphd');
        const qpTitle = el('div', 'npr-qptitle', zh ? '播放队列' : 'Queue');
        const qpGr = el('span', 'npr-qpgr');
        const qpIcons = el('div', 'npr-qpic');
        const qpViewBtn = el('button', 'npr-icobtn on');
        qpViewBtn.type = 'button';
        qpViewBtn.title = zh ? '列表' : 'List';
        qpViewBtn.append(ic(['M4 6h16', 'M4 12h16', 'M4 18h10'], 14));
        qpIcons.append(qpViewBtn);
        qpHd.append(qpTitle, qpGr, qpIcons);
        const qpSub = el('div', 'npr-qpsub', '');
        const qpList = el('div', 'npr-qplist');
        let qpShown = 30;   // 队列抽屉也分批：先 30 首，滚到底再续
        qp.append(qpHd, qpSub, qpList);

        mainEl.append(bar, histWrap, thead, listBox, aview, player, qpMask, qp);
        wrap.append(side, mainEl);
        root.replaceChildren(wrap);

        /* ---------- 列表滚动：到底续 30 行；滚远的把图摘掉 ---------- */
        let moreBusy = false;
        let coverTimer = 0;
        const refreshVisibleCovers = () => {
          if (coverTimer) return;
          coverTimer = setTimeout(() => {
            coverTimer = 0;
            if (listBox && listBox.querySelectorAll) {
              for (const n of listBox.querySelectorAll('[data-unloaded]')) {
                if (nearView(n)) { delete n.dataset.unloaded; }
              }
            }
            void flushCovers();
          }, 180);
        };
        const onListScroll = () => {
          if (moreBusy) return;
          if (listBox.classList && listBox.classList.contains('isnet')) return;
          const near = listBox.scrollHeight - listBox.scrollTop - (listBox.clientHeight || 0);
          if (near < 300 && listShown < listRowsAll.length) {
            moreBusy = true;
            const top = listBox.scrollTop;
            listShown = Math.min(listShown + LIST_PAGE, listRowsAll.length);
            render();
            listBox.scrollTop = top;
            setTimeout(() => { moreBusy = false; }, 120);
            return;
          }
          pruneFarCovers();
          refreshVisibleCovers();
        };
        if (listBox.addEventListener) listBox.addEventListener('scroll', onListScroll, { passive: true });

        /* ---------- 播放条绘制 ---------- */
        let pct = 0;
        const setPct = (v) => {
          pct = Math.max(0, Math.min(1, Number(v) || 0));
          pFill.style.width = `${pct * 100}%`;
          pDot.style.left = `${pct * 100}%`;
        };
        const paintCtl = (nIn) => {
          /* 2026-12-06（用户口径「以前显示歌手的」）：ctlState 有时只给歌名、不给歌手
             （MPV 报的标签本身没带歌手，碎碎念这类就是）。整包覆盖会把点歌时记下的歌手抹掉，
             播放条上就只剩歌名 —— 同一首就沿用上一份的歌手，宁可留旧值也不清空。 */
          let n = nIn;
          const prevC = cur;
          if (n && !String(n.artist || '').trim() && prevC && String(prevC.artist || '').trim()
              && String(n.title || '') === String(prevC.title || '')) {
            n = { ...n, artist: prevC.artist };
          }
          cur = n || null;
          const title = String((n && n.title) || '');
          const artist = String((n && (n.artist || n.via)) || '');
          const playing = !!(n && n.playing);
          const [bg, fg] = colorOf(title || '♪');
          pCv.style.background = bg;
          pCv.style.color = fg;
          pCvLetter.textContent = title ? title.slice(0, 1) : '♪';
          /* 正在放的这首有封面地址就挂上（后端落本地 + 缓存）；没地址就按 歌名+歌手 让后端现搜一张 */
          const curCover = String((n && n.cover) || '');
          if (curCover) {
            if (pCv.dataset) { delete pCv.dataset.ct; delete pCv.dataset.ca; }
            pCv.dataset.cover = curCover;
            if (coverCache.has(curCover)) setCoverImg(pCv, coverCache.get(curCover));
            void flushCovers();
          } else if (pCv.dataset) {
            delete pCv.dataset.cover;
            if (title) {
              pCv.dataset.ct = title;
              pCv.dataset.ca = String((n && n.artist) || '');
              /* 4.0.0：补图只去这首自己那一家的搜索里找 */
              const s1 = String((n && (n.trackSource || n.source)) || '').toLowerCase();
              if (s1 === 'netease' || s1 === 'kugou' || s1 === 'qq' || s1 === 'qishui') pCv.dataset.cs = s1;
              else if (pCv.dataset.cs) delete pCv.dataset.cs;
              const kk = keyOfBox(pCv);
              if (coverKeyCache.has(kk)) setCoverImg(pCv, coverKeyCache.get(kk));
              void flushCovers();
            }
          }
          pNm.textContent = title || (zh ? '没在放歌' : 'Nothing playing');
          pAr.textContent = artist;
          /* 播放器小标签：MPV · 酷狗 / 网易云客户端 …（`ctlState.label`，按 source 上色） */
          /* #77：本地文件放的那首写「MPV · 本地」，两条标签都一样。 */
          const localNow = n && n.localFile === true;
          const localLabel = zh ? 'MPV · 本地' : 'MPV · Local';
          const pkSrc = String((n && (n.cfgSource || n.source)) || '');
          /* 4.0.41（用户口径 2026-12-25）：第一颗是「当前选择的源」，颜色跟这一档走 ——
             本地播放时它照样是网易云红，不再被本地顶成灰。 */
          const pkAlias = ({ netease: 'ne', kugou: 'kg', qq: 'qq', qishui: 'qs' }[pkSrc] || '');
          /* 4.0.30（用户口径）：第一颗标签写播放器卡里选的那一档；临时接管只影响第二颗。 */
          const cfgLabel = String((n && (zh ? (n.cfgLabel || '') : (n.cfgLabelEn || n.cfgLabel || ''))) || '');
          const forced = Boolean(cfgLabel) && String((n && n.cfgBackend) || '') !== String((n && n.backend) || '');
          /* 4.0.41（用户口径 2026-12-25）：第一颗永远是「当前选择的源」—— 恒取播放器卡选中的那一档，
             本地文件播放、临时接管都不能把它顶掉；「本地」只出现在第二颗。 */
          const pkLabel = cfgLabel
            || String((n && (zh ? (n.label || n.backend) : (n.labelEn || n.label || n.backend))) || '');
          pSrcTag.textContent = pkLabel;
          curPlayerLabel = pkLabel;
          pSrcTag.hidden = !pkLabel;
          pSrcTag.classList.remove('ne', 'kg', 'qq', 'qs');
          if (pkAlias) pSrcTag.classList.add(pkAlias);
          pSrcTag.title = forced
            ? (zh ? `播放器卡选的是「${cfgLabel}」，这首临时交给「${String((n && n.label) || '')}」放` : `Selected: ${cfgLabel}`)
            : (pkLabel ? (zh ? `当前播放器：${pkLabel}` : `Player: ${pkLabel}`) : '');
          /* 第二条：实际音源（`ctlState.trackSource` 是这首真正从哪家取的链）。
             取不到就藏起来，绝不用档位去冒充。 */
          const trSrc = String((n && (n.trackSource || '')) || '');
          /* 第二颗是「实际播放的源」：本地 mp3 就不挂任何一家的颜色，走默认灰底。 */
          const trAlias = localNow ? '' : ({ netease: 'ne', kugou: 'kg', qq: 'qq', qishui: 'qs' }[trSrc] || '');
          const trName = zh
            ? ({ netease: '网易云', kugou: '酷狗', qq: 'QQ音乐', qishui: '汽水' }[trSrc] || '')
            : ({ netease: 'NetEase', kugou: 'Kugou', qq: 'QQ', qishui: 'Qishui' }[trSrc] || '');
          const isMpvNow = String((n && n.backend) || '').startsWith('mpv');
          const trLabel = localNow ? localLabel : (trName ? `${isMpvNow ? 'MPV · ' : ''}${trName}` : '');
          pSrcTag2.textContent = trLabel;
          pSrcTag2.hidden = !trLabel;
          pSrcTag2.classList.remove('ne', 'kg', 'qq', 'qs');
          if (trAlias) pSrcTag2.classList.add(trAlias);
          pSrcTag2.title = trLabel
            ? (zh ? `这首实际在放的音源：${trLabel}` : `Actual source: ${trLabel}`)
            : '';
          pIconPlay.style.display = playing ? 'none' : '';
          pIconPause.style.display = playing ? '' : 'none';
          pPlay.classList.toggle('on', playing);
          const dur = Number((n && (n.durSec || n.dur)) || 0);
          const pos = Number((n && (n.posSec != null ? n.posSec : n.pos)) || 0);
          pDur.textContent = dur ? fmtClock(dur) : '0:00';
          pCur.textContent = dur ? fmtClock(pos) : '0:00';
          setPct(dur ? pos / dur : 0);
          /* 音量：读回 ctlState 的 volume（0~100）；静音/0 换成带叉的喇叭 */
          const vol = Number(n && n.volume);
          const muted = !!(n && n.muted) || (Number.isFinite(vol) && vol <= 0);
          if (Number.isFinite(vol)) {
            pVolRange.value = String(Math.max(0, Math.min(100, Math.round(vol))));
            pVolVal.textContent = String(Math.round(vol));
          }
          icVolOn.style.display = muted ? 'none' : '';
          icVolOff.style.display = muted ? '' : 'none';
          pVol.classList.toggle('mute', muted);
          const key = `${title}|${String((n && n.artist) || '')}`;
          if (key !== seen) { seen = key; if (view === 'list') render(); }
          if (qp.classList.contains('on')) renderQueue();
        };

        /* ---------- 行渲染 ---------- */
        /** 这一行是不是「正在放的那一首」：歌名 + 歌手**精确**匹配，两边都必须对上。
         *  2026-12-26（用户口径）：以前只比歌名 —— 搜「蜻蜓志」出来 4 个不同歌手（黄文刚 / 石岩 /
         *  周杰伦 / 邱振哲）全都亮成「在播放」。歌名和歌手都是本插件自己记的，不会只有歌名没有歌手，
         *  所以这里不留「缺歌手就退回只比歌名」的口子：歌手对不上就是不同一首。
         *  只做两端都安全的归一：去首尾空白 + 大小写不敏感（库里的 key 本来就是小写）。 */
        const curKey = (t, a) => `${String(t == null ? '' : t).trim().toLowerCase()}|${String(a == null ? '' : a).trim().toLowerCase()}`;
        const isCurRow = (title, artist) => {
          const t = String(title == null ? '' : title).trim();
          if (!t || !cur || !cur.title) return false;
          return curKey(title, artist) === curKey(cur.title, cur.artist || cur.via || '');
        };
        const rowOf = (item, i, opts = {}) => {
          const row = el('div', 'npr-row');
          const isCur = isCurRow(item.title, item.artist);
          if (isCur) row.classList.add('playing');
          if (i < 3 && !isCur) row.classList.add('top');
          row.append(el('span', 'npr-rk', String(i + 1)));
          const mid = el('span', 'npr-mid');
          const cv = coverBox('npr-cv', item.title, item.cover, item.artist, item.coverLocal, item.source || item.client || '');
          /* 内存里已经有这张图（切歌/重画）就当场画上，不等下一轮 flush */
          if (item.cover && coverCache.has(item.cover)) setCoverImg(cv, coverCache.get(item.cover));
          else if (!item.cover) {
            const kk0 = keyOfBox(cv);
            if (coverKeyCache.has(kk0)) setCoverImg(cv, coverKeyCache.get(kk0));
          }
          const txt = el('span', 'npr-txt');
          txt.append(el('span', 'npr-nm', item.title || (zh ? '未知' : 'Unknown')));
          txt.append(el('span', 'npr-ar', item.artist || ''));
          mid.append(cv, txt);
          if (opts.tags && opts.tags.length) {
            const tg = el('span', 'npr-tags');
            for (const s of opts.tags.slice(0, 2)) {
              tg.append(el('span', `npr-tag ${s}`, SRC_TAG[s] || s));
            }
            mid.append(tg);
          }
          row.append(mid);
          row.classList.add('with-src');
          /* 4.0.36：音源列（放在「听歌」次数前面）。
             4.0.37：这一格也能点 —— 格子里的源就是这首按哪家放。 */
          const srcSpan = el('span', `npr-src ${opts.srcKind || ''}`, opts.srcLabel || '—');
          /* 4.0.42（用户口径 2026-12-25，恢复旧规则）：音源这一格自己就是「按点的那一家放」，
             跟整行（当前源）分开；没有 onSrcClick 的行（本地行）仍然冒泡到整行。 */
          if (opts.onSrcClick) {
            srcSpan.title = zh ? `点一下：用${opts.srcLabel}放这首` : `Click to play with ${opts.srcLabel}`;
            srcSpan.addEventListener('click', (ev) => {
              ev.stopPropagation();
              row.classList.add('tap');
              setTimeout(() => row.classList.remove('tap'), 320);
              opts.onSrcClick();
            });
          }
          row.append(srcSpan);
          const nSpan = el('span', 'npr-n', opts.n == null ? '' : String(opts.n));
          row.append(nSpan);
          const dSpan = el('span', 'npr-du', opts.d || '');
          /* 4.0.5：整表不刷了，格子靠这组键单独刷（源在 dataset.k，单列用当前音源） */
          dSpan.dataset.title = item.title || '';
          dSpan.dataset.artist = item.artist || '';
          row.append(dSpan);
          /* 网页版：同一行再挂三端时长（面板那边不建这几颗，样式上也不显示）。
             点任意一个时间 → 用当前音源把这首放起来（用户 2026-12-05 口径）。 */
          if (Array.isArray(opts.dur3)) {
            const on = nowDurSrc();
            for (let j = 0; j < DUR_SRC.length; j += 1) {
              const k = DUR_SRC[j];
              const cell = el('span', `npr-du npr-duk${k === on ? ' on' : ''}`, opts.dur3[j] || '');
              cell.dataset.k = k;
              cell.dataset.title = item.title || '';
              cell.dataset.artist = item.artist || '';
              cell.title = zh ? `点一下：用${DUR_TAG[k]}放这首` : `Click to play with ${DUR_TAG[k]}`;
              cell.addEventListener('click', (ev) => {
                ev.stopPropagation();
                row.classList.add('tap');
                setTimeout(() => row.classList.remove('tap'), 320);
                /* 2026-12-06（用户口径）：点哪一列就用哪一家放，不能再退回「当前音源」。 */
                void play(item, k);
              });
              row.append(cell);
            }
          }
          const last = el('span', 'npr-dt', '');
          if (opts.action) {
            const b = el('button', 'npr-mini', opts.action);
            b.type = 'button';
            last.append(b);
          } else {
            last.textContent = opts.at || '';
          }
          row.append(last);
          row.addEventListener('click', (ev) => {
            if (ev && ev.target && ev.target.classList && ev.target.classList.contains('npr-mini')) return;
            /* 点击反馈：按下先给一下浅绿，再发请求 —— 用户口径「点了要有感觉」。 */
            row.classList.add('tap');
            setTimeout(() => row.classList.remove('tap'), 320);
            if (opts.onClick) opts.onClick();
            else void play(item);
          });
          return row;
        };

        /** 4.0.5：点完歌立刻把这一行的时长格子写上（整表已经不自动刷了，不能让格子干等流水）。
         *  kind 就是刚点的这一家；三列格子按 dataset.k 认，单列格子就是当前音源这一格。 */
        const paintRowDur = (title, artist, kind, sec) => {
          if (!root || !root.querySelectorAll) return;
          const s = Math.round(Number(sec) || 0);
          if (!(s > 0)) return;
          const ti0 = String(title || '');
          const ar0 = String(artist || '');
          const want = fmtClock(s);
          for (const cell of root.querySelectorAll('.npr-du')) {
            if ((cell.dataset.title || '') !== ti0) continue;
            if ((cell.dataset.artist || '') !== ar0) continue;
            const k = cell.dataset.k || kind;
            if (k !== kind) continue;
            if ((cell.textContent || '') !== want) cell.textContent = want;
          }
        };

        const play = async (item, srcWant) => {
          if (busyPlay) return;
          if (!item || !item.title) return;
          busyPlay = true;
          try {
            const srcNow = String(srcWant || srcWantDefault() || sourceOf(item) || '');
            /* 2026-12-05（用户口径）：点的是哪一栏，就用那一家的 MPV 后端放 ——
               只把 source 传下去是不够的（后端只认 forceBackend），
               否则点网易云的记录会拿网易云 id 去当前那档（酷狗）找，直接报「没有这个源」。 */
            const FB = { netease: 'mpv-netease', kugou: 'mpv-kugou', qq: 'mpv-qq', qishui: 'mpv-qishui' };
            const fb = (srcWant && FB[srcWant]) ? FB[srcWant] : '';
            /* 2026-12-06（用户口径）：在网易云 / 酷狗 / QQ 某一栏里点歌，就用那一栏的源放。
               但那一栏要是没有自己的 ID（比如这首只在网易云听过，却在酷狗栏里点到），
               direct 会直接回「这一版没有酷狗 hash，放不了」—— 这种情况改成让后端按歌名
               去那一家搜一版，宁可多花一次搜索也要按选的源放起来。 */
            const canDirect = !srcWant || idReadyFor(item, srcWant);
            const r = await ctx.invoke('play', [playArgsOf(item, {
              source: srcNow,
              ...(fb ? { forceBackend: fb } : {}),
              /* 4.0.0（用户口径 2026-12-05）：页面上的点歌都是固定记录、有明确 ID ——
                 标成 direct，后端就只按这个 ID 放，不再拿歌名去搜一版、更不会回「请按候选定准歌名」。 */
              direct: canDirect,
              /* 4.0.27：搜索页点的是**这一栏这一条**的具体版本 —— 别让本地同名文件顶掉。 */
              localFile: false,
              /* 2026-12-06（用户口径）：陪听记忆页 = 我们自己库里攒的记录 → db（放之前要核对）。 */
              origin: 'db',
              /* 4.0.37：QQ 的 songmid 优先用记录自己的 id。老记录里的 qmid 可能是个
                 「mid」而不是能取链的 songmid（12-09 那条《太阳》就是），拿它盖掉 id
                 会让后端直接回「取不到可用直链」。id 为空时才退回 qmid。 */
              ...(item.qmid && !item.id ? { songmid: item.qmid } : {}),
              /* 带上封面地址：后端会记进 data/covers.json，之后队列/播放条/历史都靠它出图 */
              ...(item.cover ? { cover: item.cover } : {}),
            })]);
            showPlayResult(r, (m, args) => ctx.invoke(m, args), zh, r && r.ok ? viaLabelOf(srcNow) : '', srcNow);
            if (!r || !r.ok) {
              /* 2026-12-06（用户口径）：「这一家没有这首歌就停在那儿，不要拿别的歌顶上」——
                 点歌失败立刻停掉当前播放，别让上一首/队列里的别的歌继续放着冒充。 */
              try { await ctx.invoke('ctl', [{ action: 'stop' }]); } catch { /* 客户端源停不了就算了 */ }
              setTimeout(() => void tickCtl(), 300);
              return;
            }
            if (r && r.ok) {
              /* 4.0.5（用户口径 2026-12-06）：「时间不要二三十秒以后才出现」——
                 后端这次点歌已经把时长带回来了（库里有就直接用、没有就当场查一次），
                 点完就把这一格写上，不等下一轮流水采集。 */
              const gotMs = Number(r.durationMs) || 0;
              if (gotMs > 0 && (!r.durationSource || r.durationSource === srcNow || !srcNow)) {
                const sec = Math.round(gotMs / 1000);
                item.durByClient = item.durByClient || {};
                item.durByClient[srcNow] = { sec, at: new Date().toISOString(), id: String((item.songId || item.id) || '') };
                paintRowDur(item.title, item.artist, srcNow, sec);
              }
              /* 点了就把播放条先切到这首（歌名 / 歌手 / 封面），不等 1.6 秒后那次核对。
                 封面地址先挂上，命中本地文件秒出，没命中后端会现下到本地再回。 */
              try {
                paintCtl({
                  ...(cur || {}),
                  title: item.title,
                  artist: item.artist || '',
                  /* 点了就先按这一栏的音源显示第二条标签，等 ctlState 回来再以实际为准。 */
                  trackSource: srcNow || (cur && cur.trackSource) || '',
                  cover: item.cover || '',
                  playing: true,
                  posSec: 0,
                });
              } catch { /* 画不上就等 tick */ }
              /* 后端这次点歌顺手把封面找好了（本地命中就秒回）—— 直接画到播放条，
                 不用等那一屏慢慢补图。 */
              if (r.cover) {
                try {
                  setCoverImg(pCv, r.cover);
                  if (pCv.dataset) delete pCv.dataset.unloaded;
                  const kk = `${String(item.title || '')}|${String(item.artist || '')}`;
                  noteCover(coverKeyCache, coverKeyTried, kk, r.cover);
                  if (item.cover) noteCover(coverCache, coverTried, item.cover, r.cover);
                } catch { /* 图挂不上不影响播放 */ }
              }
              setTimeout(() => void tickCtl(), 260);
              /* 后端说 ok 只代表「命令被收了」——VIP / 版权受限的直链 mpv 根本解不开。
                 1.6 秒后回头看一眼播放条到底是谁，不是这一首就明说，别让人以为在放。 */
              const want = String(item.title || '').trim();
              setTimeout(async () => {
                try {
                  const st = await ctx.invoke('ctlState', []);
                  paintCtl(st);
                  const got = String((st && st.title) || '').trim();
                  if (want && got && !got.includes(want.slice(0, 4)) && !want.includes(got.slice(0, 4))) {
                    /* 2026-12-06（用户口径）：在某一栏点歌没放成，直接说「这个源放不了，选其他源」，
                       并且立刻停 —— 不许继续放别的歌冒充这首。 */
                    const nm = FAIL_SRC_NAME[srcNow] || '';
                    try { await ctx.invoke('ctl', [{ action: 'stop' }]); } catch { /* 停不了就算了 */ }
                    toast(zh
                      ? (nm ? `${nm}这个源没放成：《${want}》——请选其他源播放` : `这首没放成：《${want}》——多半是 VIP / 版权受限，换别的源试试`)
                      : `Did not start: ${want}`, 'bad');
                    setTimeout(() => void tickCtl(), 300);
                  } else if (got && /试听|preview/i.test(got)) {
                    /* 是这一首，但只给到试听片段 —— 说清。
                       后端已经判好原因（会员到期 / 登录失效带会员到期日），优先照它的原话，
                       不再一律甩「要 VIP / 版权受限」。 */
                    if (r && (r.needLogin || r.vipExpired) && (r.message || r.error)) {
                      toast(String(r.message || r.error), 'bad');
                    } else {
                      const nm2 = FAIL_SRC_NAME[srcNow] || '';
                      toast(zh
                        ? (nm2
                          ? `${nm2}这个源只给到试听片段（要 VIP / 版权受限）—— 要听整首请选其他源`
                          : '这首只给到试听片段（要 VIP / 版权受限）—— 要听整首请选其他源')
                        : 'Only a preview segment — pick another source for the full song', 'bad');
                    }
                  }
                } catch { /* 读不到就不打扰 */ }
              }, 1600);
            }
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), 'bad');
          } finally {
            busyPlay = false;
          }
        };

        /* ---------- 列表内容 ---------- */
        /** 本地文件：交给 MPV 直接放（后端会先确认当前就是 MPV 档）。 */
        const playLocalFile = async (x) => {
          if (!x || !x.file) return;
          try {
            const r = await ctx.invoke('playLocal', [{ file: x.file, title: x.title, artist: x.artist }]);
            if (r && r.ok) {
              toast(zh ? `本地播放：${x.title}` : `Playing ${x.title}`, 'ok');
              setTimeout(() => void tickCtl(), 400);
            } else {
              toast(String((r && r.error) || (zh ? '这个文件放不了' : 'Cannot play')), 'bad');
            }
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), 'bad');
          }
        };
        /* 4.0.42（用户口径 2026-12-25）：分栏改成「只读这一源的记录」——
           一首歌在这家播过就出现在这一栏，别家播过只在别家那栏另出一行；
           不分栏的「播放记录 / 点击 / 最近播放」仍合一首一行。 */
        const bySrc = (list) => (NAV_SRC[nav] ? srcRows(NAV_SRC[nav]) : list);
        const rowsOf = () => {
          if (nav === 'local') {
            const list = (localList && localList.list) || [];
            return list.map((f) => ({
              title: f.title,
              artist: f.artist,
              /* 只用于显示：歌手 + 格式；传给播放器的那份不能带「 · MP3」 */
              showArtist: (f.artist ? `${f.artist} · ` : '') + f.ext,
              mb: f.mb, at: f.at, file: f.file, sec: f.sec,
            }));
          }
          if (nav === 'record') {
            /* 4.0.43（用户口径 2026-12-26）：「播放记录」改回流水账 ——
               一行一次起播（同一首播两次就是两行），「最近」列是**那一次**的时间。
               「听歌」列仍是这首歌历史上的总次数（后端按「歌名|歌手」join 聚合表带出来的 listens），
               所以次数会大于这首歌在列表里出现的行数，这不是漏记。 */
            /* 后端还是旧版（没有 plays 字段）：退回老的「按时间倒序」，不留白页 —— 宿主重启后自然切换 */
            if (!playsReady()) {
              return songs().slice().sort((a, b) => String(b.lastListenAt || b.lastAt || '')
                .localeCompare(String(a.lastListenAt || a.lastAt || '')));
            }
            const keyOfSong = (t, a) => `${String(t || '').trim()}|${String(a || '').trim()}`.toLowerCase();
            const byKey = new Map(songs().map((s) => [keyOfSong(s.title, s.artist), s]));
            const srcOfClient = (c) => {
              const k = String(c || '');
              if (k.includes('qishui')) return 'qishui';
              if (k.includes('qq')) return 'qq';
              if (k.includes('kugou')) return 'kugou';
              if (k === 'local') return 'local';
              return 'netease';
            };
            return plays().map((p) => {
              const at = String(p.at || '');
              /* 4.0.43b（用户口径 2026-12-26）：「音源」列写的是**那一次**是从哪一家放的 ——
                 以前沿用聚合表的「最后播放的那一家」，于是先 QQ 后换成网易云放的几行全变成网易云。
                 流水行自带 client，这里就按 client 定这一行的源，不再看 durByClient。 */
              const src = srcOfClient(p.client);
              const hit = byKey.get(keyOfSong(p.title, p.artist));
              if (hit) return {
                ...hit, lastListenAt: at, playAt: at,
                listens: Number(p.listens) || hit.listens || 0,
                playSrc: src,
              };
              /* 聚合表里没有这行（只听了几秒、没听满 20 秒不计次的）：照样排上，次数写 0 */
              return {
                title: p.title, artist: p.artist, artists: [p.artist].filter(Boolean),
                count: 0, listens: Number(p.listens) || 0,
                songId: p.id, id: p.id, source: src,
                hash: /^[0-9a-f]{32}$/i.test(String(p.sid || '')) ? String(p.sid) : '',
                durByClient: Number(p.dur) > 0 ? { [src]: { sec: Number(p.dur), at, id: p.id } } : {},
                lastListenAt: at, playAt: at,
                playSrc: src,
              };
            });
          }
          if (nav === 'count') return bySrc(reqs());
          return bySrc(songs());
        };

        const TITLES = {
          record: zh ? '播放记录' : 'Play history',
          count: zh ? '点击' : 'Requests',
          listen: zh ? '听歌历史' : 'History',
          local: zh ? '本地和下载' : 'Local & downloads',
          ne: zh ? '网易云' : 'NetEase',
          kg: zh ? '酷狗' : 'Kugou',
          qq: 'QQ音乐',
          qs: zh ? '汽水' : 'Qishui',
        };

        const renderArtists = () => {
          const q = kwText.trim().toLowerCase();
          let arr = artists();
          if (q) arr = arr.filter((a) => String(a.name || '').toLowerCase().includes(q));
          if (!curArtist && arr.length) curArtist = arr[0].name;
          if (curArtist && !arr.some((a) => a.name === curArtist) && arr.length) curArtist = arr[0].name;
          alist.replaceChildren();
          for (const a of arr) {
            const card = el('div', 'npr-acard');
            if (a.name === curArtist) card.classList.add('on');
            const [bg, fg] = colorOf(a.name || '?');
            /* 4.0.0：第 4 参是 artist（补图键「歌名|歌手」里那半），歌手卡没有歌名 ——
               以前传的是歌手名，键永远对不上；传空串就走 a.cover 自带地址/首字色块。
               4.0.2（用户口径 2026-12-06）：歌手头像由后端「先记录的那一端」取一次，
               取到就永久用本地那张；这里挂 data-an 只是告诉后端「这个歌手还没定过」。 */
            const cv = coverBox('npr-acv', a.name, a.cover, '', a.coverLocal);
            if (!a.cover && cv.dataset) {
              delete cv.dataset.ct;
              delete cv.dataset.ca;
              if (!a.coverMiss) {
                cv.dataset.an = String(a.name || '');
                cv.dataset.as = String(a.src || '');
              }
            }
            const box = el('span', 'npr-at');
            box.append(el('span', 'npr-anm', a.name || ''));
            box.append(el('span', 'npr-asub', `${a.tracks || 0} ${zh ? '首' : 'songs'} · ${a.listens || 0} ${zh ? '次' : 'x'}`));
            card.append(cv, box);
            card.addEventListener('click', () => {
              curArtist = a.name;
              /* 4.0.7（用户口径）：「点一下歌手，图片消失、出现文字，一会儿又出现图片」——
                 以前这里整块 renderArtists()，卡片连同头像盒一起重建，本地图还没贴上去就先
                 露出首字色块。现在只换选中态，卡片 DOM 一个都不动。 */
              for (const c of alist.children) c.classList.toggle('on', c === card);
              void renderArtistTracks();
            });
            alist.append(card);
          }
          if (!arr.length) alist.append(el('div', 'npr-empty', zh ? '没有匹配的歌手' : 'No artist'));
          renderArtistTracks();
        };

        /* 4.0.7（用户口径 2026-12-06）：「歌手统计基本上都是错的」——
           以前这里拿前端那 300 行截断表过滤，卡片上「5 首」点开只剩 2 首。
           现在走后端 artistTracks，从**全量曲库**取，跟卡片上的数字同一个口径。
           点得快时旧请求可能后回来，用 seq 丢弃，别串台。 */
        let artistSeq = 0;
        const renderArtistTracks = async () => {
          const name = curArtist;
          const seq = ++artistSeq;
          const a = artists().find((x) => x.name === name) || { listens: 0, tracks: 0, count: 0 };
          adName.textContent = name || '—';
          adSub.textContent = `${a.tracks || 0} ${zh ? '首' : 'songs'} · ${zh ? '听' : 'listened'} ${a.listens || 0} · ${zh ? '点' : 'req'} ${a.count || 0}`;
          adList.replaceChildren();
          if (!name) { adList.append(el('div', 'npr-empty', zh ? '这个歌手还没有可列的歌' : 'No tracks')); return; }
          adList.append(el('div', 'npr-empty', zh ? '载入中…' : 'Loading…'));
          let list = [];
          try {
            const r = await ctx.invoke('artistTracks', [{ name }]);
            list = (r && r.tracks) || [];
          } catch { list = []; }
          if (seq !== artistSeq || name !== curArtist) return;
          adList.replaceChildren();
          if (!list.length) { adList.append(el('div', 'npr-empty', zh ? '这个歌手还没有可列的歌' : 'No tracks')); return; }
          list.forEach((x, i) => {
            const row = el('div', 'npr-arow');
            if (isCurRow(x.title, x.artist)) row.classList.add('on');
            row.append(el('span', 'npr-ai', String(i + 1)), el('span', 'npr-an2', x.title || ''));
            /* 4.0.37（用户口径 2026-12-21）：歌手页每首也带「最近播放的源」和「最近播放时间」；
               点「音源」这一格 = 直接用那一家放（跟记忆页音源格同一套规则）。
               4.0.41：口径统一成「当前选择的源 + 实际播放的源」，最后那路是本地就写本地。 */
            const aPlayK = playSrcOf(x) || '';
            /* 歌手页音源格同一口径：只写「这首最后播放的那一家」；本地不可点，点就按当前源放。 */
            const aSrcKey = aPlayK === 'local' ? (nowDurSrc() || 'netease') : aPlayK;
            const aSrcCell = el('span', 'npr-al npr-asrc' + (aSrcKey ? ' ' + aSrcKey : ''), playSrcLabel(x) || '—');
            if (aSrcKey) {
              aSrcCell.title = zh ? `点一下：用 ${DUR_TAG[aSrcKey]} 放这首` : `Click to play with ${DUR_TAG[aSrcKey]}`;
              aSrcCell.addEventListener('click', (ev) => {
                ev.stopPropagation();
                row.classList.add('tap');
                setTimeout(() => row.classList.remove('tap'), 320);
                void play(x, aSrcKey);
              });
            }
            row.append(aSrcCell);
            row.append(el('span', 'npr-al npr-acnt', `${x.listens || 0} ${zh ? '次' : 'x'}`), el('span', 'npr-al npr-adur', durOf(x)));
            row.append(el('span', 'npr-al npr-atm', md(x.lastListenAt || x.lastAt || '')));

            row.addEventListener('click', () => {
              row.classList.add('tap');
              setTimeout(() => row.classList.remove('tap'), 320);
              /* 「当前音源」：手上有这一版的 ID 就直放，没有就让后端按歌名去那一家搜一版 */
              void play(x, srcWantDefault());
            });
            adList.append(row);
          });
          /* 4.0.37：表头右侧按「列表里某一行的最后一个格子到容器右边」的距离来补 ——
             这样不管有没有滚动条、行里 padding 多少，最后一列右边缘都跟表头对齐。 */
          const firstRow = adList.querySelector('.npr-arow');
          if (firstRow && adList.getBoundingClientRect) {
            const contR = adList.getBoundingClientRect().right;
            const cellR = firstRow.lastElementChild.getBoundingClientRect().right;
            aHead.style.paddingRight = Math.max(0, Math.round(contR - cellR)) + 'px';
          } else {
            const sbw = Math.max(0, (adList.offsetWidth || 0) - (adList.clientWidth || 0));
            aHead.style.paddingRight = sbw ? `${sbw}px` : '';
          }
        };

        /* 全网三栏：一栏一家，栏头平台色条 + 名字 + 条数。
           用户口径：「一眼看到搜索的歌曲在不同平台的信息，用颜色区分平台」。
           栏内向下滚到底自动接着要下一批（每源 60 条一页），直到够 total。 */
        const SRC_NAME = {
          netease: zh ? '网易云音乐' : 'NetEase',
          kugou: zh ? '酷狗音乐' : 'Kugou',
          qq: zh ? 'QQ 音乐' : 'QQ Music',
          qishui: zh ? '汽水音乐' : 'Qishui',
        };
        const netRowOf = (k, x) => {
          const item = {
            title: String(x.name || x.title || ''),
            artist: String(x.artist || ''),
            ...x,
          };
          const [bg, fg] = colorOf(item.title || '?');
          const row = el('div', 'npr-nrow2');
          const cv = coverBox('npr-ncv', item.title, item.cover, item.artist, false, k);
          const tt = el('span', 'npr-nt');
          /* 4.0.29（用户口径）：VIP 角标以前是 <b> 的兄弟节点，而 <b> 是 block，
             角标就被挤到下一行、压在歌手名上。现在把歌名和角标裹进一条 flex 行，
             角标紧跟在名字后面，名字长了先省略号，角标不被切。 */
          const ttl = el('span', 'npr-nttl');
          ttl.append(el('b', '', item.title || '—'));
          if (Number(x.vip) >= 1) ttl.append(el('span', 'npr-vip', x.vip === 2 ? (zh ? '付费' : 'PAY') : 'VIP'));
          tt.append(ttl, el('em', '', item.artist || ''));
          const secs = Number(x.duration) || Number(x.durSec) || Number(x.sec) || 0;
          row.append(cv, tt, el('span', 'npr-nd', secs ? fmtClock(secs) : ''));
          row.title = zh ? `点这一条用 ${SRC_NAME[k]} 播` : `Play on ${SRC_NAME[k]}`;
          row.addEventListener('click', () => {
            row.classList.add('tap');
            setTimeout(() => row.classList.remove('tap'), 320);
            /* 2026-12-05（用户口径）：「点哪一栏就用哪一家的源直接放」——
               以前这里只传 item，播放走的是「播放器」卡里选的档位（当时是 MPV·酷狗），
               于是点网易云的歌会拿网易云 id 去酷狗找，弹「酷狗没有这个源」。 */
            void play(item, k);
          });
          return row;
        };
        const netCntText = (st) => (st.total > st.loaded ? `${st.loaded}/${st.total}` : String(st.loaded));
        /* 一栏滚到底再要一页：只往这一栏里追加行，不重画整页，滚动位置保住 */
        const netLoadMore = async (k, sec) => {
          const st = netMore[k];
          if (!st || st.loading || st.done) return;
          const colEl = st.colEl;
          const cntEl = st.cntEl;
          if (!colEl) return;
          st.loading = true;
          const tip = el('div', 'npr-netmore', zh ? '正在取后面…' : 'Loading…');
          colEl.append(tip);
          try {
            const r = await ctx.invoke('netQuery', [{ kw: kwText.trim(), src: k, page: st.page + 1 }]);
            const c = (r && r.col) || (r && r.cols && r.cols[k]) || null;
            const list = Array.isArray(c && c.list) ? c.list : [];
            const total = Number(c && c.total) || st.total;
            let added = 0;
            for (const x of list) {
              const key = `${String(x.name || x.title || '')}|${String(x.artist || '')}`;
              if (st.seen.has(key)) continue;
              st.seen.add(key);
              colEl.insertBefore(netRowOf(k, x), tip);
              added += 1;
            }
            st.page += 1;
            st.total = total;
            st.loaded += added;
            if (!list.length || !added || st.loaded >= st.total) st.done = true;
            cntEl.textContent = netCntText(st);
            cntEl.title = st.total > st.loaded
              ? (zh ? `已载 ${st.loaded} 条，平台共 ${st.total} 条` : `${st.loaded} of ${st.total}`)
              : '';
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), 'bad');
          } finally {
            tip.remove();
            st.loading = false;
          }
          /* 补进来的一屏还是没顶满（比如一页回得很少），就再要一次，别让用户卡在半屏 */
          if (!st.done && st.loading === false) {
            const gap = (colEl.scrollHeight || 0) - (colEl.scrollTop || 0) - (colEl.clientHeight || 0);
            if (gap < 120) void netLoadMore(k, sec);
          }
        };

        /* 2026-12-05（用户口径「搜索页面还是会出现 图片出现又消失」）：
           面板里 tick 每 20 秒刷一次 snapshot，然后 render() → renderNet() 无条件
           listBox.replaceChildren() 重建三栏。三栏每一行都是 coverBox（先放首字色块，
           取到图才挂 <img>），一重建图就没了、等 flushCovers 再挂回来 ——
           看着就是「图片出现又消失」。翻页追加的行也跟着丢。
           这里先算签名（关键词 + 三栏各自的条数/错误/总数 + 结果总条数），
           跟上次一样就直接返回，DOM 一个字节都不碰。
           注意不能把 netMore[k].loaded 放进签名：翻页是往栏里 insertBefore 追加的，
           那部分行不在 netCols[k].list 里，签名一变就会被整栏重画覆盖掉。 */
        let netSig = '';
        /* 2026-12-05（用户口径）：「谁取到谁显示，取到就显示，后面不再刷新」。
           runNet 现在自己建骨架、逐栏填，填完就定稿；这里认领一下，
           只要这片网栏还是那次搜索建的，就不再整片重建（tick 每 20 秒一次 render 也不会重画）。 */
        let netHand = '';
        const renderNet = () => {
          const rows = netRows || [];
          vTitle.textContent = zh ? '全网搜索' : 'Web search';
          thN.textContent = '';
          thD.textContent = zh ? '时长' : 'Time';
          thT.textContent = '';
          if (!kwText.trim()) {
            netHand = '';
            if (netSig !== '#empty') { netSig = '#empty'; listBox.replaceChildren(); }
            if (!listBox.querySelector('.npr-empty')) {
              listBox.append(el('div', 'npr-empty', zh ? '输入关键词后回车，从网易云 / 酷狗 / QQ 一起搜' : 'Type and press Enter to search all sources'));
            }
            return;
          }
          /* 逐栏填过的那一次：DOM 已经是对的（每栏过图、翻页追加的行都在），一个字节都不碰 */
          if (netHand && netHand === kwText.trim() && listBox.querySelector('.npr-netcols')) return;
          const cols = netCols || {};
          const sig = [
            kwText.trim(),
            String(rows.length),
            String(netWhy || ''),
            ...['netease', 'kugou', 'qq', 'qishui'].map((k) => {
              const c = cols[k] || { list: [] };
              return `${(c.list || []).length}|${String(c.error || '')}`;
            }),
          ].join('§');
          /* 数据没变、三栏还在文档里 → 保持现状（图、滚动位置、翻页追加的行都留着） */
          if (sig === netSig && listBox.querySelector('.npr-netcols')) return;
          netSig = sig;
          listBox.replaceChildren();
          if (!rows.length) {
            listBox.append(el('div', 'npr-empty', netWhy
              ? (zh ? `三家都没搜到：${netWhy}` : `Nothing found: ${netWhy}`)
              : (zh ? `全网没搜到「${kwText.trim()}」` : 'Nothing found')));
            return;
          }
          const wrap = el('div', 'npr-netcols');
          for (const k of ['netease', 'kugou', 'qq', 'qishui']) {
            const c = cols[k] || { list: [], error: '' };
            const sec = el('section', `npr-netcol ${k === 'netease' ? 'ne' : k === 'kugou' ? 'kg' : k === 'qishui' ? 'qs' : 'qq'}`);
            const st = netMore[k] || { page: 1, loading: false, done: false, loaded: 0, total: 0, seen: new Set() };
            const hd = el('div', 'npr-nethd');
            const cnt = el('em', 'npr-netcnt', netCntText(st));
            hd.append(el('i', ''), el('span', 'npr-netnm', SRC_NAME[k]), cnt);
            hd.title = st.total > st.loaded
              ? (zh ? `这次取了 ${st.loaded} 条，平台一共 ${st.total} 条；往下滚自动接着取` : `${st.loaded} of ${st.total}`)
              : '';
            sec.append(hd);
            const col = el('div', 'npr-netlist');
            if (!c.list.length) {
              col.append(el('div', 'npr-netempty', c.error || (zh ? '没搜到' : 'none')));
            }
            c.list.forEach((x) => { col.append(netRowOf(k, x)); });
            sec.append(col);
            wrap.append(sec);
            /* 把这一栏的活口交给翻页用，滚动到底就续 */
            st.colEl = col;
            st.cntEl = cnt;
            netMore[k] = st;
            col.addEventListener('scroll', () => {
              if (st.loading || st.done) return;
              const gap = (col.scrollHeight || 0) - (col.scrollTop || 0) - (col.clientHeight || 0);
              if (gap < 120) void netLoadMore(k, sec);
            });
          }
          listBox.append(wrap);
        };

        const render = () => {
          /* 不管走哪个分支，画完后都让封面补齐一趟（DOM 更新完再取图） */
          setTimeout(() => { void flushCovers(); }, 0);
          const isA = view === 'artist';
          const isNet = scope === 'net';
          aview.classList.toggle('on', isA);
          /* 全网搜索是三栏卡片，不是表格，表头要收掉 */
          thead.style.display = (isA || isNet) ? 'none' : '';
          listBox.style.display = isA ? 'none' : '';
          /* 全网三栏：每栏自己滚，列表本身不出滚动条、也不滚动 */
          listBox.classList.toggle('isnet', isNet);
          player.classList.toggle('dim', isA ? false : false);
          btnList.classList.toggle('on', !isA);
          btnArtist.classList.toggle('on', isA);
          paintNav();
          if (snap) {
            sReq.textContent = String(snap.totalRequests || 0);
            sLis.textContent = String(snap.totalListens || 0);
            sArt.textContent = String(snap.storedArtists || (snap.artistsByListen || []).length || 0);
            sDur.textContent = `${((Number(snap.totalListenSec) || 0) / 3600).toFixed(1)}h`;
            foot.textContent = zh
              ? `数据来自本机听歌流水 · ${new Date(snap.at || Date.now()).toLocaleDateString()}`
              : 'From local listening log';
          }
          /* 4.0.42（用户口径 2026-12-25）：这三个数常显 —— 以前只在当前页签才写，
             没进过的那项左边一直空着（「点击」就老是空白）。 */
          navBtns.count.em.textContent = String(reqs().length);
          /* 4.0.43（用户口径 2026-12-26）：播放记录 = 流水账条数（一行一次起播，最多 500）；
             听歌历史仍是聚合表的曲目数。两边数字必须不一样，一样就说明又回退到读聚合表了。 */
          navBtns.record.em.textContent = String(playsReady() ? plays().length : songs().length);
          navBtns.listen.em.textContent = String(songs().length);
          navBtns.local.em.textContent = String((localList && localList.list && localList.list.length) || 0);
          for (const k of ['ne', 'kg', 'qq', 'qs']) {
            /* 4.0.42（用户口径 2026-12-25）：分栏计数 = 这一源自己的记录条数
               （在这家播过就计一条，别家播过也各计各的）。 */
            navBtns[k].em.textContent = String(srcRows(NAV_SRC[k]).length);
          }

          if (isA) { vTitle.textContent = zh ? '歌手' : 'Artists'; vCnt.textContent = `${artists().length} ${zh ? '位' : ''}`; renderArtists(); return; }

          if (scope === 'net') { renderNet(); vCnt.textContent = kwText.trim() ? `${(netRows || []).length} ${zh ? '条' : ''}` : ''; return; }

          vTitle.textContent = TITLES[nav] || '';
          /* 4.0.43（用户口径 2026-12-26）：播放记录那页的数字是「这首歌历史上的总次数」，
             不是本页行数 —— 表头写清楚，免得跟流水行数混淆。 */
          thN.textContent = nav === 'count' ? (zh ? '点歌' : 'Req')
            : (nav === 'record' ? (zh ? '总次数' : 'Total')
              : (nav === 'local' ? (zh ? '大小' : 'Size') : (zh ? '听歌' : 'Plays')));
          thD.textContent = nav === 'local'
            ? (zh ? '格式' : 'Type')
            : (NAV_SRC[nav]
              ? (zh ? `时长 · ${DUR_TAG[NAV_SRC[nav]]}` : `Time · ${DUR_TAG[NAV_SRC[nav]]}`)
              : (zh ? '时长' : 'Time'));
          thT.textContent = zh ? '最近' : 'Last';
          /* 网页版：歌曲页摆三端时长三列；「本地和下载」那页是文件大小/格式，退回单列；
             4.0.42：分栏行已经只属于这一源，三列里只会有一列有值 —— 也退回单列。 */
          wrap.classList.toggle('dur3', isWeb && nav !== 'local' && !NAV_SRC[nav]);

          const all = rowsOf();
          const q = kwText.trim().toLowerCase();
          const rows = q ? all.filter((x) => `${x.title || ''} ${x.artist || ''}`.toLowerCase().includes(q)) : all;
          /* 4.0.43：播放记录那是流水（次数），不是曲目数 —— 单位跟着换 */
          const unit = nav === 'record' ? (zh ? '次' : 'plays') : (zh ? '首' : 'songs');
          vCnt.textContent = q ? `${rows.length} / ${all.length} ${unit}` : `${all.length} ${unit}`;
          /* 换了导航 / 视图 / 搜索词 → 回到第一批；否则保留当前滚动位置（切歌重绘不跳回顶部） */
          listRowsAll = rows;
          const lk = `${nav}|${view}|${q}|${rows.length}`;
          const changed = lk !== listKey;
          if (changed) { listKey = lk; listShown = LIST_PAGE; }
          const keepTop = changed ? 0 : (listBox.scrollTop || 0);
          listBox.replaceChildren();
          if (!rows.length) {
            listBox.append(el('div', 'npr-empty', nav === 'local' && localList && localList.ok === false
              ? (zh ? `读不到下载目录：${localList.error || localList.dir}` : 'Cannot read download folder')
              : (zh ? '这里还是空的' : 'Nothing here')));
            return;
          }
          const shown = rows.slice(0, listShown);
          shown.forEach((x, i) => {
            if (nav === 'local') {
              listBox.append(rowOf({ title: x.title, artist: x.showArtist || x.artist }, i, {
                /* 时长多数借不到（曲库里没这首），用户口径：那就直接看文件大小 */
                n: x.mb ? `${Number(x.mb).toFixed(1)} MB` : '',
                d: x.ext || '',
                at: x.at ? md(new Date(x.at).toISOString()) : '',
                srcLabel: zh ? '本地' : 'Local',
                srcKind: 'local',
                onClick: () => void playLocalFile(x),
              }));
              return;
            }
            const navSrc = NAV_SRC[nav] || '';
            /* 音源格只显示「这首最后播放的那一家」（4.0.41 单源口径）。
               4.0.43b：只有「播放记录」是流水 —— 那一行写的是**那一次**的源（x.playSrc），
               不看聚合表的最后一家，否则先 QQ 后网易云放的几行会全变成网易云。 */
            const rowPlaySrc = (nav === 'record' && x.playSrc) ? x.playSrc : playSrcOf(x);
            /* 4.0.42（用户口径 2026-12-25，恢复旧规则）：
               整行点击 = **当前源**（在网易云/酷狗/QQ/汽水某一栏里就是那一栏的源，
               在「播放记录 / 点击 / 最近播放」这种不分栏的列表里就是后台配置的源）；
               这一版有当前源的 ID 就直放，没有就让后端按歌名去这一家搜一版 ——
               碰上「老会员到期、新会员在别家」的歌，正好靠这一步换到新源搜出来放。
               点音源格 / 点时间格 才是「按点的那一家放」。 */
            const viewSrc = navSrc || nowDurSrc() || (rowPlaySrc === 'local' ? 'netease' : rowPlaySrc);
            const clickKind = viewSrc;
            listBox.append(rowOf(x, i, {
              n: nav === 'count' ? (x.count || 0) : (x.listens || 0),
              d: durOf(x),
              dur3: isWeb && nav !== 'local' && !NAV_SRC[nav]
                ? DUR_SRC.map((k) => { const s = durSec(x, k); return s ? fmtClock(s) : ''; })
                : null,
              at: md(x.lastListenAt || x.lastAt),
              /* 4.0.41：两端一致，只写最后播放的那一家；
                 4.0.43b：播放记录那一行写的是那一次的源 */
              srcLabel: ((nav === 'record' && x.playSrc) ? (DUR_TAG[x.playSrc] || '') : playSrcLabel(x)) || '—',
              srcKind: rowPlaySrc,
              /* 4.0.42：音源格 = 按点的那一家放（本地不可点，冒泡回整行）；
                 整行 = 当前源。 */
              onSrcClick: rowPlaySrc && rowPlaySrc !== 'local' ? () => void play(x, rowPlaySrc) : null,
              onClick: () => void play(x, clickKind),
            }));
          });
          if (rows.length > shown.length) {
            listBox.append(el('div', 'npr-more',
              zh ? `已显示 ${shown.length} / ${rows.length} 首 · 继续往下滚加载` : `${shown.length} of ${rows.length} · scroll for more`));
          }
          if (!changed && keepTop) listBox.scrollTop = keepTop;
          syncHeadPad();
        };

        /* ---------- 搜索历史：本地 / 全网各存 10 条，点一条直接复搜 ---------- */
        const HIST_MAX = 10;
        const histOf = (k) => {
          try {
            const arr = JSON.parse(localStorage.getItem(`npr-hist-${k}`) || '[]');
            return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()).slice(0, HIST_MAX) : [];
          } catch { return []; }
        };
        const hist = { local: histOf('local'), net: histOf('net') };
        /* 点输入框才出历史，移开就收（点 chip 又搜完再收也一样） */
        let histOpen = false;
        const renderHist = () => {
          histWrap.replaceChildren();
          const list = hist[scope] || [];
          if (!histOpen || !list.length) { histWrap.style.display = 'none'; return; }
          histWrap.style.display = '';
          histWrap.append(el('span', 'npr-histlb', zh ? (scope === 'net' ? '全网最近' : '本地最近') : 'Recent'));
          list.forEach((w) => {
            const chip = el('button', 'npr-hchip', w);
            chip.type = 'button';
            chip.title = zh ? `再搜一次「${w}」` : `Search "${w}" again`;
            /* 先按住别让输入框失焦，否则 blur 会把历史收掉、点击落空 */
            chip.addEventListener('mousedown', (ev) => ev.preventDefault());
            chip.addEventListener('click', () => {
              kw.value = w;
              kwText = w;
              paintKwX();
              if (scope === 'net') { void runNet(w); } else { render(); }
            });
            histWrap.append(chip);
          });
        };
        const pushHist = (k, w) => {
          const v = String(w || '').trim();
          if (!v) return;
          hist[k] = [v, ...(hist[k] || []).filter((x) => x !== v)].slice(0, HIST_MAX);
          try { localStorage.setItem(`npr-hist-${k}`, JSON.stringify(hist[k])); } catch { /* 存不上就只在内存 */ }
          renderHist();
        };

        /* ---------- 交互 ---------- */
        const setScope = (next) => {
          scope = next;
          segLocal.classList.toggle('on', scope === 'local');
          segNet.classList.toggle('on', scope === 'net');
          kw.placeholder = scope === 'net' ? (zh ? '回车搜全网' : 'Enter to search web') : (zh ? '搜索歌名或歌手' : 'Search');
          if (scope === 'net') { view = 'list'; netRows = null; }
          renderHist();
          render();
        };
        segLocal.addEventListener('click', () => setScope('local'));
        segNet.addEventListener('click', () => setScope('net'));
        kw.addEventListener('input', () => {
          kwText = kw.value;
          paintKwX();
          if (scope === 'local') render();
        });
        const paintKwX = () => { kwX.classList.toggle('on', String(kw.value || '').length > 0); };
        /* 历史只在点输入框时露出来；离开就收（延迟一点点，好让点 chip 的动作先落地） */
        kw.addEventListener('focus', () => { histOpen = true; renderHist(); });
        kw.addEventListener('blur', () => {
          setTimeout(() => { histOpen = false; renderHist(); }, 160);
        });
        kwX.addEventListener('click', () => {
          kw.value = '';
          kwText = '';
          netRows = null;
          netCols = null;
          netWhy = '';
          netHand = '';
          netToken += 1;
          paintKwX();
          render();
          try { kw.focus(); } catch { /* 拿不到焦点不影响清空 */ }
        });
        kw.addEventListener('keydown', (ev) => {
          if (ev.key !== 'Enter') return;
          ev.preventDefault();
          kwText = kw.value;
          pushHist(scope, kwText);
          if (scope === 'net') void runNet();
          else render();
        });
        btnList.addEventListener('click', () => { view = 'list'; render(); });
        btnArtist.addEventListener('click', () => { view = 'artist'; render(); });

        /* 2026-12-05（用户口径）：「这个做三端 谁取到谁显示 取到就显示 后面不再刷新」。
           以前是一次 netQuery 等三家齐 —— 最慢的那家拖住整页；现在三栏各发一次
           （netQuery 带 src 走 searchOne），谁先回来先填自己那一栏，其余两栏继续显示"正在搜…"；
           每栏填完就定稿，靠 netHand 让 render 不再整片重画。 */
        let netToken = 0;
        const runNet = async (word) => {
          const q = String(word != null ? word : kwText).trim();
          if (!q) return;
          const my = ++netToken;
          vTitle.textContent = zh ? '全网搜索' : 'Web search';
          listBox.classList.add('isnet');
          netRows = [];
          netCols = { netease: { list: [], total: 0, error: '' }, kugou: { list: [], total: 0, error: '' }, qq: { list: [], total: 0, error: '' }, qishui: { list: [], total: 0, error: '' } };
          netWhy = '';
          netMore = {};
          netHand = q;
          /* 骨架一次建好：三栏位置固定，谁的货到了只往自己那一栏里填，页面不跳、不重建 */
          const wrap = el('div', 'npr-netcols');
          const box = {};
          for (const k of ['netease', 'kugou', 'qq', 'qishui']) {
            const sec = el('section', `npr-netcol ${k === 'netease' ? 'ne' : k === 'kugou' ? 'kg' : k === 'qishui' ? 'qs' : 'qq'}`);
            const cnt = el('em', 'npr-netcnt', '…');
            const hd = el('div', 'npr-nethd');
            hd.append(el('i', ''), el('span', 'npr-netnm', SRC_NAME[k]), cnt);
            const col = el('div', 'npr-netlist');
            col.append(el('div', 'npr-netempty', zh ? '正在搜…' : 'Searching…'));
            sec.append(hd, col);
            wrap.append(sec);
            box[k] = { sec, col, cnt, hd };
            netMore[k] = { page: 1, loading: true, done: false, loaded: 0, total: 0, seen: new Set(), colEl: col, cntEl: cnt };
          }
          listBox.replaceChildren(wrap);
          /* 三家各发一次，互不等待：谁先回来谁先画自己那一栏 */
          const fired = ['netease', 'kugou', 'qq', 'qishui'].map(async (k) => {
            try {
              const r = await ctx.invoke('netQuery', [{ kw: q, page: 1, src: k }]);
              if (my !== netToken) return;
              const c = (r && r.col) || (r && r.cols && r.cols[k]) || null;
              const list = Array.isArray(c && c.list) ? c.list : [];
              const total = Number(c && c.total) || list.length;
              const rowsK = list.map((x) => ({ ...x, src: x.src || k }));
              netCols[k] = { list: rowsK, total, error: String((c && c.error) || '') };
              netRows.push(...rowsK);
              const b = box[k] || {};
              const st = netMore[k] || { page: 1, loading: false, done: false, loaded: 0, total: 0, seen: new Set() };
              st.page = 1;
              st.loading = false;
              st.loaded = rowsK.length;
              st.total = total;
              st.seen = new Set(rowsK.map((x) => `${String(x.name || x.title || '')}|${String(x.artist || '')}`));
              st.done = !rowsK.length || rowsK.length >= total;
              st.colEl = b.col;
              st.cntEl = b.cnt;
              netMore[k] = st;
              if (b.col) {
                b.col.replaceChildren();
                if (!rowsK.length) {
                  b.col.append(el('div', 'npr-netempty', String((c && c.error) || (c && c.ok === false ? (zh ? '搜索失败' : 'failed') : (zh ? '没搜到' : 'none')))));
                } else {
                  rowsK.forEach((x) => b.col.append(netRowOf(k, x)));
                }
                b.col.addEventListener('scroll', () => {
                  if (st.loading || st.done) return;
                  const gap = (b.col.scrollHeight || 0) - (b.col.scrollTop || 0) - (b.col.clientHeight || 0);
                  if (gap < 120) void netLoadMore(k, b.sec);
                });
              }
              if (b.cnt) b.cnt.textContent = netCntText(st);
              if (b.hd) {
                b.hd.title = st.total > st.loaded
                  ? (zh ? `这次取了 ${st.loaded} 条，平台一共 ${st.total} 条；往下滚自动接着取` : `${st.loaded} of ${st.total}`)
                  : '';
              }
              /* 只补这一栏还没出图的封面，不重画 */
              setTimeout(() => { void flushCovers(); }, 0);
            } catch (e) {
              if (my !== netToken) return;
              const msg = e instanceof Error ? e.message : String(e);
              const b = box[k] || {};
              if (b.col) { b.col.replaceChildren(); b.col.append(el('div', 'npr-netempty', msg)); }
              if (b.cnt) b.cnt.textContent = '0';
              const st = netMore[k] || {}; st.loading = false; st.done = true; netMore[k] = st;
              netCols[k] = { list: [], total: 0, error: msg };
              toast(msg, 'bad');
            }
          });
          await Promise.allSettled(fired);
          if (my === netToken && vCnt) vCnt.textContent = (netRows || []).length ? `${(netRows || []).length} ${zh ? '条' : ''}` : '';
        };

        /* 播放条动作 */
        const ctlSend = async (action, extra) => {
          try {
            const r = await ctx.invoke('ctl', [{ action, ...(extra || {}) }]);
            if (r && r.ctl) paintCtl(r.ctl);
            if (r && r.ok === false && r.error) toast(String(r.error), 'bad');
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), 'bad');
          }
        };
        pPrev.addEventListener('click', () => void ctlSend('prev'));
        pNext.addEventListener('click', () => void ctlSend('next'));
        pPlay.addEventListener('click', () => void ctlSend('toggle'));
        pMode.addEventListener('click', () => {
          const now = String((cur && cur.mode) || 'off');
          const next = { off: 'loop', loop: 'shuffle', shuffle: 'single', single: 'off' }[now] || 'loop';
          void ctlSend('mode', { mode: next });
        });
        /* 2026-12-08（用户口径）：这一页的下载图标以前只弹一句「开始下载这首」，
           下到哪、下没下完全靠猜。给一个小进度框：条走到头显示存到哪个文件再消失。 */
        const rkDlBox = el('div', 'np-dlt');
        rkDlBox.hidden = true;
        const rkDlTitle = el('div', 'np-dlt-t', '');
        const rkDlName = el('div', 'np-dlt-n', '');
        const rkDlBar = el('div', 'np-dlt-bar');
        const rkDlFill = el('div', 'np-dlt-fill');
        rkDlBar.append(rkDlFill);
        const rkDlMeta = el('div', 'np-dlt-m', '');
        const rkDlClose = el('button', 'np-dlt-x', '×');
        rkDlClose.type = 'button';
        rkDlClose.addEventListener('click', () => { rkDlBox.hidden = true; });
        rkDlBox.append(rkDlTitle, rkDlName, rkDlBar, rkDlMeta, rkDlClose);
        document.body.append(rkDlBox);
        let rkDlHide = 0;
        const rkDlPaint = (j, name) => {
          const st = String((j && j.state) || '');
          const pct = Math.max(0, Math.min(100, Number(j && j.pct) || 0));
          clearTimeout(rkDlHide);
          rkDlBox.hidden = false;
          rkDlBox.classList.toggle('np-dlt-done', st === 'done');
          rkDlBox.classList.toggle('np-dlt-bad', st === 'error');
          rkDlName.textContent = String((j && j.title) || name || '—');
          if (st === 'done') {
            rkDlTitle.textContent = zh ? '下载完成' : 'Downloaded';
            rkDlFill.style.width = '100%';
            rkDlMeta.textContent = String((j && j.file) || '');
            rkDlHide = setTimeout(() => { rkDlBox.hidden = true; }, 3500);
            return;
          }
          if (st === 'error') {
            rkDlTitle.textContent = zh ? '下载失败' : 'Download failed';
            rkDlFill.style.width = '0%';
            rkDlMeta.textContent = String((j && j.error) || '');
            rkDlHide = setTimeout(() => { rkDlBox.hidden = true; }, 5000);
            return;
          }
          rkDlTitle.textContent = st === 'downloading' ? (zh ? '正在下载' : 'Downloading') : (zh ? '准备中' : 'Preparing');
          rkDlFill.style.width = `${pct}%`;
          rkDlMeta.textContent = `${pct}%${j && j.note ? ` · ${j.note}` : ''}`;
        };
        const rkDlWatch = async (name) => {
          let j = null;
          try { j = await ctx.invoke('dlStatus', [{}]); } catch { j = null; }
          if (!j) { rkDlPaint({ state: 'error', error: zh ? '后台没回应（读不到下载状态）' : 'No response from backend' }, name); return; }
          rkDlPaint(j, name);
          if (j.state === 'downloading' || j.state === 'preparing') { setTimeout(() => { void rkDlWatch(name); }, 900); }
        };
        pDl.addEventListener('click', async () => {
          try {
            /* 先问一句后台通不通，断了就在框里说清楚，不用干等 */
            const probe = await Promise.race([
              ctx.invoke('dlStatus', [{}]),
              new Promise((_, rej) => { setTimeout(() => rej(new Error('timeout')), 3000); }),
            ]).catch(() => null);
            if (!probe) { rkDlPaint({ state: 'error', error: zh ? '面板和后台断了（连下载状态都问不到），重载一次插件' : 'Panel lost the backend' }); return; }
            const name = String((probe && probe.title) || (cur && cur.title) || '');
            rkDlPaint({ state: 'preparing' }, name);
            const r = await ctx.invoke('dlStart', [{}]);
            if (r && r.ok === false) {
              rkDlPaint({ state: 'error', error: String(r.error || (zh ? '没能开始下载' : 'Could not start')) }, name);
              return;
            }
            /* 已经在本机（同文件跳过）也要交代清楚：写文件路径 */
            if (r && r.already) {
              rkDlPaint({ state: 'done', title: name, file: String(r.file || '') || String((probe && probe.file) || '') }, name);
              return;
            }
            void rkDlWatch(name);
          } catch (e) {
            rkDlPaint({ state: 'error', error: e instanceof Error ? e.message : String(e) });
          }
        });
        pOpen.addEventListener('click', () => { void openQueue(); });

        /* 音量：点喇叭弹竖条；拖动时先看数字，停手 160ms 再真发一条命令，避免拖一次发几十条 */
        let volTimer = 0;
        const pushVol = () => {
          const v = Number(pVolRange.value) || 0;
          pVolVal.textContent = String(v);
          icVolOn.style.display = v > 0 ? '' : 'none';
          icVolOff.style.display = v > 0 ? 'none' : '';
          clearTimeout(volTimer);
          volTimer = setTimeout(() => { void ctlSend('volume', { volume: v }); }, 160);
        };
        pVol.addEventListener('click', (ev) => {
          ev.stopPropagation();
          pVolPop.classList.toggle('on');
        });
        pVolRange.addEventListener('input', pushVol);
        pVolPop.addEventListener('click', (ev) => ev.stopPropagation());
        /* 点面板别处就把竖条收起来（和 QQ 一样，不用再点一次喇叭） */
        root.addEventListener('click', () => pVolPop.classList.remove('on'));

        /* 播放队列弹窗：照 QQ 那个「播放队列」抽屉 ——
           标题 + 共 N 首 + 白卡列表（封面 / 歌名 + 音源小标 / 歌手 / ▶），点行跳播。 */
        async function openQueue() {
          if (!cur) { try { paintCtl(await ctx.invoke('ctlState', [])); } catch { /* 读不到就先空着 */ } }
          /* 队列也一样分批：先 30 首；当前播放的那首在更后面就一次放到位，保证一开就能看到它 */
          const n = (cur && Array.isArray(cur.queue) && cur.queue.length) || 0;
          const idx = Number(cur && cur.queueIndex);
          qpShown = Math.min(n || 30, Math.max(30, Number.isFinite(idx) ? idx + 10 : 30));
          qpList.scrollTop = 0;
          renderQueue();
          qpMask.classList.add('on');
          qp.classList.add('on');
          /* 2026-12-05（用户报障「播放列表没有对齐到播放的歌」）：
             以前打开抽屉只保证当前那首在已展开的范围里，列表却停在顶部，
             歌在下面几十行之外，看着就像没对上。这里把当前行滚到列表中间；
             抽屉有过渡动画，下一帧再量一次尺寸兜底。 */
          const seekCur = () => {
            const onRow = qpList.querySelector('.npr-qrow.on');
            if (!onRow) return;
            const rr = onRow.getBoundingClientRect();
            const br = qpList.getBoundingClientRect();
            if (!br.height) return;
            if (rr.top < br.top || rr.bottom > br.bottom) {
              qpList.scrollTop += rr.top - br.top - (br.height - rr.height) / 2;
            }
          };
          seekCur();
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(seekCur);
          else setTimeout(seekCur, 16);
        }
        function closeQueue() {
          qpMask.classList.remove('on');
          qp.classList.remove('on');
        }
        async function qpJump(i) {
          await ctlSend('jump', { index: i });
          renderQueue();
        }
        async function qpRemove(i) {
          await ctlSend('remove', { index: i });
          renderQueue();
        }
        /* 2026-12-05（用户口径「图片有了以后就不要刷新了」）：
           抽屉开着时 tick 每 3 秒会调一次 renderQueue，以前这里无条件 replaceChildren，
           于是整列队列的封面每 3 秒被重建、dataURL 重新解码一次 —— 看着就是一排在闪。
           现在先算签名（歌名/歌手/音源/有没有图/当前第几首/已展开到第几首），
           跟上次一样就直接返回，不碰 DOM。 */
        let qpSig = '';
        function renderQueue() {
          const q = (cur && Array.isArray(cur.queue) && cur.queue) || [];
          const idx = Number(cur && cur.queueIndex);
          if (qpShown < 30) qpShown = 30;
          const sig = `${q.map((x) => `${x.title}|${x.artist || ''}|${x.source || ''}|${x.cover ? 1 : 0}`).join('§')}#${idx}#${qpShown}`;
          if (sig === qpSig) return;
          qpSig = sig;
          setTimeout(() => { void flushCovers(); }, 0);
          qpSub.textContent = zh ? `共 ${q.length} 首歌曲` : `${q.length} songs`;
          const keepTop = qpList.scrollTop || 0;
          qpList.replaceChildren();
          if (!q.length) {
            qpList.append(el('div', 'npr-qempty', zh ? '队列还是空的，点歌就会排进来' : 'Queue is empty'));
            return;
          }
          const shown = q.slice(0, qpShown);
          shown.forEach((x, i) => {
            const row = el('div', 'npr-qrow');
            if (i === idx) row.classList.add('on');
            const [bg, fg] = colorOf(x.title || '?');
            const cv = coverBox('npr-qcv', x.title, x.cover, x.artist, x.coverLocal === true, x.source || '', true);
            const box = el('span', 'npr-qt');
            const line1 = el('span', 'npr-qn');
            line1.append(el('span', 'npr-qnm', x.title || ''));
            const src = String(x.source || '').replace('netease', 'ne').replace('kugou', 'kg');
            if (SRC_TAG[src]) line1.append(el('span', `npr-qtag ${src}`, SRC_TAG[src]));
            const del = el('button', 'npr-qdel');
            del.type = 'button';
            del.title = zh ? '从队列移除' : 'Remove';
            del.append(ic(['M6.5 6.5l11 11', 'M17.5 6.5l-11 11'], 12));
            del.addEventListener('click', (ev) => { ev.stopPropagation(); void qpRemove(i); });
            box.append(line1, el('span', 'npr-qar', x.artist || ''));
            row.append(cv, box, del);
            row.addEventListener('click', () => {
              row.classList.add('tap');
              setTimeout(() => row.classList.remove('tap'), 320);
              void qpJump(i);
            });
            qpList.append(row);
          });
          if (q.length > shown.length) {
            qpList.append(el('div', 'npr-qmore',
              zh ? `已显示 ${shown.length} / ${q.length} 首 · 继续往下滚加载` : `${shown.length} of ${q.length} · scroll for more`));
          }
          if (keepTop) qpList.scrollTop = Math.min(keepTop, Math.max(0, qpList.scrollHeight - qpList.clientHeight));
        }
        /* 队列抽屉滚动到底再续 30 首（只重画列表，抽屉不动） */
        if (qpList.addEventListener) {
          qpList.addEventListener('scroll', () => {
            const q = (cur && Array.isArray(cur.queue) && cur.queue) || [];
            if (qpShown >= q.length) return;
            if (qpList.scrollHeight - qpList.scrollTop - qpList.clientHeight > 260) return;
            const t = qpList.scrollTop;
            qpShown += 30;
            qpList.scrollTop = t;
            renderQueue();
          }, { passive: true });
        }
        qpMask.addEventListener('click', closeQueue);
        qpViewBtn.addEventListener('click', closeQueue);
        pBarEl.addEventListener('click', (ev) => {
          const rect = pBarEl.getBoundingClientRect();
          if (!rect.width) return;
          const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
          const dur = Number((cur && (cur.durSec || cur.dur)) || 0);
          if (!dur) return;
          setPct(ratio);
          pCur.textContent = fmtClock(dur * ratio);
          void ctlSend('seek', { sec: Math.round(dur * ratio) });
        });

        /* ---------- 取数 ---------- */
        const visible = () => {
          try {
            if (!root || root.isConnected === false) return false;
            return !(root.getClientRects && root.getClientRects().length === 0);
          } catch { return true; }
        };
        async function tick() {
          /* 4.0.7（用户口径 2026-12-06）：「本地搜索里面，只要搜了，有的就列出来」——
             以前只要 300 首 / 60 位歌手，库里有 400+ 首、400 位歌手时，排在后面的歌和歌手
             搜不到、也点不到。现在整份都要，列表自己按 30 条滚动加载，一次多几十 KB 而已。 */
          try {
            snap = await ctx.invoke('snapshot', [{ rankTracks: 2000, rankArtists: 2000 }]);
          } catch (e) {
            if (!snap) snap = { status: 'error', error: String(e) };
          }
          render();
        }
        async function tickCtl() {
          try {
            const st = await ctx.invoke('ctlState', []);
            paintCtl(st);
            /* 4.0.43c（用户口径 2026-12-26）：刷新改由「流水有没有新记录」触发 ——
               ctlState 每 3 秒带回后端的流水版本号（playVer = 条数|最后一条起播时刻），
               它一变就说明刚多了一次播放（换歌、点歌、重复点放都算），立刻重取一次快照。
               不再看「是不是切歌」：同一首换个源、或者重复点放，歌名歌手都没变，以前那种判法认不出来。
               挂载时第一跳只记基准（那一刻的快照 tick() 已经取过了）。 */
            const pv = String((st && st.playVer) || '');
            if (pv) {
              const first = !playVerSeen;
              if (pv !== playVerSeen) {
                playVerSeen = pv;
                if (!first) void tick();
              }
            }
          } catch { /* 读不到就保持上一帧 */ }
        }
        async function tickLocal() {
          try { localList = await ctx.invoke('local', [{}]); } catch (e) { localList = { ok: false, list: [], error: String(e) }; }
          render();
        }
        /* 4.0.5（用户口径 2026-12-06）：「整张表打开以后就不刷新了，头像单独刷、时间单独刷，
           其他地方不要整体刷新 —— 整体刷新太耗资源。」
           所以整表只在打开 / 重新可见时取一次；这里只取 track-dur 这一份小表（几 KB），
           按「源|歌名|歌手」找到对应格子，改个文字，不动行序、不动其他列。 */
        const skDur = (x) => String(x || '').trim().toLowerCase();
        /* 4.0.5（用户口径）：整张表打开后不再定时重拉，只有时长格子单独刷。
           后端按增量读听歌流水，只回「哪个格子变了」，这里照着改那几个格子的字。 */
        let durVer = 0;
        async function tickDurs() {
          if (!root || !root.querySelectorAll) return;
          let r = null;
          try { r = await ctx.invoke('durDelta', [{ since: durVer }]); } catch { return; }
          if (!r) return;
          if (Number(r.v) < durVer) durVer = 0; else durVer = Number(r.v) || 0;
          const items = r.changes || [];
          if (!items.length) return;
          const byKey = new Map();
          for (const it of items) byKey.set(it.k, Math.round(Number(it.sec) || 0));
          const cur = nowDurSrc();
          const cells = root.querySelectorAll('.npr-du');
          let titled = 0;
          let hit = 0;
          let painted = 0;
          for (const cell of cells) {
            const ti = cell.dataset.title || '';
            if (!ti) continue;
            titled++;
            const kind = cell.dataset.k || cur;
            if (!kind) continue;
            const next = byKey.get(`${kind}|${skDur(ti)}|${skDur(cell.dataset.artist || '')}`) || 0;
            if (!(next > 0)) continue;
            hit++;
            const want = fmtClock(next);
            if ((cell.textContent || '') !== want) { cell.textContent = want; painted++; }
          }
          /* 排错用：后端把它记进 data/log/app.log（scope=panel；看它是跑了没命中，还是压根没跑） */
          try { await ctx.invoke('durDelta', [{ since: durVer, probe: { cells: cells.length, titled, hit, painted } }]); } catch { /* 记不上不影响 */ }
        }

        renderHist();
        /* 排错用：面板一挂载就留一行痕（判断「新前端到底加载了没有」） */
        try { void ctx.invoke('durDelta', [{ probe: { mounted: 1 } }]); } catch { /* 记不上不影响 */ }
        render();
        void tick();
        void tickLocal();
        void tickCtl();
        let wasVisible = visible();
        ctx.interval(() => {
          const nowVisible = visible();
          if (nowVisible && !wasVisible) { void tick(); void tickCtl(); }
          wasVisible = nowVisible;
        }, 2000);
        ctx.interval(() => { if (visible()) void tickCtl(); }, 3000);
        /* 4.0.5（用户口径）：整张表不再定时重拉（20 秒一次全量快照太耗资源），
           只有时长格子单独刷 —— 只取几 KB 的 track-dur，改文字，不动别的。 */
        ctx.interval(() => { if (visible()) void tickDurs(); }, 8000);
      },

      /** 3.x 的表格版：不再注册，留一份对着改（排错时很有用）。 */
      mountLegacy(ctx) {
                const ui = ctx.ui;
        const zh = String(ctx.language ?? 'zh').toLowerCase().startsWith('zh');
        const prefs = loadPrefs();
        let view = prefs.view;        // tracks | artists
        let metric = prefs.metric;    // request | listen
        let last = null;
        let draw = () => {};
        let busyPlay = false;
        /** 0.2.44：当前播放器对应哪一列（netease/kugou）；表格打开期间冻结，只用来点歌补时长。 */
        let currentSource = '';
        /** 面板是否重新变为可见，用于「关闭再打开」的兜底刷新；可见期间不做任何自动刷新。 */
        let panelVisible = true;
        let activeArtist = '';
        /** 0.2.40：行内歌手框的锚点；openWrap 记住被拉高的榜单外层。 */
        let openWrap = null;
        let openWrapMax = '';
        let detailAnchor = null;
        /** 0.16.63：起播途中被点掉的那一下，排队等这一趟结束再补。 */
        let pendingPlay = null;

        const statsHost = ui.h('div');
        const note = ui.msgline('');

        const tabs = ui.segmented([
          { value: 'tracks', label: zh ? '歌曲榜' : 'Songs' },
          { value: 'artists', label: zh ? '歌手榜' : 'Artists' },
        ], {
          value: view,
          size: 'sm',
          onSelect: (value) => { view = value; savePrefs({ view, metric }); void tick(); },
        });

        const metrics = ui.segmented([
          { value: 'request', label: zh ? '按点歌次数' : 'By requests' },
          { value: 'listen', label: zh ? '按听歌次数' : 'By listens' },
        ], {
          value: metric,
          size: 'sm',
          onSelect: (value) => { metric = value; savePrefs({ view, metric }); void tick(); },
        });

        const bar = ui.rowbar();
        bar.append(tabs.el, metrics.el);

        // 四张表：歌曲×2 / 歌手×2。列头不同只能建两份。
        const tSongReq = ui.table({
          head: zh ? ['#', '歌曲', '歌手', '点歌', '最近'] : ['#', 'Song', 'Artist', 'Requests', 'Last'],
          maxHeight: '38vh',
        });
        const tSongListen = ui.table({
          /* 0.2.71（用户口径）：去掉「总时长」那一列 —— 以后可能还要加别的播放器列，
             先把位置和字号腾出来。 */
          head: zh ? ['#', '歌曲', '歌手', '网易云', '酷狗', 'QQ', '听歌次数'] : ['#', 'Song', 'Artist', 'NetEase', 'Kugou', 'QQ', 'Listens'],
          maxHeight: '38vh',
        });
        tSongListen.el.classList.add('np-rank-listen');
        const tArtistReq = ui.table({
          head: zh ? ['#', '歌手', '点歌', '曲目', '最近'] : ['#', 'Artist', 'Requests', 'Tracks', 'Last'],
          maxHeight: '30vh',
        });
        const tArtistListen = ui.table({
          head: zh ? ['#', '歌手', '听歌', '曲目', '最近'] : ['#', 'Artist', 'Listens', 'Tracks', 'Last'],
          maxHeight: '30vh',
        });

        /** 点歌手后，在下面单独列出这个歌手已经记录过的所有歌。 */
        const nodeOf = (x) => (x && x.el ? x.el : x);
        const artistSection = ui.section(
          zh ? '歌手记录' : 'Artist history',
          zh ? '点歌名直接播放；再点同一个歌手收起。' : 'Click a title to play; click the same artist again to close.',
        );
        // 0.2.39：这个框和上面的榜单不同色，括号也单独上色。
        nodeOf(artistSection).classList.add('np-artist-box');
        const artistNote = ui.msgline('');
        artistNote.classList.add('np-artist-note');
        let artistTracks = [];
        let artistPlayAllBusy = false;
        const artistPlayAll = ui.button(zh ? '播放全部' : 'Play all', {
          variant: 'primary',
          size: 'sm',
          onClick: () => void playAllArtist(),
        });
        artistPlayAll.disabled = true;
        const artistClose = ui.button(zh ? '收起' : 'Close', {
          variant: 'plain',
          size: 'sm',
          onClick: () => closeArtist(),
        });
        const artistBar = ui.rowbar();
        artistBar.append(nodeOf(artistNote), artistPlayAll, nodeOf(artistClose));
        const artistTable = ui.table({
          head: zh ? ['#', '歌曲', '歌手', '点歌', '听歌', '最近'] : ['#', 'Song', 'Artist', 'Requests', 'Listens', 'Last'],
          // 0.2.40：框内首屏约 5 首歌；数据不截断，超出用鼠标滚轮看全部。
          maxHeight: '390px',
        });
        artistSection.append(artistBar, nodeOf(artistTable));
        nodeOf(artistSection).hidden = true;
        // 0.2.40：不再固定挂在四张表下面，改为插到被点歌手那行下面的一行里。
        const artistDetailTr = document.createElement('tr');
        artistDetailTr.className = 'np-artist-detail-row';
        artistDetailTr.hidden = true;
        const artistDetailTd = document.createElement('td');
        artistDetailTd.className = 'np-artist-detail-cell';
        artistDetailTr.append(artistDetailTd);
        artistDetailTd.append(nodeOf(artistSection));

        /** 独立框的标题：左右括号 + 歌手名，括号和名字都参与配色。 */
        const paintArtistNote = (name, extra = '') => {
          const bracketL = document.createElement('span');
          bracketL.className = 'np-artist-bracket';
          bracketL.textContent = '（';
          const nameEl = document.createElement('span');
          nameEl.className = 'np-artist-name';
          nameEl.textContent = name || (zh ? '未知歌手' : 'Unknown');
          const bracketR = document.createElement('span');
          bracketR.className = 'np-artist-bracket';
          bracketR.textContent = '）';
          const meta = document.createElement('span');
          meta.className = 'np-artist-meta';
          meta.textContent = extra ? ` · ${extra}` : '';
          artistNote.replaceChildren(bracketL, nameEl, bracketR, meta);
        };

        const closeArtist = () => {
          activeArtist = '';
          artistTracks = [];
          artistPlayAll.disabled = true;
          nodeOf(artistSection).hidden = true;
          artistDetailTr.hidden = true;
          artistDetailTr.remove();
          if (openWrap) {
            openWrap.style.maxHeight = openWrapMax || '';
            openWrap = null;
            openWrapMax = '';
          }
          detailAnchor = null;
          artistTable.clear();
        };

        /** 把详情行插到被点那一行下面；外层表格临时不再被固定高度截断。 */
        const placeArtistDetail = (row) => {
          if (!row) return false;
          const table = row.closest('table');
          const wrap = row.closest('.tablewrap') || (table && table.parentElement);
          const cols = (table && table.tHead && table.tHead.rows && table.tHead.rows[0]
            && table.tHead.rows[0].cells.length) || 4;
          if (openWrap && openWrap !== wrap) {
            openWrap.style.maxHeight = openWrapMax || '';
            openWrap = null;
            openWrapMax = '';
          }
          if (wrap && !openWrap) {
            openWrap = wrap;
            openWrapMax = wrap.style.maxHeight || '';
            wrap.style.maxHeight = 'none';
          }
          artistDetailTd.colSpan = cols;
          row.after(artistDetailTr);
          artistDetailTr.hidden = false;
          nodeOf(artistSection).hidden = false;
          detailAnchor = row;
          return true;
        };

        /** 榜单每 5 秒重画一次：按 data-artists 找回原来那一行，重新挂上。 */
        const reattachArtistDetail = () => {
          if (!activeArtist) return;
          const tables = [tSongReq, tSongListen, tArtistReq, tArtistListen];
          let row = null;
          for (const t of tables) {
            if (!t || t.el.hidden) continue;
            for (const r of [...(t.body.children || [])]) {
              const names = String((r.dataset && r.dataset.artists) || '').split('|');
              if (names.includes(activeArtist)) { row = r; break; }
            }
            if (row) break;
          }
          if (!row) {
            closeArtist();
            return;
          }
          placeArtistDetail(row);
        };

        const section = ui.section(
          zh ? '榜单' : 'Ranking',
          zh ? '点歌名就放那一首' : 'Click a title to play it.',
        );
        section.append(tSongReq.el, tSongListen.el, tArtistReq.el, tArtistListen.el);

        ctx.root.append(statsHost, bar, section, note);

        const date = (v) => {
          const d = new Date(v);
          return Number.isNaN(d.getTime()) ? '-' : d.toLocaleDateString();
        };

        const dur = (sec) => {
          const n = Math.max(0, Math.round(Number(sec) || 0));
          const h = Math.floor(n / 3600);
          const m = Math.floor((n % 3600) / 60);
          const s = n % 60;
          /* 0.2.32（用户口径）：时间要带秒，不能只显示分钟。 */
          if (!h) return `${m} ${zh ? '分' : 'm'} ${s} ${zh ? '秒' : 's'}`;
          return `${h} ${zh ? '小时' : 'h'} ${m} ${zh ? '分' : 'm'} ${s} ${zh ? '秒' : 's'}`;
        };

        /** 榜单条目带来源：只有酷狗自己的条目才把 songId 当 MixSongID 用，QQ 的认 songmid。 */
        const sourceOf = (t) => {
          if (t && t.source) return String(t.source);
          const cs = [...new Set((t && t.clients) || [])];
          const kg = cs.some((c) => /kugou/i.test(c));
          const ne = cs.some((c) => /netease/i.test(c));
          const qq = cs.some((c) => /qq/i.test(c));
          if (kg && !ne && !qq) return 'kugou';
          if (ne && !qq) return 'netease';
          if (qq && !ne) return 'qq';
          if (kg) return 'kugou';
          return '';
        };

        /** 歌名 → 可点的按钮（表格里用）。 */
        const playBtn = (item) => {
          const btn = ui.button(item.title, {
            variant: 'plain',
            size: 'sm',
            onClick: () => void play(item, btn),
          });
          btn.title = zh
            ? `点播《${item.title}》${item.artist ? ` — ${item.artist}` : ''}（会记一次点歌）`
            : `Play ${item.title}`;
          return btn;
        };

        const play = async (item, target) => {
          // 0.16.63：起播途中又点了一下，不能静默丢掉。
          // 点一首不在当前歌单页的歌要「切歌单页 + 顶歌 + 双击」，实测 1.4 秒左右，
          // 这期间再点一下会被 `busyPlay` 直接 return，看起来就是「点了两次才播」。改成排队一次。
          if (busyPlay) { pendingPlay = { item, target }; return; }
          busyPlay = true;
          target.classList.add('np-busy');
          // 快路径通常 0.4 秒就回来了，正常情况下这个字都来不及看清；
          // 只有歌不在当前列表、要走搜歌那套时才会停在这儿几秒，那就必须有个交代。
          const hint = target.querySelector('.np-play-hint');
          const hintText = hint ? hint.textContent : '';
          if (hint) hint.textContent = zh ? '▷ 起播中…' : '▷ starting…';
          // 0.2.44：只有「听歌榜」里当前播放器那一列缺时长时，才请后端顺手补一次；
          // 另一列缺不缺都不管，当前列已经是全的就完全不动作。
          const row = target.closest('tr');
          const inListen = !!(row && row.closest && row.closest('.np-rank-listen'));
          const kind = currentSource === 'kugou' ? 'kugou' : currentSource === 'netease' ? 'netease' : currentSource === 'qq' ? 'qq' : '';
          const hasDur = !!(kind && item.durByClient && item.durByClient[kind] && Number(item.durByClient[kind].sec) > 0);
          const needDuration = !!(inListen && kind && !hasDur);
          try {
            // args 必须是 JSON 数组（宿主协议要求），参数对象放第 0 项
            // 0.2.73：字段统一由 playArgsOf 给（榜单行/记录行的键名跟快照不一样，这里只补差异）
            const r = await ctx.invoke('play', [playArgsOf(item, {
              source: sourceOf(item),
              /* 4.0.0（用户口径 2026-12-05）：列表/歌手页这一行是记录里读出来的，ID 就是答案。 */
              direct: true,
              /* 2026-12-06（用户口径）：听歌记录（我们自己库）= db，要核对；
                 当前榜单（实时拉的源）= live，源头就是准的，不核对。 */
              origin: inListen ? 'db' : 'live',
              // 0.2.71：QQ 的直链会过期，重播要凭 songmid 重新取链（记录行里这个字段叫 qmid）
              ...(item.qmid ? { songmid: item.qmid } : {}),
              needDuration,
              durationSource: kind,
            })]);
            // 0.2.62：点歌结果统一出口 —— 失败且另一源能放时，提示框上挂「换源放」按钮（只走 MPV）
            showPlayResult(r, (m, args) => ctx.invoke(m, args), zh);
            /* 只补这一格：不 tick、不清表、不重排、不动滚动位置。
               4.0.5（用户口径 2026-12-06）：「时间不要二三十秒以后才补」——
               整张表是 20 秒才刷一次，以前只有 needDuration（这一列原本空）才就地补，
               其余都得等下一轮 tick 才看见。现在只要后端带回了时长，点完立刻把这一格画上。 */
            if (Number(r.durationMs) > 0 && (r.durationSource === kind || !r.durationSource)) {
              setClientDurCell(row, kind, Number(r.durationMs));
              item.durByClient = item.durByClient || {};
              item.durByClient[kind] = {
                sec: Math.round(Number(r.durationMs) / 1000),
                at: new Date().toISOString(),
                id: String((item.songId || item.id) || ''),
              };
            }
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), 'bad');
          } finally {
            busyPlay = false;
            target.classList.remove('np-busy');
            if (hint) hint.textContent = hintText;
            // 起播途中被点掉的那一下，等这一趟结束立刻补上（只补一次，不叠）
            const p = pendingPlay;
            pendingPlay = null;
            if (p && p.item) void play(p.item, p.target);
          }
        };

        // #34：每条记录标出音源（同一首在两个客户端听过就并排写）
        const CLIENT_TAG = {
          'netease-client': zh ? '网易云' : 'NetEase',
          'kugou-client': zh ? '酷狗' : 'Kugou',
          'qq-client': zh ? 'QQ音乐' : 'QQ Music',
          'qishui-client': zh ? '汽水' : 'Qishui',
          'mpv-netease': 'MPV·网易云',
          'mpv-kugou': 'MPV·酷狗',
          'mpv-qq': 'MPV·QQ音乐',
          'mpv-qishui': 'MPV·汽水',
          /* 4.0.41：本地 mp3 也算一路来源，但它不属于任何在线音源。 */
          local: zh ? '本地' : 'Local',
        };
        /* 4.0.41（用户口径 2026-12-25）：标签固定两位含义 ——
           前面那个永远是「当前选择的音源」，后面才是「实际播放的来源」（本地 mp3 就是「本地」）。
           所以这里不按历史顺序平铺：先把当前音源抬到最前，其余按播放过的那几路依次排。 */
        const kindOfClient = (c) => (/netease/i.test(c) ? 'netease'
          : /kugou/i.test(c) ? 'kugou'
            : /qq/i.test(c) ? 'qq'
              : /qishui/i.test(c) ? 'qishui'
                : String(c) === 'local' ? 'local' : '');
        const SOURCE_TAG = {
          netease: zh ? '网易云' : 'NetEase',
          kugou: zh ? '酷狗' : 'Kugou',
          qq: zh ? 'QQ音乐' : 'QQ Music',
          qishui: zh ? '汽水' : 'Qishui',
        };
        /* 4.0.41（用户口径 2026-12-25）：两端一致 —— 只写最后播放的那一家，
           一家在线源都没有才写「本地」。 */
        const tagOf = (t) => {
          const k = playSrcOf(t);
          if (k === 'local') return zh ? '本地' : 'Local';
          return k ? (DUR_TAG[k] || SOURCE_TAG[k] || k) : '';
        };

        /** 点歌手：在被点的那一行下面展开记录；再点同一个收起。 */
        const showArtist = async (artistName, trigger) => {
          const want = String(artistName || '').trim() || (zh ? '未知歌手' : 'Unknown');
          const clickedRow = trigger && typeof trigger.closest === 'function'
            ? trigger.closest('tr') : null;
          const fromDetail = !!(clickedRow && artistTable.body
            && clickedRow.closest('table') === artistTable.body.parentElement);
          const anchor = (fromDetail ? detailAnchor : clickedRow) || detailAnchor || null;
          // 0.2.39：同一个歌手再点一次 = 收起；每次重新打开都重新查一次。
          if (activeArtist === want && !artistDetailTr.hidden) {
            closeArtist();
            return;
          }
          activeArtist = want;
          artistTracks = [];
          artistPlayAll.disabled = true;
          if (anchor && !placeArtistDetail(anchor)) {
            nodeOf(artistSection).hidden = true;
          }
          paintArtistNote(want, zh ? '读取中…' : 'loading…');
          artistTable.clear();
          try {
            const r = await ctx.invoke('artist', [{ artist: want }]);
            if (activeArtist !== want) return;
            if (!r || !r.ok) {
              paintArtistNote(want, (r && r.error) || (zh ? '读取失败' : 'Failed'));
              artistTable.clear(zh ? '暂无' : 'None');
              return;
            }
            const count = Number(r.count) || 0;
            const listens = Number(r.totalListens) || 0;
            const req = Number(r.totalRequests) || 0;
            artistTracks = Array.isArray(r.tracks) ? r.tracks : [];
            artistPlayAll.disabled = artistTracks.length === 0;
            paintArtistNote(r.artist || want,
              zh
                ? `已记录 ${count} 首 · 点歌 ${req} 次 · 听歌 ${listens} 次`
                : `${count} songs · ${req} requests · ${listens} listens`);
            fill(artistTable, artistTracks, (t) => [
              playBtn(t), artistCell(t), t.count || 0, t.listens || 0,
              date(t.lastListenAt || t.lastAt),
            ]);
          } catch (e) {
            if (activeArtist === want) {
              paintArtistNote(want, e instanceof Error ? e.message : String(e));
              artistTable.clear(zh ? '暂无' : 'None');
            }
          }
        };

        /** 展开框旁「播放全部」：不另取歌单，按当前这份 artistTracks 的顺序。 */
        const playAllArtist = async () => {
          if (artistPlayAllBusy || !activeArtist || !artistTracks.length) return;
          artistPlayAllBusy = true;
          artistPlayAll.disabled = true;
          const oldText = artistPlayAll.textContent;
          artistPlayAll.textContent = zh ? '起播中…' : 'starting…';
          try {
            const r = await ctx.invoke('artistPlayAll', [{ artist: activeArtist }]);
            toast(
              (r && (r.message || r.error)) || (r && r.ok ? (zh ? '已开始播放' : 'Playing') : (zh ? '播放失败' : 'Failed')),
              r && r.ok ? 'ok' : 'bad',
            );
            if (r && r.ok) void tick();
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), 'bad');
          } finally {
            artistPlayAllBusy = false;
            artistPlayAll.textContent = oldText;
            artistPlayAll.disabled = !artistTracks.length;
          }
        };

        /** 歌手名做成按钮；多歌手拆成多个按钮，点任意一个都能查到同一首。 */
        const artistCell = (t, tagged = false) => {
          const names = Array.isArray(t && t.artists) && t.artists.length
            ? t.artists
            : [String((t && t.artist) || '').trim() || (zh ? '未知歌手' : 'Unknown')];
          const wrap = document.createElement('span');
          wrap.className = 'np-artist-parts';
          names.forEach((name, i) => {
            if (i) {
              const sep = document.createElement('span');
              sep.className = 'np-artist-sep';
              sep.textContent = ' / ';
              wrap.append(sep);
            }
            const btn = ui.button(name, {
              variant: 'plain',
              size: 'sm',
              onClick: () => void showArtist(name, btn),
            });
            btn.title = zh ? `查看 ${name} 已记录的歌曲` : `Show recorded songs by ${name}`;
            wrap.append(btn);
          });
          const tag = tagged && tagOf(t);
          if (tag) {
            const tail = document.createElement('span');
            tail.className = 'np-artist-tag';
            tail.textContent = ` · ${tag}`;
            wrap.append(tail);
          }
          return wrap;
        };

        /**
         * 0.2.82（用户口径）：三列时长不只是显示，**点哪一列就用那一家的 MPV 放这首** ——
         * 点 QQ 那格 → mpv-qq，点酷狗 → mpv-kugou，点网易云 → mpv-netease；
         * 跟面板当前选的那一档无关（这一下是「用这家放」，不是改默认）。
         */
        const DUR_BACKEND = { netease: 'mpv-netease', kugou: 'mpv-kugou', qq: 'mpv-qq', qishui: 'mpv-qishui' };
        const DUR_LABEL = { netease: 'MPV·网易云', kugou: 'MPV·酷狗', qq: 'MPV·QQ音乐', qishui: 'MPV·汽水' };

        /** 格子画一次：有秒数才可点，没秒数就是一个「—」。 */
        const durPaint = (cell, sec, t) => {
          const d = Math.round(Number(sec) || 0);
          cell.textContent = d > 0 ? dur(d) : '—';
          cell.__live = d > 0;
          if (cell.__dur) cell.__dur.sec = d;
          cell.classList.toggle('np-playable', d > 0);
          const kind = cell.dataset.kind || '';
          if (d > 0 && t) {
            cell.title = zh
              ? `用 ${DUR_LABEL[kind] || kind} 放《${t.title || t.name || ''}》`
              : `Play in ${DUR_LABEL[kind] || kind}`;
          } else {
            cell.removeAttribute('title');
          }
        };

        const bindDur = (cell, t, kind) => {
          cell.__dur = { t, kind };
          if (cell.__bound) return;
          cell.__bound = true;
          cell.addEventListener('click', (e) => {
            e.stopPropagation();
            if (!cell.__live) return;
            void playKind(cell.__dur.t, cell.__dur.kind, cell);
          });
        };

        const durCell = (t, kind) => {
          const sec = Number((t && t.durByClient && t.durByClient[kind] && t.durByClient[kind].sec) || 0);
          /* 0.2.86：这一页（听歌排名）没有 `el` 那个小工具 —— 它属于「此刻」页的 mount，
             这里一直是直接用 document.createElement（上面 artistCell 那几处也一样）。
             之前误用 el 导致整页报 ReferenceError: el is not defined。 */
          const cell = document.createElement('span');
          cell.className = 'np-dur';
          cell.dataset.kind = kind;
          /* 4.0.5：格子单独刷新时靠这两个值反查（整张表不再自动重绘）。 */
          cell.dataset.title = String((t && t.title) || '');
          cell.dataset.artist = String((t && t.artist) || '');
          bindDur(cell, t, kind);
          durPaint(cell, sec, t);
          return cell;
        };

        /** 点时长走这里：**强制**用这一列的 MPV 后端，面板默认档一个字不动。 */
        const playKind = async (t, kind, target) => {
          const backend = DUR_BACKEND[kind] || '';
          if (!backend) return;
          if (busyPlay) {
            toast(zh ? '上一首还在起播，等它一下' : 'Still starting the last one', 'bad');
            return;
          }
          busyPlay = true;
          target.classList.add('np-busy');
          /* 2026-12-06（用户口径）：点时间标签＝这一列那一版以前真播过、真找到过，
             那就**直接用这一列的源、这一列的 ID** 放，不再按名字核对、不再跨源。
             这一格的 ID 由 listening 记时长时顺手存进 durByClient（hash/MixSongID/网易云 id/songmid）。 */
          const col = (t && t.durByClient && t.durByClient[kind]) || {};
          const colIds = {};
          if (col.sid) colIds.hash = col.sid;
          if (col.id) {
            if (kind === 'kugou') colIds.mixSongId = col.id;
            else if (kind === 'netease') { colIds.id = col.id; colIds.songId = col.id; }
            else if (kind === 'qq') colIds.songmid = col.id;
          }
          if (col.qmid) colIds.songmid = col.qmid;
          if (col.qmmid) colIds.mediaMid = col.qmmid;
          try {
            const r = await ctx.invoke('play', [playArgsOf(t, {
              source: backend,
              /* 点哪一列就真的切到那一列的 MPV 后端（playSong 只认 forceBackend）。 */
              forceBackend: backend,
              /* 4.0.0（用户口径 2026-12-05）：点时长格 = 点这一行那条记录，只按它的 ID 放。 */
              direct: true,
              /* 2026-12-06（用户口径）：榜单/排名页点时长，数据是实时榜单 → live。 */
              origin: 'live',
              /* 0.2.84（用户口径）：只有点时长这一下要严格 —— 降档降到只剩 60 秒试听就不放，只报一句。
                 点歌名、AI 点歌那些地方不传这个，仍旧「该试听就试听」。 */
              fullOnly: true,
              ...(t && t.qmid ? { songmid: t.qmid } : {}),
              ...colIds,
            })]);
            showPlayResult(r, (m, args) => ctx.invoke(m, args), zh);
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), 'bad');
          } finally {
            busyPlay = false;
            target.classList.remove('np-busy');
          }
        };

        /**
         * 0.2.44：点歌后只改「当前播放器对应那一列」的单曲时长格子。
         * 不重画整张表 —— 行序、滚动位置、听歌次数都保持点下去那一刻的样子。
         */
        const setClientDurCell = (row, kind, ms) => {
          if (!row || !(Number(ms) > 0)) return;
          /* 0.2.82：时长格现在是一个 `.np-dur` span（宿主还会把每个 cell 再包一层 td），
             按 data-kind 直接找里面那个 span —— 改 td.textContent 会把监听一起冲掉，
             也不能靠列号（补这一格的调用点只认 kind，不认布局）。 */
          const span = row.querySelector ? row.querySelector(`.np-dur[data-kind="${kind}"]`) : null;
          if (span) {
            durPaint(span, Number(ms) / 1000, span.__dur && span.__dur.t);
            return;
          }
          const idx = kind === 'kugou' ? 4 : kind === 'netease' ? 3 : kind === 'qq' ? 5 : -1;
          const cell = idx >= 0 && row.cells ? row.cells[idx] : null;
          if (cell) cell.textContent = dur(Math.round(Number(ms) / 1000));
        };

        /**
         * 0.2.27：前三名卡片整块去掉，表格直接从第 1 名开始列。
         * 点歌名仍走同一套 play()，不再有「前三名单独展示」的空档。
         */
        const fill = (table, items, cells, rowOf) => {
          table.clear(items.length === 0 ? (zh ? '暂无' : 'None') : null);
          for (const item of items) {
            const row = table.addRow([ui.chip(String(item.rank), 'plain'), ...cells(item)]);
            const mark = rowOf ? rowOf(item) : null;
            if (mark && row.dataset) {
              if (mark.artist) row.dataset.artist = mark.artist;
              if (mark.artists) row.dataset.artists = mark.artists;
            }
          }
        };

        const showTables = () => {
          const songsMode = view === 'tracks';
          tSongReq.el.hidden = !(songsMode && metric === 'request');
          tSongListen.el.hidden = !(songsMode && metric === 'listen');
          tArtistReq.el.hidden = !(!songsMode && metric === 'request');
          tArtistListen.el.hidden = !(!songsMode && metric === 'listen');
        };

        draw = (s) => {
          last = s;
          currentSource = String((s && s.playerSource) || '');
          const limits = s.limits || { rankTracks: 0, rankArtists: 0 };

          statsHost.replaceChildren(ui.statgrid([
            {
              k: zh ? '总点歌' : 'Total requests',
              v: s.totalRequests ?? 0,
              unit: zh ? '次' : '',
              accent: metric === 'request',
            },
            {
              k: zh ? '总听歌' : 'Total listens',
              v: s.totalListens ?? 0,
              unit: zh ? '次' : '',
              accent: metric === 'listen',
            },
            { k: zh ? '收录歌曲' : 'Songs', v: s.storedTracks ?? 0, unit: zh ? '首' : '' },
            {
              k: zh ? '收录歌手' : 'Artists',
              v: s.storedArtists ?? 0,
              unit: `· ${limits.rankTracks}${zh ? '首' : ''}`,
            },
          ]));

          showTables();

          const artistsOf = (x) => (Array.isArray(x && x.artists) && x.artists.length
            ? x.artists
            : [String((x && (x.artist || x.name)) || '').trim()])
            .filter(Boolean).join('|');

          if (view === 'tracks') {
            fill(tSongReq, s.tracks || [], (t) => [playBtn(t), artistCell(t, true), t.count, date(t.lastAt)], (t) => ({ artists: artistsOf(t) }));
            fill(tSongListen, (s.tracksByListen || []), (t) => [playBtn(t), artistCell(t, true), durCell(t, 'netease'), durCell(t, 'kugou'), durCell(t, 'qq'), t.listens], (t) => ({ artists: artistsOf(t) }));
          } else {
            fill(tArtistReq, s.artists || [], (a) => [artistCell({ artist: a.name, artists: a.artists }), a.count, a.tracks ?? 0, date(a.lastAt)], (a) => ({ artists: artistsOf(a) }));
            fill(tArtistListen, (s.artistsByListen || []), (a) => [artistCell({ artist: a.name, artists: a.artists }), a.listens, a.tracks ?? 0, date(a.lastAt)], (a) => ({ artists: artistsOf(a) }));
          }

          reattachArtistDetail();

          if (s.migrating) {
            /* 4.0.18：首次升级要把老流水重放成表，这期间别显示「0 首 / 0 次」，会被当成数据被清。 */
            const p = s.migrateProgress || {};
            note.classList.remove('bad');
            note.textContent = zh
              ? `正在整理历史听歌记录…${p.lines ? `已读 ${p.lines} 行` : ''}（升级只做一次，稍等）`
              : `Migrating listening history…${p.lines ? ` ${p.lines} lines` : ''} (one-time)`;
            return;
          }
          if (s.status === 'unavailable') {
            note.classList.add('bad');
            note.textContent = zh
              ? `读不到点歌账本${s.error ? `：${s.error}` : ''}`
              : 'Ledger unavailable';
            return;
          }
          note.classList.remove('bad');
          note.textContent = zh
            ? `点歌 ${s.totalRequests ?? 0} 次 · 听歌 ${s.totalListens ?? 0} 次 · 点歌名即点播 · 更新于 ${new Date().toLocaleTimeString()}`
            : `${s.totalRequests ?? 0} requests · ${s.totalListens ?? 0} listens · updated ${new Date().toLocaleTimeString()}`;
        };

        async function tick() {
          try {
            draw(await ctx.invoke('snapshot', [{}]));
          } catch (e) {
            note.classList.add('bad');
            note.textContent = e instanceof Error ? e.message : String(e);
          }
        }

        const panelOnScreen = () => {
          try {
            if (!ctx.root || ctx.root.isConnected === false) return false;
            return !(ctx.root.getClientRects && ctx.root.getClientRects().length === 0);
          } catch {
            return true;
          }
        };

        panelVisible = panelOnScreen();
        void tick();
        /* 0.2.44：表格打开期间不再每 5 秒重画。
           只有「关掉再打开」这种从不可见回到可见的瞬间才拉一次全量快照，
           切换歌曲榜/歌手榜、点歌/听歌口径在 onSelect 里单独刷新。 */
        ctx.interval(() => {
          const nowVisible = panelOnScreen();
          if (nowVisible && !panelVisible) void tick();
          panelVisible = nowVisible;
        }, 2000);
      },
    },

    search: {
      /**
       * 4.0.23（用户口径）：音乐搜索页照「陪听记忆」那套布局重建，主作用是看榜。
       * 左栏：音源（网易云 / 酷狗 / QQ）→ 分组 → 榜名；右栏：当前榜的曲目列表
       * （名次 / 封面 / 歌名·歌手 / 时长），点一行用那一家的 MPV 放。
       * 这一版先把布局放好（骨架 + 真数据），细节排布等用户继续设计。
       */
      mount(ctx) {
        const doc = ctx.root.ownerDocument ?? document;
        const zh = String(ctx.language ?? 'zh').toLowerCase().startsWith('zh');
        const isWeb = !!(ctx && ctx.web);
        const el = (tag, cls, text) => {
          const n = doc.createElement(tag);
          if (cls) n.className = cls;
          if (text !== undefined && text !== null) n.textContent = text;
          return n;
        };
        const NAME = {
          netease: zh ? '网易云' : 'NetEase',
          kugou: zh ? '酷狗' : 'Kugou',
          qq: zh ? 'QQ 音乐' : 'QQ Music',
          qishui: zh ? '汽水' : 'Qishui',
        };
        const DOT = { netease: 'var(--npr-ne)', kugou: 'var(--npr-kg)', qq: 'var(--npr-qq)', qishui: 'var(--npr-qs)' };
        const BACKEND = { netease: 'mpv-netease', kugou: 'mpv-kugou', qq: 'mpv-qq', qishui: 'mpv-qishui' };

        const root = el('div', isWeb ? 'npr web3' : 'npr');
        const side = el('aside', 'npr-side split');
        const mainEl = el('div', 'npr-main');
        root.append(side, mainEl);
        ctx.root.append(root);

        /* ---------- 左栏上：音源选择 ---------- */
        const sideTop = el('div', 'npr-stk');
        sideTop.append(el('div', 'npr-sect', zh ? '音源' : 'Source'));
        const srcBox = el('div', 'npr-srcs');
        const srcBtns = {};
        for (const k of ['netease', 'kugou', 'qq', 'qishui']) {
          const b = el('button', 'npr-nav');
          b.type = 'button';
          const d = el('i', 'npr-dot');
          d.style.background = DOT[k];
          b.append(d, el('span', 'npr-navt', NAME[k]));
          const em = el('em', 'npr-nave', '');
          b.append(em);
          b.addEventListener('click', () => { if (src !== k) void pickSource(k); });
          srcBtns[k] = { b, em };
          srcBox.append(b);
        }
        sideTop.append(srcBox);
        side.append(sideTop);

        /* ---------- 左栏下：当前音源的排行榜 ---------- */
        const sideBot = el('div', 'npr-sbots');
        sideBot.append(el('div', 'npr-sect', zh ? '当前音源排行榜' : 'Charts'));
        const catBox = el('div', 'npr-cat');
        sideBot.append(catBox);
        const foot = el('div', 'npr-foot', '');
        sideBot.append(foot);
        side.append(sideBot);

        /* ---------- 右栏顶栏 ---------- */
        const bar = el('div', 'npr-bar');
        const vTitle = el('h2', 'npr-vtitle', zh ? '选一个榜' : 'Pick a chart');
        const vCnt = el('span', 'npr-vcnt', '');
        const grow = el('span', 'npr-grow');
        /* 用户口径 2026-12-09：顶栏「刷新」取消 —— 榜单只按每小时快照走，需要最新就等下一轮 */
        /* 2026-12-09 晚（用户口径）：原来「刷新」那个位置放「播放全部」——整个榜从第一首开始放，其余排队 */
        const playAllBtn = el('button', 'npr-pabtn', zh ? '播放全部' : 'Play all');
        playAllBtn.type = 'button';
        playAllBtn.disabled = true;
        bar.append(vTitle, vCnt, grow, playAllBtn);
        mainEl.append(bar);

        /* ---------- 顶部标签（用户口径 2026-12-10）----------
           一个页面两种看法：左边还是「榜单」（原来的整页），
           另一格是「跨平台变化」—— 三源同步上升 / 今日涨幅 / 新歌 / 还可以听。
           数据来自后端同步轮结束时算好的 digest，点一下标签才拉，不拖慢打开速度。 */
        const tabs = el('div', 'npr-tabs');
        const tabCharts = el('button', 'npr-tab on', zh ? '榜单' : 'Charts');
        const tabCross = el('button', 'npr-tab', zh ? '跨平台变化' : 'Cross-platform');
        tabCharts.type = 'button';
        tabCross.type = 'button';
        /* 跨平台那一格上带个数字徽标：两平台以上同升有几首，一眼就知道今天有没有东西看 */
        const tabCrossBadge = el('em', 'npr-tabn', '');
        tabCross.append(tabCrossBadge);
        tabs.append(tabCharts, tabCross);
        mainEl.insertBefore(tabs, bar);

        /* ---------- 右栏表头 ---------- */
        const thead = el('div', 'npr-thead');
        const thNum = el('span', 'npr-th', '#');
        const thMid = el('span', 'npr-th', zh ? '歌名 / 歌手' : 'Title / Artist');
        /* 五列对比名次（用户口径 2026-12-09）：1h / 6H / 今日 / 昨天 / 上周 */
        const thCmp = el('span', 'npr-th npr-cmp3');
        for (const t of [
          zh ? '1h' : '1h',
          zh ? '6H' : '6H',
          zh ? '今日' : 'T0',
          zh ? '昨天' : 'Y',
          zh ? '上周' : 'W',
        ]) thCmp.append(el('span', 'npr-cmph', t));
        const thD = el('span', 'npr-th r npr-thk', zh ? '时长' : 'Time');
        thead.append(thNum, thMid, thCmp, thD);
        mainEl.append(thead);

        const listBox = el('div', 'npr-list');
        mainEl.append(listBox);

        /* 跨平台变化那一格（默认藏着，点标签才画） */
        const crossBox = el('div', 'npr-cross');
        crossBox.style.display = 'none';
        mainEl.append(crossBox);
        let tabMode = 'charts';

        /* ---------- 状态 ---------- */
        let cat = null;
        let src = 'netease';
        let curId = '';
        let curName = '';
        let curInfo = null;
        let rows = [];
        let seq = 0;
        /* 4.0.23（用户口径 2026-12-09）：分两种环境——
           · 网页（ctx.web）：图片直接走浏览器拉 CDN，跟 go-music-dl 一样；
           · 软件页签：webview 连外网图会被挡（还容易被对端限流），
             所以只收后端转好的 dataURL（一批 40 张，后端并发 4）。 */
        const dataMode = !isWeb;
        const IMG_BASE = (() => {
          try {
            const o = String((typeof location !== 'undefined' && location.origin) || '');
            if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(o)) return o;
          } catch { /* 不在网页里就算了 */ }
          return 'http://127.0.0.1:58123';
        })();
        const coverData = new Map();     // CDN 地址 → dataURL
        const imgByUrl = new Map();      // CDN 地址 → 这一屏里的 <img>
        const pendingUrls = [];
        let flushTimer = null;
        const bindImg = (url, img) => {
          const u = String(url || '');
          if (!u) return;
          const hit = coverData.get(u);
          if (hit) { img.src = hit; return; }
          const list = imgByUrl.get(u) || [];
          list.push(img);
          imgByUrl.set(u, list);
          if (!pendingUrls.includes(u)) pendingUrls.push(u);
        };
        /* 2026-12-09（用户口径）：封面偶尔整批取不到（后端在忙 / 对端限流），
           以前这一批就丢掉、那一屏永远留首字。现在失败的地址放回队列再取一次，最多两轮。 */
        const coverTries = new Map();
        const flushCovers = () => {
          if (flushTimer) return;
          flushTimer = setTimeout(async () => {
            flushTimer = null;
            if (pendingUrls.length) {
              const batch = pendingUrls.splice(0, 40);
              try {
                const r = await ctx.invoke('coverData', [{ urls: batch, limit: 40 }]);
                const by = (r && r.byUrl) || {};
                for (const [u, d] of Object.entries(by)) {
                  coverData.set(u, d);
                  for (const img of (imgByUrl.get(u) || [])) img.src = d;
                }
                for (const u of batch) {
                  if (by[u]) continue;
                  const n = (coverTries.get(u) || 0) + 1;
                  coverTries.set(u, n);
                  if (n <= 2 && !pendingUrls.includes(u)) pendingUrls.push(u);
                }
              } catch {
                for (const u of batch) {
                  const n = (coverTries.get(u) || 0) + 1;
                  coverTries.set(u, n);
                  if (n <= 2 && !pendingUrls.includes(u)) pendingUrls.push(u);
                }
              }
            }
            if (pendingUrls.length) flushCovers();
          }, 150);
        };
        const fmtDur = (ms) => {
          const s = Math.round((Number(ms) || 0) / 1000);
          if (!s) return '—';
          return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
        };

        /* ---------- 画列表 ---------- */
        const paintRows = () => {
          listBox.replaceChildren();
          imgByUrl.clear();
          if (!rows.length) {
            listBox.append(el('div', 'npr-empty', zh ? '这个榜还没取到歌' : 'No songs'));
            return;
          }
          rows.forEach((it, i) => {
            const row = el('div', 'npr-row');
            if (i < 3) row.classList.add('top');
            /* 名次 + 涨跌标（用户口径 2026-12-09）：基数是「前一个表」（上一整点版），
               上一整点缺就退到「昨天最后一版」；上升红、下降绿，持平不画 */
            const rk = el('span', 'npr-rk');
            const rkNow = Number(it.rank || i + 1);
            rk.append(el('span', 'npr-rkn', String(rkNow)));
            /* 口径（用户 2026-12-09）：NEW 看昨天和上周两版 —— 两边都没有这首才标 NEW（绿）；
               有昨天名次就按「今天 vs 昨天」画涨跌，都没有（没基线）也标 NEW */
            const dRank = Number(it.dayRank) || 0;
            const wRank = Number(it.weekRank) || 0;
            if (!dRank && !wRank) {
              rk.append(el('span', 'npr-new', 'NEW'));
            } else if (dRank && dRank !== rkNow) {
              const up = dRank > rkNow;
              rk.append(el('span', `npr-dlt ${up ? 'up' : 'down'}`, (up ? '+' : '-') + Math.abs(dRank - rkNow)));
            }
            row.append(rk);
            const mid = el('span', 'npr-mid');
            const cv = el('span', 'npr-cv', '');
            const txt = el('span', 'npr-txt');
            const nmEl = el('span', 'npr-nm', it.name || it.title || '');
            /* 会员/付费标记（v=1 会员可听，v=2 数字专辑） */
            if (Number(it.vip) >= 1) {
              nmEl.append(el('span', 'npr-vip', Number(it.vip) === 2 ? (zh ? '付费' : 'PAY') : 'VIP'));
            }
            txt.append(nmEl, el('span', 'npr-ar', it.artist || ''));
            mid.append(cv, txt);
            row.append(mid);
            /* 五列（用户口径 2026-12-09 晚，列序 1h / 6H / 今日 / 昨天 / 上周）：
               每格只显示「那时候的名次相对现在差多少」的算出来的数：升 +N 红、降 -N 绿；
               那时候没有记录就画「—」，名次一样写 0。
               1h = 上一整点；6H = 今天 6 小时前那版（缺→今天首版，缺→昨天最后版）；
               今日 = 今天第一版；昨天 = 昨天最后一版；上周 = 一周前最后一次记录 */
            const cmp3 = el('span', 'npr-cmp3');
            const dltCell = (v) => {
              const has = Number(v) > 0;
              if (!has) return el('span', 'npr-cmpv off', '—');
              const d = Number(v) - rkNow;
              if (!d) return el('span', 'npr-cmpv', '0');
              const cell = el('span', 'npr-cmpv');
              cell.append(el('span', `npr-dlt ${d > 0 ? 'up' : 'down'}`, (d > 0 ? '+' : '-') + Math.abs(d)));
              return cell;
            };
            cmp3.append(dltCell(it.prevRank));
            cmp3.append(dltCell(it.rank6h));
            cmp3.append(dltCell(it.firstRank));
            cmp3.append(dltCell(it.dayRank));
            /* 上周：固定数字，没有就留空（用户口径 2026-12-09） */
            {
              const w0 = Number(it.weekRank) || 0;
              cmp3.append(el('span', 'npr-cmpv', w0 ? String(w0) : ''));
            }
            row.append(cmp3);
            row.append(el('span', 'npr-du', fmtDur(it.durMs)));
            /* 4.0.23（用户口径）：封面照 go-music-dl，直接让浏览器抓 CDN 直链，
               不走本地缓存/匹配；没图或加载失败才退首字色块。 */
            if (it.cover) {
              const img = el('img', 'npr-cvi on');
              if (dataMode) {
                /* 软件里：等后端把这张转成 dataURL 再上屏 */
                bindImg(it.cover, img);
                flushCovers();
              } else {
                img.loading = 'lazy';
                img.src = it.cover;
              }
              img.addEventListener('error', () => {
                img.remove();
                cv.append(el('span', 'npr-cvl', String((it.name || it.title || '?').trim().charAt(0))));
              });
              cv.append(img);
            } else {
              cv.append(el('span', 'npr-cvl', String((it.name || it.title || '?').trim().charAt(0))));
            }
            row.addEventListener('click', () => void play(it));
            listBox.append(row);
          });
        };

        /* ---------- 点一行：用这一家的 MPV 放 ---------- */
        /* 跨平台页一行可能是另一家的歌，所以按行自带 source 走，不写死当前音源 */
        const playFrom = async (it, s) => {
          const title = it.name || it.title || '';
          if (!title) return;
          const back = BACKEND[s] || BACKEND[src];
          try {
            const payload = playArgsOf({ ...it, title, ...idsForSource(it, s) }, {
              source: back,
              forceBackend: back,
              direct: true,
              origin: 'live',
              /* 4.0.27：榜单/跨平台点的是**这一版**，本地同名文件不许顶上来。 */
              localFile: false,
            });
            const r = await ctx.invoke('play', [payload]);
            showPlayResult(r, (m, args) => ctx.invoke(m, args), zh, r && r.ok ? `MPV · ${NAME[s] || NAME[src]}` : '', s || src);
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), 'bad');
          }
        };
        const play = async (it) => playFrom(it, src);

        /* ---------- 播放全部：整榜从第一首开始放，其余排队 ---------- */
        const playAllNow = async () => {
          if (!rows.length) return;
          if (playAllBtn.disabled) return;
          playAllBtn.disabled = true;
          const old = playAllBtn.textContent;
          playAllBtn.textContent = zh ? '排上了…' : 'queueing…';
          try {
            const items = rows.map((it) => ({
              name: it.name || it.title || '',
              artist: it.artist || '',
              id: it.id || '',
              rank: it.rank,
              source: it.source || src,
              /* 4.0.41（用户口径 2026-12-24）：整榜一次性灌队列，后端要靠各家自己的
                 取链键（酷狗 hash / QQ songmid / 汽水 id）在切歌时现取链，所以一起带上 */
              extra: (it.extra && typeof it.extra === 'object') ? it.extra : {},
            }));
            const r = await ctx.invoke('boardPlayAll', [{ source: src, items }]);
            if (r && r.ok !== false) toast(String((r && r.message) || (zh ? '都排上了' : 'Queued')), 'ok');
            else toast(String((r && (r.error || r.message)) || (zh ? '没放成' : 'Failed')), 'bad');
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), 'bad');
          } finally {
            playAllBtn.textContent = old;
            playAllBtn.disabled = !rows.length;
          }
        };
        playAllBtn.addEventListener('click', () => void playAllNow());

        /* ---------- 取一个榜 ---------- */
        const loadBoard = async (id, force = false) => {
          curId = String(id || '');
          const my = ++seq;
          vCnt.textContent = zh ? '取榜中…' : 'loading…';
          listBox.replaceChildren(el('div', 'npr-empty', zh ? '正在取榜…' : 'Loading…'));
          let r = null;
          try {
            r = await ctx.invoke('chartBoard', [{ source: src, id: curId, force }]);
          } catch (e) {
            r = { ok: false, error: String((e && e.message) || e) };
          }
          if (my !== seq) return;
          rows = (r && Array.isArray(r.songs)) ? r.songs : [];
          for (const it of rows) it.title = it.name;
          playAllBtn.disabled = !rows.length;
          const b0 = (r && r.boards && r.boards[0]) || null;
          curName = (b0 && b0.name) || curName;
          /* 照 go-music-dl 的「当前榜单」条：音源 · 榜名，下面跟更新周期 / 曲目数 */
          vTitle.textContent = curName ? `${NAME[src]} · ${curName}` : (zh ? '排行榜' : 'Charts');
          if (r && !r.ok) {
            vCnt.textContent = '';
            listBox.replaceChildren(el('div', 'npr-empty', r.error || (zh ? '这个榜没取到' : 'Failed')));
            return;
          }
          paintRows();
          const cntBits = [];
          if (b0 && b0.freq) cntBits.push(b0.freq);
          if (rows.length) cntBits.push(`${rows.length} ${zh ? '首' : 'songs'}`);
          /* 榜单刷新时间（用户口径 2026-12-09）：每小时取一次，取回来的时刻写在这里 */
          const atMs = Number(r && r.at) || 0;
          if (atMs) {
            const dd = new Date(atMs);
            const pz = (v) => String(v).padStart(2, '0');
            const hm = `${pz(dd.getHours())}:${pz(dd.getMinutes())}`;
            cntBits.push(zh ? `${hm} 刷新` : `refreshed ${hm}`);
          }
          vCnt.textContent = cntBits.join(' · ');
          foot.textContent = r && r.at ? `${zh ? '榜单取于' : 'Charts at'} ${new Date(r.at).toLocaleString()}` : '';
        };

        /* ---------- 画左栏目录（照 go-music-dl：封面 + 榜名 + 更新周期/曲目数） ---------- */
        const catData = new Map();        // `${源}|${榜id}` → dataURL（软件里用）
        const catNodes = new Map();       // `${源}|${榜id}` → 这一屏里的 <img>
        const fillCatCovers = async (s, ids) => {
          const ask = ids.filter((id) => !catData.has(`${s}|${id}`)).slice(0, 80);
          if (!ask.length) return;
          let left = ask;
          /* 2026-12-09：一次没取到（后端刚起来 / 那一刻在忙）就再补两次，别让整栏一直留首字 */
          for (let round = 0; round < 3 && left.length; round += 1) {
            if (round) await new Promise((r) => setTimeout(r, round === 1 ? 600 : 1800));
            try {
              const r = await ctx.invoke('catCoverData', [{ source: s, ids: left }]);
              const by = (r && r.byKey) || {};
              for (const [k, d] of Object.entries(by)) {
                catData.set(k, d);
                for (const img of (catNodes.get(k) || [])) img.src = d;
              }
              left = left.filter((id) => !catData.has(`${s}|${id}`));
            } catch { /* 下一轮再试 */ }
          }
        };
        const paintCatalog = () => {
          catBox.replaceChildren();
          catNodes.clear();
          const srcs = (cat && cat.sources) || [];
          const one = srcs.find((x) => x.key === src);
          const groups = (one && one.groups) || [];
          for (const g of groups) {
            catBox.append(el('div', 'npr-sect grp', g.label || g.key));
            for (const it of (g.items || [])) {
              const b = el('button', 'npr-nav npr-brow');
              b.type = 'button';
              const cv = el('span', 'npr-bcv');
              if (it.cover) {
                const img = el('img', 'npr-bcvi');
                const key = `${src}|${it.id}`;
                if (dataMode) {
                  const hit = catData.get(key);
                  if (hit) img.src = hit;
                  else {
                    const list = catNodes.get(key) || [];
                    list.push(img);
                    catNodes.set(key, list);
                  }
                } else {
                  img.loading = 'lazy';
                  /* 榜名基本不变 —— 封面后端早就存本地了，走 /catimg 读盘，不再现取 */
                  img.src = `${IMG_BASE}/catimg?s=${encodeURIComponent(src)}&id=${encodeURIComponent(String(it.id))}`;
                }
                img.addEventListener('error', () => { img.remove(); cv.append(el('span', 'npr-cvl', String(it.name || '?').trim().charAt(0))); });
                cv.append(img);
              } else {
                cv.append(el('span', 'npr-cvl', String(it.name || '?').trim().charAt(0)));
              }
              const txt = el('span', 'npr-btxt');
              txt.append(el('span', 'npr-navt', it.name || ''));
              const metaBits = [it.freq, it.count ? `${it.count} 首` : ''].filter(Boolean);
              txt.append(el('span', 'npr-bmeta', metaBits.join(' · ')));
              b.append(cv, txt);
              if (String(it.id) === curId) b.classList.add('on');
              b.addEventListener('click', () => { curName = it.name; curInfo = it; void loadBoard(it.id); });
              catBox.append(b);
            }
          }
          for (const k of ['netease', 'kugou', 'qq', 'qishui']) {
            const s = srcs.find((x) => x.key === k);
            const n = s ? (s.groups || []).reduce((a, g) => a + (g.items || []).length, 0) : 0;
            srcBtns[k].em.textContent = n ? String(n) : '';
            srcBtns[k].b.classList.toggle('on', k === src);
          }
          if (dataMode && one) {
            const ids = [];
            for (const g of groups) for (const it of (g.items || [])) ids.push(String(it.id));
            void fillCatCovers(src, ids);
          }
        };

        const firstOfSource = (k) => {
          const s = ((cat && cat.sources) || []).find((x) => x.key === k);
          const g = (s && s.groups && s.groups[0]) || null;
          const it = (g && g.items && g.items[0]) || null;
          return it ? { id: it.id, name: it.name, info: it } : null;
        };

        const pickSource = async (k) => {
          src = k;
          paintCatalog();
          const first = firstOfSource(k);
          if (first) { curName = first.name; curInfo = first.info; await loadBoard(first.id); }
        };

        /* ---------- 底部「音乐控件」：跟陪听记忆页那条播放条同一套 ---------- */
        const pb = createPlayerBar(ctx, {
          /* 2026-12-09（用户口径「播放列表封面又读不到」）：
             播放条 / 播放队列取图先查榜单那张缓存表（同一首歌 URL 完全一样，
             榜里已经取到的直接用，不再跑一趟后端），真没有再发请求，
             取到的顺手回填同一张表 —— 队列在榜里出现过的歌就不会再是首字色块。 */
          loadCovers: isWeb ? null : async (urls) => {
            const want = (urls || []).map(String).filter(Boolean);
            const out = {};
            let miss = want;
            const missList = [];
            for (const u of want) {
              const hit = coverData.get(u);
              if (hit) out[u] = hit;
              else if (!missList.includes(u)) missList.push(u);
            }
            miss = missList;
            if (miss.length) {
              try {
                const r = await ctx.invoke('coverData', [{ urls: miss, limit: 40 }]);
                const by = (r && r.byUrl) || {};
                for (const [u, d] of Object.entries(by)) {
                  coverData.set(u, d);
                  out[u] = d;
                }
              } catch { /* 失败交给上层重试 */ }
            }
            return out;
          },
        });
        mainEl.append(pb.player, pb.mask, pb.panel);

        /* ---------- 跨平台变化：三个时间窗 + 四类清单（点标签才拉） ---------- */
        let crossLoaded = '';           // 已经拉过哪个窗（'' = 还没拉过）
        let crossWin = 'day';
        const secTitle = {
          movers: zh ? '全榜变化（跟前一小时比，变化最大的排前面）' : 'All-board movers (vs last hour)',
          crossUp: zh ? '两个平台以上同时上升' : 'Rising on 2+ platforms',
          risers: zh ? '涨幅最大（按榜长归一）' : 'Biggest movers',
          newSongs: zh ? '这个窗里新进榜、进了前排' : 'New entries',
          steady: zh ? '还可以听（多榜稳定）' : 'Steady picks',
        };

        /* 元信息里的涨跌统一上红下绿（跟榜单行一个口径），全灰看着没信息 */
        const dlt = (d) => el('span', `npr-crmeta-d ${d > 0 ? 'up' : 'down'}`, (d > 0 ? '↑' : '↓') + Math.abs(d));

        /* 三个源做成小图标（不再写汉字全名）：网易云红 / 酷狗蓝 / QQ 绿 */
        const SRCMARK = { netease: '♪', kugou: 'K', qq: 'Q', qishui: 'S' };
        const srcChip = (song, s, p) => {
          const b = el('button', `npr-schip npr-schip-${s}`);
          b.type = 'button';
          b.title = NAME[s] || s;
          b.append(el('i', 'npr-sic', SRCMARK[s] || (NAME[s] || s).charAt(0)));
          if (p) {
            if (p.fresh) b.append(el('span', 'npr-crmeta-d up', 'NEW'));
            else if (Number.isFinite(Number(p.d))) b.append(dlt(Number(p.d)));
            b.append(el('span', 'npr-srank', p.of ? `第${p.rank}/${p.of}` : `第${p.rank}`));
          }
          b.addEventListener('click', (e) => {
            e.stopPropagation();
            void playFrom({
              name: song.name,
              artist: song.artist,
              id: (p && p.id) || song.id || '',
              carry: (p && p.carry) || song.carry || {},
            }, s);
          });
          return b;
        };

        /* 一行：点左边整块歌名 → 用当前选定的音源放；点右边小图标 → 用那一家放。
           4.0.27（用户报障 2026-12-12）：左边整块以前只传歌名+歌手，走「按名字再搜一次」，
           搜到的和那一家榜上那条**未必是同一版**（三家榜名一样、版本/录音不同）。
           这里按当前音源从行数据里取出它自己的 id（`plats[源].id`，没有就用行本身的 id），
           点左边和点右边那枚小图标落到同一条。 */
        const crossRow = (it, chips) => {
          const pickOfSource = (s) => {
            const p = it && it.plats && it.plats[s];
            if (p) return idsForSource({ ...it, ...p, carry: p.carry || it.carry }, s);
            return idsForSource(it, s);
          };
          const row = el('div', 'npr-crow');
          const left = el('button', 'npr-crmain');
          left.type = 'button';
          left.title = zh ? `用当前音源（${NAME[src] || src}）播放` : '';
          left.append(el('b', 'npr-crt', it.name || ''));
          left.append(el('span', 'npr-cra', it.artist || ''));
          left.addEventListener('click', () => void playFrom(
            { name: it.name, artist: it.artist, ...pickOfSource(src) }, src,
          ));
          const meta = el('span', 'npr-crmeta');
          chips.forEach((c, i) => {
            if (i) meta.append(el('span', 'npr-cmsep', ''));
            meta.append(c);
          });
          row.append(left, meta);
          return row;
        };

        /* 时间窗标签放到「统计于」上面，标题不在这里重复 */
        const winTabs = el('div', 'npr-wtabs');
        const winBtn = {};
        const paintWinTabs = () => {
          for (const k of Object.keys(winBtn)) winBtn[k].classList.toggle('on', k === crossWin);
        };
        for (const [k, t] of [['h', zh ? '小时' : '1h'], ['day', zh ? '日' : 'Day'], ['week', zh ? '周' : 'Week']]) {
          const b = el('button', 'npr-wtab', t);
          b.type = 'button';
          b.addEventListener('click', () => {
            if (crossWin === k) return;
            crossWin = k;
            paintWinTabs();
            void loadCross(true);
          });
          winBtn[k] = b;
          winTabs.append(b);
        }
        crossBox.append(winTabs);
        const crossSub = el('div', 'npr-crosssub', '');
        crossBox.append(crossSub);
        const crossList = el('div', 'npr-crosslist');
        crossBox.append(crossList);
        paintWinTabs();

        const paintCross = (d) => {
          crossList.replaceChildren();
          const atMs = Number(d && d.at) || 0;
          crossSub.textContent = atMs
            ? `${zh ? '统计于' : 'at'} ${new Date(atMs).toLocaleString()}${d.ms ? ` · ${zh ? '算一次' : 'took'} ${d.ms}ms` : ''}`
            : '';

          const sec = (key, list, chipsOf) => {
            if (!list || !list.length) return;
            crossList.append(el('div', 'npr-sect', secTitle[key]));
            for (const it of list) crossList.append(crossRow(it, chipsOf(it)));
          };

          /* 小时窗：只看全榜谁动得最猛（不分平台、升跌都算），排在前面的就是变化最大的 */
          if (crossWin === 'h') {
            sec('movers', (d && d.movers) || [], (it) => [
              el('span', 'npr-cmct npr-cmboard', it.board || ''),
              srcChip(it, it.source, { d: it.delta, rank: it.to, of: it.of, id: it.id }),
            ]);
            if (!d.movers || !d.movers.length) {
              crossList.append(el('div', 'npr-empty', zh ? '这一小时没有名次变动超过 10 位的歌' : 'No move bigger than 10 ranks this hour'));
            }
            return;
          }

          sec('crossUp', d.crossUp, (it) => [
            el('span', 'npr-cmct', `${it.up}台`),
            ...Object.entries(it.plats || {}).map(([s, p]) => srcChip(it, s, p)),
          ]);
          sec('risers', d.risers, (it) => [
            el('span', 'npr-cmct npr-cmboard', it.board),
            srcChip(it, it.source, { d: it.delta || (it.from - it.to), rank: it.to, of: it.of, id: it.id }),
          ]);
          sec('newSongs', d.newSongs, (it) => [
            el('span', 'npr-cmct npr-cmboard', it.board),
            srcChip(it, it.source, { fresh: true, rank: it.rank, of: it.of, id: it.id }),
          ]);
          sec('steady', d.steady, (it) => [
            el('span', 'npr-cmct npr-cmboard', `${it.boards}榜${it.bestBoard ? ` · ${it.bestBoard}` : ''}`),
            srcChip(it, it.source, { rank: it.best, of: it.of, id: it.id }),
          ]);
          if (!d.crossUp || !d.crossUp.length) {
            const emptyAll = !(d.counts && (d.counts.crossUp || d.counts.risers));
            crossList.append(el('div', 'npr-empty', emptyAll
              ? (crossWin === 'week'
                ? (zh ? '周窗还没有可比基线：快照要积累满 7 天才有上周同一天' : 'Week window needs 7 days of snapshots')
                : (zh ? '这个窗还没有可比基线（今天刚开始记录）' : 'No baseline yet for this window'))
              : (zh ? '这个时间窗里没有两平台以上同升的歌' : 'Nothing rising on 2+ platforms in this window')));
          }
        };

        const loadCross = async (force = false) => {
          if (crossLoaded === crossWin && !force) return;
          crossList.replaceChildren(el('div', 'npr-empty', zh ? '在算三家的变化…' : 'Computing…'));
          crossSub.textContent = '';
          try {
            const d = await ctx.invoke('crossUp', [{ kind: 'all', limit: 20, win: crossWin }]);
            if (d && d.ok !== false) {
              crossLoaded = crossWin;
              paintCross(d);
            } else {
              crossList.replaceChildren(el('div', 'npr-empty', (d && d.error) || (zh ? '没算出来' : 'Failed')));
            }
          } catch (e) {
            crossList.replaceChildren(el('div', 'npr-empty', String((e && e.message) || e)));
          }
        };

        const showTab = (m) => {
          if (tabMode === m) return;
          tabMode = m;
          const cross = m === 'cross';
          tabCharts.classList.toggle('on', !cross);
          tabCross.classList.toggle('on', cross);
          thead.style.display = cross ? 'none' : '';
          /* 顶栏那行（标题 + 播放全部）在跨平台页整条不占位，否则中间空一大段 */
          bar.style.display = cross ? 'none' : '';
          listBox.style.display = cross ? 'none' : '';
          crossBox.style.display = cross ? '' : 'none';
          playAllBtn.style.display = cross ? 'none' : '';
          if (cross) {
            /* 跨平台页不重复标题：顶部直接是时间窗标签 + 统计时间 */
            vTitle.textContent = '';
            vTitle.style.display = 'none';
            vCnt.textContent = '';
            void loadCross();
          } else {
            vTitle.style.display = '';
            vTitle.textContent = curName ? `${NAME[src]} · ${curName}` : (zh ? '排行榜' : 'Charts');
            vCnt.textContent = '';
          }
        };
        tabCharts.addEventListener('click', () => showTab('charts'));
        tabCross.addEventListener('click', () => showTab('cross'));
        /* 标签上的徽标：只拿计数，不拉清单 */
        const paintBadge = (n) => {
          tabCrossBadge.textContent = n ? String(n) : '';
          tabCrossBadge.style.display = n ? '' : 'none';
        };
        void (async () => {
          try {
            const r = await ctx.invoke('crossUpAt', [{}]);
            paintBadge((r && r.counts && r.counts.crossUp) || 0);
          } catch { /* 数字没有就算了 */ }
        })();

        const boot = async () => {
          try {
            cat = await ctx.invoke('chartCatalog', [{}]);
          } catch (e) {
            listBox.append(el('div', 'npr-empty', String((e && e.message) || e)));
            return;
          }
          const cur = String((cat && cat.current) || 'netease');
          src = ['netease', 'kugou', 'qq', 'qishui'].includes(cur) ? cur : 'netease';
          paintCatalog();
          const first = firstOfSource(src);
          if (first) { curName = first.name; await loadBoard(first.id); }
        };
        void boot();
      },
    },
    now: {
      mount(ctx) {
                // 这一页照抄「一起听歌」的「她此刻」：头部（在放什么 + 进度条）+ 三块卡。
        // 那边是手写 DOM 配自己的 CSS，宿主组件库的 statgrid 做不出这个版式，所以这里也手写。
        // 类名用 np- 前缀，不跟一起听歌的 mu- 撞。
        const doc = ctx.root.ownerDocument ?? document;
        const zh = String(ctx.language ?? 'zh').toLowerCase().startsWith('zh');
        /* 0.1.37：头部控制条要用 ui；顺手把一直没声明就被下面 9 处引用的 `ui` 补上。 */
        const ui = ctx.ui;

        const el = (tag, cls, text) => {
          const node = doc.createElement(tag);
          if (cls) node.className = cls;
          if (text !== undefined && text !== null) node.textContent = text;
          return node;
        };

        // 赞数、评论总数都格式化：572961 → 57.3万，113820 → 11.4万
        const fmtLikes = (n) => {
          const v = Number(n) || 0;
          if (v >= 100000000) return `${(v / 100000000).toFixed(1).replace(/\.0$/, '')}亿`;
          if (v >= 10000) return `${(v / 10000).toFixed(1).replace(/\.0$/, '')}万`;
          return String(v);
        };

        const t = zh
          ? {
            eyebrow: '此刻在陪听',
            notPlaying: '没在放',
            playerOff: '播放器没连上',
            previewSub: (name) => `先按《${name}》说她怎么听 —— 放起来就换成真在放的那首`,
            howSheHears: '她听这首歌时',
            cardOff: '打开单独开关就显示内容',
            bodyOff: '正文那句在设置里关掉了 —— 只显示顶上的人数',
            herTake: '她听完什么感觉',
            notSaid: '还没说过',
            notSaidWhy: '她听着的时候自己会说 —— 顺便标一句就有了，不用你替她判断。',
            likeYes: '喜欢',
            likeMeh: '一般',
            likeNo: '不喜欢',
            judging: '她在听那句…',
            othersSay: '别人怎么说',
            readingComments: '在翻评论…',
            noComment: '没找到这首歌的评论',
            commentFail: '评论暂时读不到',
            commentTotal: (n) => `一共 ${n} 条评论`,
            herReply: '她听完说',
            replyThinking: '她在想怎么回…',
            replyFail: '她没说出什么',
            recTitle: '今天听点什么',
            recHint: (n) => `按你听过的 ${n} 首算的，从今日推荐里挑`,
            recBasis: (title) => `像《${title}》`,
            recPending: '在算…',
            recNoDaily: '读不到今日推荐（客户端没开？）',
            recNoHistory: '还没听够，再听会儿就来',
            recNoEmbed: '向量模型没接上',
            recNoCandidate: '今日推荐里没有没听过的',
            recFail: '暂时算不出来',
            idleLabel: '她刚才开口：',
            idlePlay: (name) => `就放《${name}》`,
            idleHint: (sec) => {
              // 超过一分钟就按分钟说，别让它显示「已经安静 1874 秒」
              const s = Number(sec) || 0;
              return s >= 60 ? `没在放歌，已经安静 ${Math.round(s / 60)} 分钟` : `没在放歌，已经安静 ${s} 秒`;
            },
            chainLabel: '接力点歌',
            chainModeHistory: '接力点歌开启（听歌历史）',
            chainModeWeather: '天气点歌已开启',
            chainSay: (name) => `我挑中了《${name}》`,
            // 第 128 节：换了歌单之后先晾 10 秒，这段时间只显示这句
            chainPicking: '正在为你挑选歌曲中…',
            // 第 131 节：接力收场（你换歌了 / 放的已经不是那首了）
            chainStopped: '自动点歌已停止',
            // 0.17.39：来源开关选了另一张卡 → 这张卡停用
            inactive: '已停用（跟随设置里的「接力按哪张卡挑」）',
            chainWait: '报完歌名她自己就放，不用你点',
            // 0.16.58：不再有「最多 6 首」，所以只报接到第几首
            chainCount: (n) => `已经接下第 ${n} 首`,
            chainStarted: (name) => `接力从《${name}》开始，这首快放完时她接下一首`,
            chainPreview: '等你点了推荐里那首，就从那儿往下接',
            chainFailed: (name) => `《${name}》没放上`,
            chainNoChain: '这首是你自己让她放的 —— 不接力',
            clientOff: '网易云没开 —— 只有真要放歌的时候她才会去打开它',
            clientNoPort: '网易云开着，但没开调试端口（9229 连不上）—— 她这会儿放不了歌，重启一下客户端就恢复',
            quietOn: '她先安静着 —— 你下次操作、或者重启她，就恢复正常',
            quietOff: '让她现在就开口',
            askYes: '是，帮我放',
            askNo: '不用了',
            askWait: '不点就等着，你回来再定',
            recoAgain: '换一批',
            recoAgainBusy: '正在随机挑选歌曲中…',
            wantsTitle: '她想听什么',
            noWants: '暂时没有。她自己搜到喜欢的会记下来。',
            wantCount: (n) => `一共 ${n} 首`,
            clear: '清空',
            add: '记一首',
            addHint: '歌名',
            hearing: '她在听…',
            noModel: '设置页里没选生成模型',
            noLyric: '这首歌没歌词，或者拿不到',
            takeFail: '她没说得出话',
            refreshNote: '每 3 秒读一次',
          }
          : {
            eyebrow: 'Her now',
            notPlaying: 'Nothing playing',
            playerOff: "Player not connected",
            previewSub: (name) => `Hearing "${name}" ahead of time — switches to the real track once music starts`,
            howSheHears: '② When she hears it',
            cardOff: 'Turn on its switch in settings to show content',
            bodyOff: 'The body line is switched off — only the like count shows',
            herTake: 'What it felt like',
            notSaid: 'Not said yet',
            notSaidWhy: 'She says it herself while listening — she tags it, you do not decide for her.',
            wantsTitle: 'What she wants to hear',
            noWants: 'Nothing yet. She notes down what she finds and likes.',
            wantCount: (n) => `${n} songs`,
            clear: 'Clear',
            add: 'Add',
            addHint: 'Song name',
            hearing: 'She is listening…',
            likeYes: 'Likes it',
            likeMeh: 'Somewhere in between',
            likeNo: "Doesn't like it",
            judging: 'Hearing the line…',
            othersSay: 'What others say',
            readingComments: 'Reading the comments…',
            noComment: 'No comments found for this song',
            commentFail: 'Comments are not readable right now',
            commentTotal: (n) => `${n} comments in all`,
            herReply: 'She says',
            replyThinking: 'Thinking of something to say…',
            replyFail: 'She could not say anything',
            recTitle: 'What to play next',
            recHint: (n) => `From today's picks, ranked by the ${n} songs you have listened to`,
            recBasis: (title) => `Like “${title}”`,
            recPending: 'Working it out…',
            recNoDaily: 'Cannot read today’s picks (player closed?)',
            recNoHistory: 'Not enough listening history yet',
            recNoEmbed: 'No embedding model selected',
            recNoCandidate: 'Nothing new in today’s picks',
            recFail: 'Could not work it out right now',
            idleLabel: 'She just said:',
            idlePlay: (name) => `Play “${name}”`,
            idleHint: (sec) => {
              const s = Number(sec) || 0;
              return s >= 60 ? `Nothing playing, quiet for ${Math.round(s / 60)} min` : `Nothing playing, quiet for ${s}s`;
            },
            chainLabel: 'Next up',
            chainModeHistory: 'Chain on (listening history)',
            chainModeWeather: 'Weather picks on',
            chainSay: (name) => `I picked “${name}”`,
            chainPicking: 'Picking something for you…',
            chainStopped: 'Auto pick stopped',
            inactive: 'Off (follows the source switch in settings)',
            chainWait: 'She plays it herself after saying the name',
            chainCount: (n, max) => `${n}/${max}`,
            clientOff: 'NetEase is closed — she only opens it when she is actually about to play',
            clientNoPort: 'NetEase is running but the debug port (9229) is closed — she cannot play until the client is restarted',
            quietOn: 'She is staying quiet — she will speak up again after your next action or a restart',
            quietOff: 'Let her speak now',
            askYes: 'Yes, play it',
            askNo: 'Not now',
            askWait: 'Waiting — decide when you are back',
            recoAgain: 'Shuffle',
            recoAgainBusy: 'Picking random songs…',
            noModel: 'No chat model selected in settings',
            noLyric: 'No lyrics for this song',
            takeFail: 'She did not manage to say anything',
            refreshNote: 'Refreshed every 3s',
          };

        /* 左右结构：左栏一整条放播放控件（大封面 + 名字 + 按钮），右主区滚卡片。
           控件在左边竖着排，按钮与文字的位置专为窄栏调过。 */
        const app = el('div', 'npr np-now2');
        const side = el('aside', 'npr-side');
        const mainEl = el('div', 'npr-main');
        ctx.root.append(app);
        app.append(side, mainEl);
        const sideHead = el('div', 'npr-hd');
        const body = el('div', 'np-body');

        /* ---------------- 头部：在放什么 ---------------- */
        const head = el('header', 'np-head');
        // 抬头写谁在陪听 —— 名字来自宿主快照的 herName（s.herName），每 5 秒刷一次，
        // 在 Coopanion 里改了名字这里立刻跟上；取不到就退回「她」。
        const eyebrow = el('p', 'np-eyebrow', '');
        const title = el('h1', 'np-title', '—');
        // 歌手放同一行、跟在歌名后面 —— 一行读完，不占两行高度
        const sub = el('span', 'np-sub', '');
        const line = el('div', 'np-line');
        line.append(title, sub);
        /* 4.0.0（用户口径）：「此刻」页头部也要显示封面，样式跟陪听记忆那条播放条一样——
           左边一张封面、右边还是原来的「谁在陪听 + 《歌名》歌手」。 */
        const cov = el('span', 'np-cov', '');
        const covTxt = el('div', 'np-covtxt');
        covTxt.append(line);
        const hero = el('div', 'np-hero');
        hero.append(cov, covTxt);

        /* ---------------- 头部控制条（0.1.37，用户口径） ----------------
           位置：就贴在「此刻在陪听 / 没在放」这一块下面，不塞进任何卡片、不浮在底部。
           逻辑：按钮按**当前选的播放器**触发（网易云客户端 / 酷狗客户端 / MPV）；
                「哪个播放器在控这首」直接标在最左边的徽标上；
                能不能拖进度、画进度条，一律看后端给的能力位（caps.progress / caps.seek）。 */
        const ctl = el('div', 'np-ctl');
        /* 4.0.41（用户口径 2026-12-25）：样式分工固定 —— 第一枚「当前选择的源」白底白框，
           第二枚「实际播放的源」带底色。以前两枚款式反着来，本地一放两枚全灰。 */
        const ctlSrc = el('span', 'np-ctl-src2', '');
        /* 2026-12-05（用户口径）：跟陪听记忆播放条一样挂两条 ——
           前一条是播放器卡的档位，这一条是这首实际从哪家放的（ctlState.trackSource）。 */
        const ctlSrc2 = el('span', 'np-ctl-src', '');
        ctlSrc2.hidden = true;
        /* 用户口径：「这首歌是从哪个识别源识别出来的，要标识出来」——
           徽标只写播放器名，识别源单独一行小字跟在后面（MPV 管道 / SMTC / CDP 9229）。 */
        /* 用户口径：识别方式那行小字不要了（徽标只留播放器名）；按钮改成图标。 */
        const ctlVia = el('span', 'np-ctl-via', '');
        const SVGNS = 'http://www.w3.org/2000/svg';
        const ico = (paths, size = 16) => {
          const s = doc.createElementNS(SVGNS, 'svg');
          s.setAttribute('viewBox', '0 0 24 24');
          s.setAttribute('width', String(size));
          s.setAttribute('height', String(size));
          s.setAttribute('fill', 'none');
          s.setAttribute('stroke', 'currentColor');
          s.setAttribute('stroke-width', '1.9');
          s.setAttribute('stroke-linecap', 'round');
          s.setAttribute('stroke-linejoin', 'round');
          for (const d of paths) {
            const p = doc.createElementNS(SVGNS, 'path');
            p.setAttribute('d', d);
            s.append(p);
          }
          return s;
        };
        const ICO_PREV = ['M6.5 5.2v13.6', 'M19.2 5.2 L8.8 12 L19.2 18.8 Z'];
        const ICO_NEXT = ['M17.5 5.2v13.6', 'M4.8 5.2 L15.2 12 L4.8 18.8 Z'];
        const ICO_PLAY = ['M7.4 5 L18.6 12 L7.4 19 Z'];
        const ICO_PAUSE = ['M8.6 5.4v13.2', 'M15.4 5.4v13.2'];
        const ICO_LIST = ['M4 6.4h10.5', 'M4 12h10.5', 'M4 17.6h7', 'M17.6 8.4a2.6 2.6 0 100 5.2 2.6 2.6 0 100-5.2'];
        const ICO_DL = ['M12 4v10.4', 'M7.8 10.6 12 14.8 16.2 10.6', 'M5 19.4h14'];
        const btnPrev = el('button', 'np-ctl-btn np-ctl-ico');
        btnPrev.append(ico(ICO_PREV, 18));
        const btnToggle = el('button', 'np-ctl-btn np-ctl-main np-ctl-ico');
        const btnNext = el('button', 'np-ctl-btn np-ctl-ico');
        btnNext.append(ico(ICO_NEXT, 18));
        /* 0.2.19：播放列表 + 单枚播放模式按钮，放在「下一首」和「音量」中间。
           模式按钮只显示当前状态，点一下按 关闭→循环→随机→单曲→关闭 轮转。 */
        const btnList = el('button', 'np-ctl-btn np-ctl-ico np-ctl-list');
        btnList.append(ico(ICO_LIST, 18));
        /* 4.0.33（用户口径）：模式按钮也从文字改成图标，样式照「记忆/榜单」页播放条那一套；
状态用图标区分：关闭（斜杠圆）/ 循环 / 随机（交叉箭头）/ 单曲（循环里带 1）。
画不出来时（caps.mode 为假）退回随机图标 + 按钮禁用。 */
const ICO_MODE = {
  off: ['M12 3.8a8.2 8.2 0 1 1 0 16.4 8.2 8.2 0 0 1 0-16.4', 'M6.4 6.4 17.6 17.6'],
  loop: ['M4 8.2A4.2 4.2 0 0 1 8 4h10.4', 'M16 1.6 19 4.6 16 7.6', 'M20 15.8A4.2 4.2 0 0 1 16 19.4H5.6', 'M8 16.4 5 19.4 8 22.4'],
  shuffle: ['M16 4l3 3-3 3', 'M4 7h4c4 0 5 10 9 10h2', 'M16 20l3-3-3-3', 'M4 17h4'],
  single: ['M4 8.2A4.2 4.2 0 0 1 8 4h10.4', 'M16 1.6 19 4.6 16 7.6', 'M20 15.8A4.2 4.2 0 0 1 16 19.4H5.6', 'M8 16.4 5 19.4 8 22.4', 'M11.2 9.4 12.6 8.5V15.2', 'M10.5 15.2h4.2'],
};
const btnMode = el('button', 'np-ctl-btn np-ctl-ico np-ctl-mode');
btnMode.append(ico(ICO_MODE.shuffle, 18));
const paintModeIco = (mode) => {
  const md = ICO_MODE[mode] ? mode : 'shuffle';
  btnMode.textContent = '';
  btnMode.append(ico(ICO_MODE[md], 18));
  btnMode.classList.toggle('np-ctl-mode-off', md === 'off');
};
        const paintToggleIco = (playing, busy) => {
          btnToggle.textContent = '';
          btnToggle.append(ico(playing ? ICO_PAUSE : ICO_PLAY, 18));
          if (busy) btnToggle.classList.add('np-ctl-busy');
        };
        paintToggleIco(false, false);
        btnPrev.title = zh ? '上一首' : 'Prev';
        btnNext.title = zh ? '下一首' : 'Next';
        btnToggle.title = zh ? '播放 / 暂停' : 'Play / pause';
        btnList.title = zh ? '播放列表' : 'Queue';
        btnMode.type = 'button';
        btnMode.title = zh ? '点一下切换：关闭 → 循环 → 随机 → 单曲' : 'Click to cycle: Off → Loop → Shuffle → Single';
        /* 4.0.0（用户口径）：此刻页的播放列表**照「陪听记忆」那张队列抽屉**做
           （白卡 + 封面 + 歌名/音源小标 + 歌手 + 行尾移除），但位置改成浮在右下角的弹窗；
           点面板别处就自动收起来。 */
        const queueBox = el('div', 'np-qp');
        queueBox.hidden = true;
        const qpHeadEl = el('div', 'npr-qphd');
        const qpTitleEl = el('div', 'npr-qptitle', zh ? '播放队列' : 'Queue');
        const qpGrow = el('div', 'npr-qpgr');
        const qpCloseEl = el('button', 'npr-qdel');
        qpCloseEl.type = 'button';
        qpCloseEl.title = zh ? '收起播放列表' : 'Hide queue';
        qpCloseEl.textContent = '×';
        qpHeadEl.append(qpTitleEl, qpGrow, qpCloseEl);
        const qpSubEl = el('div', 'npr-qpsub', '');
        const qpListEl = el('div', 'npr-qplist');
        if (qpListEl.addEventListener) {
          /* 用户自己滚列表时记一笔（程序滚过的位置和 queueAutoTop 一致，不算用户操作） */
          qpListEl.addEventListener('scroll', () => {
            if (Math.abs(qpListEl.scrollTop - queueAutoTop) < 2) return;
            queueUserScrollAt = Date.now();
          }, { passive: true });
        }
        queueBox.append(qpHeadEl, qpSubEl, qpListEl);
        const volWrap = el('div', 'np-ctl-vol');
        const volLabel = el('span', 'np-ctl-k', zh ? '音量' : 'Vol');
        const vol = doc.createElement('input');
        vol.type = 'range'; vol.min = '0'; vol.max = '100'; vol.step = '1';
        vol.className = 'np-ctl-range np-ctl-volrange';
        const volVal = el('span', 'np-ctl-v', '—');
        volWrap.append(volLabel, vol, volVal);
        const progWrap = el('div', 'np-ctl-vol np-ctl-prog');
        const progLabel = el('span', 'np-ctl-k', zh ? '进度' : 'Pos');
        const prog = doc.createElement('input');
        prog.type = 'range'; prog.min = '0'; prog.max = '1000'; prog.step = '1';
        prog.className = 'np-ctl-range np-ctl-progrange';
        const progVal = el('span', 'np-ctl-v', '—');
        progWrap.append(progLabel, prog, progVal);
        /* 3.0.5（用户口径）：下载按钮就放在播放进度条**后面**。
           存本机下载目录（设置里的 dlDir，默认 D:\陪听mp3），MP3/FLAC 自动写标题/歌手/专辑/封面；
           走直链下载，不吃客户端下载次数。下载跑后台 job，按钮上直接显百分比。 */
        const btnDl = el('button', 'np-ctl-btn np-ctl-dl np-ctl-ico');
        btnDl.append(ico(ICO_DL, 18));
        btnDl.type = 'button';
        btnDl.title = zh
          ? '把这首存到本机（MP3 / FLAC，带标题歌手专辑与封面）'
          : 'Save this track to this PC (MP3 / FLAC with tags and cover)';
        /* 4.0.33（用户口径「位置不对」）：不能全丢一个 flex-wrap 里，否则徽标会把「上一首」挤到第一行。
现在分三行：徽标一行、按钮一行（上一首/暂停/下一首/列表/模式）、音量与进度各一整行、下载单独一行。 */
const srcRow = el('div', 'np-ctl-badges');
srcRow.append(ctlSrc, ctlSrc2);
const btnRow = el('div', 'np-ctl-btns');
btnRow.append(btnPrev, btnToggle, btnNext);
/* 4.0.33（用户口径）：上一首/播放/下一首 一行；随机（模式）、下载、播放列表 一行 */
const altRow = el('div', 'np-ctl-btns np-ctl-alt');
altRow.append(btnMode, btnDl, btnList);
ctl.append(srcRow, btnRow, altRow, volWrap, progWrap);

        head.append(hero, ctl, queueBox);

        /* ---------------- 三块卡 ---------------- */
        const hearCard = el('section', 'np-card');
        const takeCard = el('section', 'np-card');
        const commentCard = el('section', 'np-card');
        const cards = el('div', 'np-cols');
        cards.append(hearCard, takeCard, commentCard);

        /* 卡①「今天听点什么」——跨整行，放在最上面（用户要的顺序：先看推荐，再看这一首的解读） */
        const recCard = el('section', 'np-card np-card-wide');
        /* 0.17.30：卡片5「按天气听点什么」——版式照卡①，位置在卡①下面、下面三张卡上面。
           歌从哪来：实时天气压成一句话 → 向量比相似度 → 取第一名（用户口径：只选第一首）。 */
        const wxCard = el('section', 'np-card np-card-wide');

        // 卡④「别人怎么说」：一条热评 + 谁说的 + 多少赞。不需要输入行 ——
        // 3 秒重绘会整块重画，这里没有要保留输入状态的东西。

        const foot = el('footer', 'np-foot', '');
        /* 4.0.29（用户口径）：播放控件用一个「带框的窗口」框起来，边线取主题主色；
           左边封面是一张图放大 4 倍（52 → 208），右边上边是名字、下边是那排按钮。 */
        const dockBox = el('div', 'np-dock-box');
        const dockCv = el('div', 'np-dock-cv');
        const dockImgs = [];
        {
          const im = doc.createElement('img');
          im.className = 'np-dock-ci';
          im.alt = '';
          im.addEventListener('load', () => im.classList.add('on'), { once: true });
          dockCv.append(im);
          dockImgs.push(im);
        }
        const dockCol = el('div', 'np-dock-col');
        /* 左栏：带框窗口竖着排 —— 大封面在上，名字居中，按钮分两排、音量与进度各占一整行。
           大封面已经占了这个位置，hero 里那张 52 的小图就不再露脸，免得同一首摆两张。 */
        cov.remove();
        dockCol.append(hero, ctl);
        dockBox.append(dockCv, dockCol);
        body.append(recCard, wxCard, cards);
        sideHead.append(eyebrow);
        side.append(sideHead, dockBox, foot);
        mainEl.append(body, queueBox);

        /**
         * 推荐卡上的歌点一下就播 —— 走 now 面板的 play 方法（跟榜单同一套实现：
         * 歌在列表里就 0.4 秒双击起播，不在就走搜歌排单那条慢链路）。
         * 推荐项带着 songId，点的是哪一版就播哪一版；「像《X》」那首只有歌名+歌手。
         */
        let busyPlay = false;
        /** 0.16.63：起播途中被点掉的那一下，排队等这一趟结束再补。 */
        let pendingPlay = null;
        /**
         * 0.17.39：这一页一直没声明 `ui` —— 下面 9 处 `ui.toast` 全是 ReferenceError。
         * 0.1.37 起 `ui` 已经在页面顶部统一声明，这里不再重复。
         */

        let sentKey = '';
        const playOne = async (item, target, source) => {
          const key = `${item.title || item.name || ''}|${item.artist || ''}`.toLowerCase();
          /* 0.17.43（A2，用户口径）：命令已经发出去了，再点**同一个标签**只做动作、不再发命令。
             以前这里会 `pendingPlay` 排队，等到这一趟结束再补放一次 —— 点两下等于放两遍。
             不同标签仍然排队（那是"我改主意了"，该放新的）。 */
          if (busyPlay) {
            if (key === sentKey) {
              target.classList.add('np-busy');
              setTimeout(() => target.classList.remove('np-busy'), 400);
              return;
            }
            pendingPlay = { item, target, source };
            return;
          }
          busyPlay = true;
          sentKey = key;
          target.classList.add('np-busy');
          try {
            // args 必须是 JSON 数组（宿主协议），参数对象放第 0 项
            // songId 没有就退回 id（推荐项里存的是 `id`），否则每次点歌都白跑一次搜索
            // 0.2.73：键统一由 playArgsOf 给（后端快照里的 carry 原样铺开）——
            // 酷狗 hash+albumId、QQ songmid+mediaMid 都不用在这里再点名。
            const r = await ctx.invoke('play', [playArgsOf(item, {
              // 0.17.33：这次点的是哪张卡（'reco' 卡① / 'wx' 卡片5）—— 后端只拿它记这一轮
              // 的播报口径，自动接力挑哪一路仍按设置里的二选一开关。
              source: source || '',
              /* 4.0.0（用户口径 2026-12-05）：卡片里这一首来自榜单/歌单记录，自带 ID —— 只按 ID 放。 */
              direct: true,
              /* 2026-12-06（用户口径）：此刻页推荐卡/天气卡是抓回来的实时榜单 → live。 */
              origin: 'live',
            })]);
            // 0.2.62：统一出口 —— 这首放不了但另一源能放时，提示框上挂「换源放」按钮
            showPlayResult(r, (m, args) => ctx.invoke(m, args), zh);
            if (r.ok) {
              /* 0.17.39：点天气卡里的一首不再整批重算（模型写一句 + 100 条向量）。
                 服务端收到 source==='wx' 时只把这首从名单里划掉并补位，这一帧就能看到。 */
              void tick();
            }
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), 'bad');
          } finally {
            busyPlay = false;
            sentKey = '';
            target.classList.remove('np-busy');
            const p = pendingPlay;
            pendingPlay = null;
            if (p && p.item) void playOne(p.item, p.target, p.source);
          }
        };

        /**
         * 确认条：她问过「要我帮你放吗」之后的「是 / 否」。
         * 不超时、不替他默认否 —— 他没点就是人不在电脑前，等他回来再定。
         */
        const answerIdle = async (yes) => {
          try {
            const r = await ctx.invoke('answerIdle', [{ yes }]);
            if (yes && r && r.ok === false) {
              toast(r.error || r.reason || (zh ? '没放成' : 'Could not start'), 'bad');
            } else if (yes && r && r.played) {
              toast(zh ? '好，这首放上了，后面我接着挑' : 'Starting now', 'ok');
            }
            void tick(true);
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), 'bad');
          }
        };

        /* 「换一批」推荐：跑一次重算，回来再刷一遍面板 */
        let recoBusy = false;
        const recoAgain = async (btn) => {
          if (recoBusy) return;
          recoBusy = true;
          btn.disabled = true;
          btn.classList.add('np-rc-busy');
          btn.textContent = t.recoAgainBusy;
          try {
            /* 0.2.100（用户口径）：点一下之后**没算完之前一直是灰的、点不动**。
               后端只允许一轮在跑（再点只会回 busy），所以碰到 busy 就每隔 1.2 秒问一次，
               不解除按钮 —— 直到那轮真算完（最多等 45 秒，超时就按失败说明白）。 */
            let left = 38;
            for (;;) {
              const r = await ctx.invoke('recoRefresh', [{}]);
              if (r && r.ok === false && r.reason === 'busy' && left-- > 0) {
                await new Promise((res) => setTimeout(res, 1200));
                continue;
              }
              if (r && r.ok === false) {
                toast(r.reason === 'inactive' ? t.inactive
                  : (r.reason === 'busy' ? (zh ? '还在算上一批，等一下' : 'Still computing')
                    : (r.error || r.reason || (zh ? '没算出来' : 'Failed'))), 'bad');
              }
              break;
            }
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), 'bad');
          } finally {
            recoBusy = false;
            btn.disabled = false;
            btn.classList.remove('np-rc-busy');
            btn.textContent = t.recoAgain;
            void tick(true);
          }
        };

        /* 0.17.30：卡片5 的「换一批」——重查天气 + 重算向量，回来再刷面板 */
        let wxBusy = false;
        const wxAgain = async (btn) => {
          if (wxBusy) return;
          wxBusy = true;
          btn.disabled = true;
          btn.classList.add('np-rc-busy');
          btn.textContent = t.recoAgainBusy;
          try {
            /* 0.2.100（用户口径，和卡① 一致）：点一下之后**没算完之前一直是灰的、点不动**。
               后端只允许一轮在算，再点只会回 busy —— 那就隔 1.2 秒问一次，不放按钮（最多 45 秒）。 */
            let left = 38;
            for (;;) {
              const r = await ctx.invoke('wxRecoRefresh', [{}]);
              if (r && r.ok === false && r.reason === 'busy' && left-- > 0) {
                await new Promise((res) => setTimeout(res, 1200));
                continue;
              }
              if (r && r.ok === false) {
                toast(r.reason === 'inactive' ? t.inactive
                  : (r.reason === 'busy' ? (zh ? '还在算上一批，等一下' : 'Still computing')
                    : (r.error || r.reason || (zh ? '没算出来' : 'Failed'))), 'bad');
              }
              break;
            }
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), 'bad');
          } finally {
            wxBusy = false;
            btn.disabled = false;
            btn.classList.remove('np-rc-busy');
            btn.textContent = t.recoAgain;
            void tick(true);
          }
        };

        /* 0.1.19：点列表里那行「下一首」= 把它真投出去并放（后端 nextWxSong 消耗一句） */
        const wxTake = async (nm) => {
          if (wxBusy) return;
          wxBusy = true;
          nm.classList.add('np-busy');
          try {
            const r = await ctx.invoke('wxNextPlay', [{}]);
            if (r && r.ok === false) {
              toast(r.reason === 'inactive' ? t.inactive : (r.error || r.reason || (zh ? '没放成' : 'Failed')), 'bad');
            } else if (r && r.message) {
              toast(r.message, 'ok');
            }
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), 'bad');
          } finally {
            wxBusy = false;
            nm.classList.remove('np-busy');
            void tick(true);
          }
        };

        /* 0.1.19：点候选里的某一首 = 用当前这一句把它投出去并放（后端 takeWxCand） */
        const wxTakeCand = async (nm, cd) => {
          if (wxBusy) return;
          wxBusy = true;
          nm.classList.add('np-busy');
          try {
            const r = await ctx.invoke('wxTakeCand', [{ id: (cd && cd.id) || '', name: (cd && cd.name) || '' }]);
            if (r && r.ok === false) {
              toast(r.reason === 'inactive' ? t.inactive : (r.error || r.reason || (zh ? '没放成' : 'Failed')), 'bad');
            } else if (r && r.message) {
              toast(r.message, 'ok');
            }
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), 'bad');
          } finally {
            wxBusy = false;
            nm.classList.remove('np-busy');
            void tick(true);
          }
        };

        /* ---------------- 控制条的三个动作 + 两个滑杆 ----------------
           一律 ctx.invoke('ctl', [...]) —— 后端按当前播放器分发，前端不判断"该找谁"。 */
        let ctlBusy = false;
        let progHold = false;
        let lastDur = 0;
        /* 0.2.58：最近一次快照给的进度（pos/dur/时刻/是否在放），给下面的本地插值用。 */
        let lastPos = null;
        const paintProgress = (posIn, durIn) => {
          const d = Number(durIn) || 0;
          if (!d) return;
          const pos = Math.max(0, Math.min(d, Number(posIn) || 0));
          const ratio = pos / d;
          prog.value = String(Math.round(ratio * 1000));
          prog.style.setProperty('--np-pct', `${Math.round(ratio * 100)}%`);
          progVal.textContent = `${fmtClock(pos)} / ${fmtClock(d)}`;
        };
        /* 4.0.0：`lastActual`（「实际在出声」）已删 —— 后端 `playerActual` 恒为空数组，
           这条线从来没有数据，现在头部第二条 `ctlSrc2`（`trackSource`）才是真音源。
           留着 `lastCtl` 给控制条动作回包用（st 是 draw() 的局部变量）。 */
        let lastCtl = null;
        let queueOpen = false;
        let queueSig = '';
        /* 4.0.21：队列里缺封面的行，后台补过一次就不再重复要（按 sig 记账） */
        let queueFillSig = '';
        /* 2026-12-05：切歌时把列表跟到正在放的这首 —— 要分清「用户在滚」和「程序在滚」，
           否则程序自己滚动会把自己当成用户操作，之后再也不敢跟随。 */
        let lastQueueIdx = -2;
        let queueUserScrollAt = 0;
        let queueAutoTop = -1;
        let ctlMode = 'off';
        const MODE_TEXT = zh
          ? { off: '关闭', loop: '循环', shuffle: '随机', single: '单曲' }
          : { off: 'Off', loop: 'Loop', shuffle: 'Shuffle', single: 'Single' };
        const MODE_NEXT = { off: 'loop', loop: 'shuffle', shuffle: 'single', single: 'off' };
        const ctlPaint = (pcIn) => {
          const pc = pcIn || {};
          lastCtl = pc;
          const caps = pc.caps || {};
          const label = String(pc.label || '');
          /* 4.0.30（用户口径）：第一颗标签永远写「播放器卡里选的那一档」，
             第二颗写「这首实际在放的音源」。榜单/搜索点别的源时会被临时接管，
             接管只改第二颗，不改第一颗。 */
          const cfgLabel = String((zh ? (pc.cfgLabel || '') : (pc.cfgLabelEn || pc.cfgLabel || '')) || '');
          const forced = Boolean(cfgLabel) && String(pc.cfgBackend || '') !== String(pc.backend || '');
          /* #77（用户口径 2026-12-08）：本地文件放的时候，标签写「MPV · 本地」。 */
          const localNow = pc.localFile === true;
          const localLabel = zh ? 'MPV · 本地' : 'MPV · Local';
          const playing = pc.playing === true;
          const idle = !pc.ok || (!playing && !String(pc.title || '').trim());
          ctlSrc.textContent = cfgLabel || label || (zh ? '播放器' : 'Player');
          /* 4.0.41（用户口径）：第一枚是「当前选择的源」，也按这一档上色（本地播放时仍是网易云红）。 */
          ctlSrc.classList.remove('ne', 'kg', 'qq', 'qs');
          const pkAlias = ({ netease: 'ne', kugou: 'kg', qq: 'qq', qishui: 'qs' }[String(pc.cfgSource || pc.source || '')] || '');
          if (pkAlias) ctlSrc.classList.add(pkAlias);
          ctlSrc.title = forced
            ? (zh ? `播放器卡选的是「${cfgLabel}」，这首临时交给「${label}」放` : `Selected: ${cfgLabel}; this track is played by ${label}`)
            : (pc.detected ? `识别：${pc.detected}` : '');
          const viaText = String((zh ? pc.via : pc.viaEn) || pc.via || '');
          ctlVia.textContent = viaText ? `${zh ? '识别' : 'via'} · ${viaText}` : '';
          ctlVia.title = pc.detected ? `detected: ${pc.detected}` : '';
          /* 第二条：这首实际从哪家放的。取不到 trackSource 就藏起来，绝不用档位冒充。 */
          const trSrc = String(pc.trackSource || '');
          /* 本地 mp3 不挂任何一家的颜色，走默认灰底。 */
          const trAlias = localNow ? '' : ({ netease: 'ne', kugou: 'kg', qq: 'qq', qishui: 'qs' }[trSrc] || '');
          const trName = zh
            ? ({ netease: '网易云', kugou: '酷狗', qq: 'QQ音乐', qishui: '汽水' }[trSrc] || '')
            : ({ netease: 'NetEase', kugou: 'Kugou', qq: 'QQ', qishui: 'Qishui' }[trSrc] || '');
          const isMpvNow = String(pc.backend || '').startsWith('mpv');
          const trLabel = localNow ? localLabel : (trName ? `${isMpvNow ? 'MPV · ' : ''}${trName}` : '');
          ctlSrc2.textContent = trLabel;
          ctlSrc2.hidden = !trLabel;
          ctlSrc2.classList.remove('ne', 'kg', 'qq', 'qs');
          if (trAlias) ctlSrc2.classList.add(trAlias);
          ctlSrc2.title = trLabel ? (zh ? `这首实际在放的音源：${trLabel}` : `Actual source: ${trLabel}`) : '';
          // 没在放也留着位置，只压暗（用户待定项，按"灰"记的）
          ctl.classList.toggle('np-ctl-idle', idle);
          btnPrev.disabled = !caps.prev;
          btnNext.disabled = !caps.next;
          btnToggle.disabled = !caps.playpause;
          /* #77（用户口径 2026-12-08）：这首就是本机文件放的 → 下载没有必要，按钮直接不可用（变灰）。
             下载进行中（dlBusy / busy 标记）时也保持不可用，别被这一帧重新点亮。 */
          const dlLock = localNow || btnDl.classList.contains('np-ctl-busy');
          btnDl.disabled = dlLock;
          btnDl.title = localNow
            ? (zh ? '这首就是本机文件，不用再下载' : 'This track is already on this PC')
            : (zh ? '把这首存到本机（MP3 / FLAC，带标题歌手专辑与封面）' : 'Save this track to this PC (MP3 / FLAC with tags and cover)');
          paintToggleIco(!!playing, btnToggle.classList.contains('np-ctl-busy'));
          /* 4.0.33（用户口径「播放列表在 MPV 没起来的时候也要常亮」）：
             这颗按钮不再跟着后端能力置灰 —— 没开 MPV / 用客户端后端时照样能点开看队列（空就显示空态）。 */
          btnList.disabled = false;
          btnList.classList.toggle('np-ctl-on', !!queueOpen);
          btnList.title = '';
          btnMode.style.display = '';
          ctlMode = String(pc.mode || 'off');
          if (!MODE_TEXT[ctlMode]) ctlMode = 'off';
          btnMode.disabled = !caps.mode;
          paintModeIco(caps.mode ? ctlMode : 'shuffle');
          btnMode.classList.toggle('np-ctl-on', caps.mode && ctlMode !== 'off');
          btnMode.setAttribute('aria-pressed', caps.mode && ctlMode !== 'off' ? 'true' : 'false');
          btnMode.title = caps.mode
            ? (zh
              ? `当前：${MODE_TEXT[ctlMode]}，点一下切到${MODE_TEXT[MODE_NEXT[ctlMode]]}`
              : `Now: ${MODE_TEXT[ctlMode]}, click for ${MODE_TEXT[MODE_NEXT[ctlMode]]}`)
            : (zh ? '客户端播放不支持随机/循环，只在 MPV 后端可用' : 'Only available with the MPV backend');
          queueBox.hidden = !queueOpen;
          if (queueOpen) renderQueue(pc);
          else queueSig = '';
          volWrap.style.display = caps.volume ? '' : 'none';
          if (pc.volume != null) {
            vol.value = String(Math.round(Number(pc.volume) || 0));
            volVal.textContent = `${Math.round(Number(pc.volume) || 0)}%`;
            vol.style.setProperty('--np-pct', `${vol.value}%`);
          } else {
            volVal.textContent = '—';
          }
          vol.disabled = !caps.volume;
          // 进度条只有 MPV 能给（客户端两档拿不到）
          lastDur = Number(pc.durSec) || 0;
          progWrap.style.display = caps.progress && pc.durSec ? '' : 'none';
          if (caps.progress && pc.durSec) {
            /* 0.2.58：轮询 3 秒一次，进度条原来就是「每 3 秒跳一格」。这里把快照的时刻和进度记下来，
               交给下面 500ms 的 ticker 按本地时间往前补 —— 观感顺了，轮询间隔反而不必为它缩短。 */
            lastPos = {
              pos: Number(pc.posSec) || 0,
              dur: Number(pc.durSec) || 0,
              at: Date.now(),
              playing: pc.playing === true,
            };
            if (!progHold) paintProgress(lastPos.pos, lastPos.dur);
          } else {
            lastPos = null;
          }
        };
        const SRC_TEXT = {
          kugou: zh ? '酷狗' : 'Kugou',
          netease: zh ? '网易云' : 'NetEase',
          qq: zh ? 'QQ音乐' : 'QQ Music',
          qishui: zh ? '汽水' : 'Qishui',
          migu: zh ? '咪咕' : 'Migu',
          kuwo: zh ? '酷我' : 'Kuwo',
        };
        const srcOf = (v) => {
          const s = String(v || '').trim().toLowerCase();
          if (SRC_TEXT[s]) return { key: s, text: SRC_TEXT[s] };
          return { key: 'other', text: s ? (zh ? '其他' : s) : (zh ? '未知' : 'Unknown') };
        };
        /* ---- 队列封面的取图通道（一路 dataURL，一路回填） ----
           宿主 webview 直连外链图片不显示，必须由后端把图下载下来转成 dataURL 才画得出来；
           记忆页那张抽屉就是这么做的。这里同样后端批量转，转好按 url 回填到所有等它的 img。 */
        const covMem = new Map();      // url → dataURL
        const covWant = new Map();     // url → [img]
        let covTimer = 0;
        const covFill = (url, img) => {
          const hit = covMem.get(url);
          if (hit) { img.src = hit; return; }
          const arr = covWant.get(url) || [];
          arr.push(img);
          covWant.set(url, arr);
          if (covTimer) return;
          covTimer = setTimeout(() => { covTimer = 0; void covPump(); }, 40);
        };
        const covPump = async () => {
          /* 4.0.21（用户报障「播放队列读取非常缓慢」）：整条队列只走**本地**那一档 ——
             `coverLocal` 只读 `封面` 目录里已经在的文件，一次 48 张、10 路并发，不联网、
             不排限速队列。以前这里调 `cover`（coverBatch 默认一次只给 2 张、还按源 600ms
             限流），145 行就要跑几十批、好几秒，看着就是图一张张慢慢冒出来。
             磁盘里没有的那几张不再联网补，直接停在首字色块上（补图交给记忆页）。 */
          const urls = [...covWant.keys()].filter((u) => !covMem.has(u)).slice(0, 48);
          if (!urls.length) return;
          let map = {};
          try {
            const r = await ctx.invoke('coverLocal', [{ urls }]);
            map = (r && r.map) || {};
          } catch { /* 取不到就留首字色块 */ }
          for (const u of urls) {
            const d = typeof map[u] === 'string' ? map[u] : '';
            const imgs = covWant.get(u) || [];
            covWant.delete(u);
            if (!d) { for (const im of imgs) im.remove(); continue; }
            covMem.set(u, d);
            for (const im of imgs) im.src = d;
          }
          if (covMem.size > 400) covMem.clear();
          if ([...covWant.keys()].some((u) => !covMem.has(u))) {
            if (covTimer) clearTimeout(covTimer);
            covTimer = setTimeout(() => { covTimer = 0; void covPump(); }, 30);
          }
        };
        const renderQueue = (pc) => {
          const q = Array.isArray(pc && pc.queue) ? pc.queue : [];
          const idx = Number(pc && pc.queueIndex);
          /* sig 里带上「有没有图」：后端补封面是异步的，第一次渲染可能还没有，
             第二次有时得重画，否则行里永远停在首字色块。 */
          const sig = `${q.map((x) => `${x.title}|${x.artist || ''}|${x.source || ''}|${x.cover ? 1 : 0}`).join('§')}#${idx}`;
          qpSubEl.textContent = q.length && idx >= 0
            ? (zh ? `共 ${q.length} 首歌曲 · 正在放第 ${idx + 1} 首` : `${q.length} songs · playing #${idx + 1}`)
            : (zh ? `共 ${q.length} 首歌曲` : `${q.length} songs`);
          if (sig === queueSig) return;
          queueSig = sig;
          const keepTop = qpListEl.scrollTop || 0;
          qpListEl.replaceChildren();
          if (!q.length) {
            qpListEl.append(el('div', 'npr-qempty', zh ? '队列还是空的，点歌就会排进来' : 'Queue is empty'));
            return;
          }
          const tagOf = (v) => {
            const s = String(v || '').trim().toLowerCase();
            if (s.startsWith('netease') || s === 'ne') return ['ne', zh ? '网易云' : 'NE'];
            if (s.startsWith('kugou') || s === 'kg') return ['kg', zh ? '酷狗' : 'KG'];
            if (s.startsWith('qq')) return ['qq', 'QQ'];
            if (s.startsWith('qishui')) return ['qs', zh ? '汽水' : 'QS'];
            return null;
          };
          q.forEach((it, i) => {
            const ttl = String(it.title || '');
            const row = el('div', 'npr-qrow');
            if (i === idx) row.classList.add('on');
            /* 封面照记忆页那条：40px 圆角小图；后端没给地址就退回首字色块。
               **外链图片在宿主 webview 里加载不出来**（记忆页那套是后端转 dataURL 才显示），
               所以这里拿到 url 后统一走 `cover` 方法换一次 dataURL 再塞进 img。 */
            const cv = el('span', 'npr-qcv', ttl.slice(0, 1) || '?');
            const PAL = ['#e8f1fb', '#fdeeea', '#eaf6ef', '#f3eefb', '#fdf6e3', '#eef0f3'];
            cv.style.background = PAL[(ttl.charCodeAt(0) || 0) % PAL.length];
            cv.style.color = '#5b6470';
            /* 4.0.21：确实没图（没地址，或磁盘里确实没有）就明说是「无封面」，
               别让人以为是在加载 —— 悬停能看出是哪一种情况。 */
            if (!it.cover) {
              cv.style.borderStyle = 'dashed';
              cv.title = zh ? `当前音源无封面：${it.source || '未知音源'}` : `No cover for ${it.source || 'this source'}`;
            }
            if (it.cover) {
              const img = doc.createElement('img');
              img.alt = '';
              img.loading = 'lazy';
              img.addEventListener('error', () => {
                if (!covMem.has(String(it.cover))) img.remove();
              });
              cv.append(img);
              covFill(String(it.cover), img);
            }
            const box = el('span', 'npr-qt');
            const line1 = el('span', 'npr-qn');
            line1.append(el('span', 'npr-qnm', ttl));
            const tag = tagOf(it.source);
            if (tag) line1.append(el('span', `npr-qtag ${tag[0]}`, tag[1]));
            const del = el('button', 'npr-qdel', '×');
            del.type = 'button';
            del.title = zh ? `从队列移除第 ${i + 1} 首` : `Remove #${i + 1}`;
            del.addEventListener('click', (ev) => { ev.stopPropagation(); void ctlSend('remove', { index: i }); });
            box.append(line1, el('span', 'npr-qar', it.artist || ''));
            row.append(cv, box, del);
            row.title = zh ? `切到第 ${i + 1} 首` : `Play #${i + 1}`;
            row.addEventListener('click', () => {
              row.classList.add('tap');
              setTimeout(() => row.classList.remove('tap'), 320);
              void ctlSend('jump', { index: i });
            });
            qpListEl.append(row);
          });
          if (keepTop) qpListEl.scrollTop = Math.min(keepTop, Math.max(0, qpListEl.scrollHeight - qpListEl.clientHeight));
          /* 正放的那首要能一眼看到：只滚列表内部，不动整页。
             2026-12-05（用户报障「播放列表没有对齐到播放的歌」）：以前只在列表没滚过
             （keepTop 为 0）时才定位，手动滚过一次就再也不跟随，切歌后看着永远差几首。
             现在「当前第几首变了」也跟过去；用户刚手动滚过 2 秒内先让着他。 */
          const curRow = qpListEl.querySelector('.npr-qrow.on');
          const idxMoved = idx !== lastQueueIdx;
          lastQueueIdx = idx;
          if (curRow && (idxMoved || !keepTop) && Date.now() - queueUserScrollAt > 2000) {
            const rr = curRow.getBoundingClientRect();
            const br = qpListEl.getBoundingClientRect();
            if (br.height && (rr.top < br.top || rr.bottom > br.bottom)) {
              qpListEl.scrollTop += rr.top - br.top - (br.height - rr.height) / 2;
              queueAutoTop = qpListEl.scrollTop;
            }
          }
          /* 4.0.21（用户报障「播放那边有图、列表里没有」）：队列图只读本地，磁盘里没有的那几行
             不会自己长出来。这里按当前队列记一次账，缺图的交给后端后台慢慢按歌名搜（每源 600ms、
             一次 12 首），补到就写进 covers.json 并落到「封面」目录，下一次刷新就是本地命中。
             一次队列只请求一次，缺的太多也分前后两批，免得一开队列就刷一片网络。 */
          const fillNeed = q.filter((x) => !(x.cover && x.coverLocal === true) && x.title)
            .map((x) => ({ title: x.title, artist: x.artist || '', source: x.source || '' }));
          if (fillNeed.length && queueFillSig !== sig) {
            queueFillSig = sig;
            void ctx.invoke('coverFill', [{ items: fillNeed.slice(0, 12) }]).catch(() => {});
          }
        };

        const fmtClock = (sec) => {
          const s = Math.max(0, Math.round(Number(sec) || 0));
          return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
        };
        const ctlSend = async (action, extra) => {
          if (ctlBusy) return;
          ctlBusy = true;
          btnToggle.classList.add('np-ctl-busy');
          try {
            const r = await ctx.invoke('ctl', [{ action, ...(extra || {}) }]);
            if (r && r.ctl) ctlPaint(r.ctl);
            if (r && r.ok === false && r.error) toast(String(r.error), 'bad');
            // 动作成功后再拉一次整页快照，标题跟着换（不等 3 秒那一轮）
            if (r && r.ok) setTimeout(() => void tick(), 220);
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), 'bad');
          } finally {
            ctlBusy = false;
            btnToggle.classList.remove('np-ctl-busy');
          }
        };
        btnPrev.addEventListener('click', () => { if (!btnPrev.disabled) void ctlSend('prev'); });
        btnNext.addEventListener('click', () => { if (!btnNext.disabled) void ctlSend('next'); });
        /* 播放列表按钮：点一下开/关右下角那张队列弹窗 */
        const closeQueuePop = () => {
          if (!queueOpen) return;
          queueOpen = false;
          if (lastCtl) ctlPaint(lastCtl);
          else queueBox.hidden = true;
        };
        btnList.addEventListener('click', () => {
          if (btnList.disabled) return;
          queueOpen = !queueOpen;
          /* 每次打开都重新定位到正在放的那首（不沿用上次的滚动位置、也不要等切歌） */
          if (queueOpen) { lastQueueIdx = -2; queueUserScrollAt = 0; queueSig = ''; }
          if (lastCtl) ctlPaint(lastCtl);
          else queueBox.hidden = !queueOpen;
        });
        qpCloseEl.addEventListener('click', closeQueuePop);
        /* 4.0.0（用户口径）：鼠标不在列表上、点面板别处 → 自动收起（和记忆页那张抽屉一致）。
           用捕获阶段，免得先被行点击之类的 stopPropagation 吃掉。 */
        const onQueueOutside = (ev) => {
          if (!queueOpen) return;
          if (!app.isConnected) { doc.removeEventListener('pointerdown', onQueueOutside, true); return; }
          const tgt = ev.target;
          if (!tgt || typeof queueBox.contains !== 'function') return;
          if (queueBox.contains(tgt) || btnList.contains(tgt)) return;
          closeQueuePop();
        };
        doc.addEventListener('pointerdown', onQueueOutside, true);
        btnMode.addEventListener('click', () => {
          if (btnMode.disabled) return;
          void ctlSend('mode', { mode: MODE_NEXT[ctlMode] || 'loop' });
        });
        btnToggle.addEventListener('click', () => { if (!btnToggle.disabled) void ctlSend('toggle'); });
        /* 音量：松开才发（拖动过程发几十次会把 PowerShell 打满） */
        vol.addEventListener('input', () => {
          volVal.textContent = `${vol.value}%`;
          vol.style.setProperty('--np-pct', `${vol.value}%`);
        });
        vol.addEventListener('change', () => void ctlSend('volume', { volume: Number(vol.value) }));
        /* 进度：拖的时候先不回弹，松手才 seek */
        prog.addEventListener('pointerdown', () => { progHold = true; });
        prog.addEventListener('pointerup', () => { progHold = false; });
        prog.addEventListener('input', () => {
          const sec = (Number(prog.value) / 1000) * (Number(lastDur) || 0);
          progVal.textContent = `${fmtClock(sec)} / ${fmtClock(lastDur)}`;
          prog.style.setProperty('--np-pct', `${Math.round((Number(prog.value) / 1000) * 100)}%`);
        });
        prog.addEventListener('change', () => {
          progHold = false;
          const sec = (Number(prog.value) / 1000) * (Number(lastDur) || 0);
          void ctlSend('seek', { sec });
        });

        /* ---------- 3.0.5：下载当前这首 ----------
           后端 dlStart 立刻返回，真下载在 job 里跑；这里 0.9 秒问一次进度，
           和「酷狗卡下载 MPV」同一套做法（问的是纯内存状态，不打网络）。 */
        let dlBusy = false;
        const dlPaint = (j) => {
          const st = String((j && j.state) || '');
          if (st === 'downloading') {
            btnDl.disabled = true;
            btnDl.classList.add('np-ctl-busy');
            btnDl.textContent = `${Number(j && j.pct) || 0}%`;
            return;
          }
          btnDl.classList.remove('np-ctl-busy');
          btnDl.disabled = false;
          /* 下载跑完把图标挂回来（跑的过程中那格被百分比占着） */
          btnDl.textContent = '';
          btnDl.append(ico(ICO_DL, 18));
        };
        const dlWatch = async () => {
          let j = null;
          try { j = await ctx.invoke('dlStatus', [{}]); } catch { j = null; }
          if (!j) { dlBusy = false; dlPaint(null); return; }
          dlPaint(j);
          if (j.state === 'downloading') { setTimeout(() => { void dlWatch(); }, 900); return; }
          dlBusy = false;
          if (j.state === 'done') toast(zh ? `已存到 ${j.file}` : `Saved to ${j.file}`, 'good');
          else if (j.state === 'error') toast(String(j.error || (zh ? '下载失败' : 'Download failed')), 'bad');
        };
        btnDl.addEventListener('click', async () => {
          if (dlBusy) return;
          const pc = lastCtl || {};
          const nowTitle = String(pc.title || '').trim();
          if (!nowTitle) { toast(zh ? '这会儿没在放歌，不知道下哪一首' : 'Nothing is playing', 'bad'); return; }
          dlBusy = true;
          btnDl.disabled = true;

          try {
            const r = await ctx.invoke('dlStart', [{
              title: nowTitle,
              artist: String(pc.artist || ''),
              /* 2026-12-08（用户口径）：下载跟着当前音源走 —— 下的是正在听的这一版，不跨源搜。
                 三家的 key 各给各的：网易云 songId / 酷狗 32 位 hash / QQ songmid+mediaMid。 */
              id: String(pc.trackId || ''),
              hash: String(pc.trackHash || ''),
              songmid: String(pc.trackSongmid || ''),
              mediaMid: String(pc.trackMediaMid || ''),
              source: String(pc.trackSource || ''),
            }]);
            /* 3.0.14：同搜索页 —— 宿主回 { error } 也算没开始。 */
            if (!r || r.ok === false || (r.error && !r.state)) {
              dlBusy = false;
              dlPaint(null);
              toast(String((r && r.error) || (zh ? '没能开始下载' : 'Could not start')), 'bad');
              return;
            }
            dlPaint(r);
            setTimeout(() => { void dlWatch(); }, 600);
          } catch (e) {
            dlBusy = false;
            dlPaint(null);
            toast(e instanceof Error ? e.message : String(e), 'bad');
          }
        });

        /* ---------------- 头部封面（4.0.0，用户口径） ----------------
           跟「陪听记忆」播放条同一套：后端快照给 cover（covers.json 里的地址）和 coverLocal
           （这张图本地磁盘上有没有）。本地有就直接读盘，几十毫秒；没有才联网补一次。
           一首只取一次（npCovKey），同一首 3 秒一轮刷新不会重复请求。 */
        const npCovCache = new Map();   // '歌名|歌手' -> dataUrl
        let npCovKey = '';
        const npPaintCov = (dataUrl) => {
          if (!cov || !dataUrl) return;
          let img = cov.querySelector ? cov.querySelector('img.np-cvi') : null;
          if (!img) {
            img = doc.createElement('img');
            img.className = 'np-cvi';
            img.alt = '';
            img.addEventListener('load', () => img.classList.add('on'), { once: true });
            cov.append(img);
          }
          if (img.getAttribute('src') === dataUrl) { img.classList.add('on'); return; }
          img.src = dataUrl;
          /* 底部那条播放窗口的四格封面：同一张图切四个象限，一起换上 */
          for (const im of dockImgs) {
            if (im.getAttribute('src') !== dataUrl) im.src = dataUrl;
            else im.classList.add('on');
          }
        };
        const npCovClear = () => {
          npCovKey = '';
          if (!cov) return;
          const img = cov.querySelector ? cov.querySelector('img.np-cvi') : null;
          if (img) img.remove();
          cov.textContent = '';
          for (const im of dockImgs) {
            im.classList.remove('on');
            im.removeAttribute('src');
          }
        };
        const npCovOf = async (t0, a0, url, local, srcNow0) => {
          const key = `${t0}|${a0 || ''}`;
          if (npCovKey === key) return;
          npCovKey = key;
          cov.textContent = String(t0 || '?').slice(0, 1);
          if (npCovCache.has(key)) { npPaintCov(npCovCache.get(key)); return; }
          try {
            if (url) {
              /* priority：此刻页这一张插队，不排在陪听记忆那屏批量补图后面 */
              const r = await ctx.invoke(local ? 'coverLocal' : 'cover', [{ urls: [url], priority: true }]);
              const d = (r && r.map && r.map[url]) || '';
              if (d) { npCovCache.set(key, d); if (npCovKey === key) npPaintCov(d); }
              return;
            }
            /* 4.0.0：带上这首自己的音源 —— 后端只去那一家找图，不跨家兜底 */
            const srcNow1 = String(srcNow0 || '').toLowerCase();
            const it0 = { title: t0, artist: a0 || '' };
            if (srcNow1 === 'netease' || srcNow1 === 'kugou' || srcNow1 === 'qq') it0.source = srcNow1;
            const r = await ctx.invoke('cover', [{ urls: [], items: [it0], priority: true }]);
            const bk = (r && r.byKey) || {};
            const d = bk[key] || Object.values(bk)[0] || '';
            if (d) { npCovCache.set(key, d); if (npCovKey === key) npPaintCov(d); }
          } catch { /* 拿不到就留首字 */ }
        };

        const draw = (s) => {
          /* 头部 */
          const st = s || {};
          /* 0.17.39：来源开关选哪张卡，哪张卡才可点。另一张画成「已停用」并禁用按钮。 */
          const wxOn = (st.recoSource || 'history') === 'weather';
          const histOn = !wxOn;
          /* 0.17.43（D1，用户口径）：只显示一张卡，由设置里那个来源开关决定；
             另一张隐藏，后台计算也已经停了（src 侧门控）。 */
          recCard.style.display = histOn ? '' : 'none';
          wxCard.style.display = wxOn ? '' : 'none';
          /* 接力状态、客户端提示、安静提示不属于某一张卡 —— 先攒着，等最后挂到
             **当前这张**卡下面。以前固定挂在卡① 上，选天气时就会出现
             「这张已停用，下面却写着我挑中了《X》」。 */
          const tailNodes = [];
          const hn = String(st.herName || '').trim();
          /* 4.0.33（用户口径）：抬头第一个字是宿主的名字（她从快照 herName 来），
             这一个字要跟主题色走；后面「此刻在陪听」还是原来的正文色。 */
          eyebrow.textContent = '';
          const nameEl = el('span', 'np-eyebrow-name', zh ? (hn || '她') : (hn || 'She'));
          eyebrow.append(nameEl, zh ? '此刻在陪听' : ' is listening now');
          if (st.playing && st.title) {
            title.textContent = `《${st.title}》`;
            sub.textContent = st.artist || '';
          } else if (st.preview && st.preview.title) {
            /* 0.16.42：没在放歌，但下面三张卡说的是她挑的这首 —— 别写「播放器没连上」那种像报错的字 */
            title.textContent = t.notPlaying;
            sub.textContent = t.previewSub(st.preview.title);
          } else {
            /* 客户端进程在着（只是调试端口没开）就别喊「播放器没连上」——那读着像报错 */
            /* 0.2.51：选 MPV / 酷狗时网易云窗口开没开跟这页无关，别拿它判「没连上」 */
            const clientOk = st.clientGate === true ? (st.clientOpen || st.clientRunning) : true;
            title.textContent = clientOk ? t.notPlaying : t.playerOff;
            sub.textContent = '';
            npCovClear();
          }
          /* 封面（用户口径：此刻页优先级最高，歌一出现就取）——
             只要快照里有歌名就画，**不看 playing**：酷狗/MPV 有时歌名拿到了、
             在播状态还没跟上，按 playing 判会把图吞掉（本轮就是这个毛病）。 */
          if (String(st.title || '').trim()) {
            void npCovOf(st.title, st.artist || '', st.cover || '', st.coverLocal === true, st.trackSource || st.playerSource || '');
          } else {
            npCovClear();
          }
          // 网易云不给播放进度，条已经去掉（见 RUN-REQUIREMENTS 第九节）
          /* 0.1.37：头部控制条 —— 谁在控这首、能不能暂停/切歌/调音量/拖进度 */
          ctlPaint(st.playerCtl);

          /* 她听这首歌时 —— 生成要几秒，先是「她在听…」，下一轮刷新就有话说了 */
          hearCard.innerHTML = '';
          hearCard.append(el('h3', null, t.howSheHears));
          /* 0.16.53：谁唱的这首 + 多少人点赞（只对真在放的歌显示；读不到就整行不出现） */
          if (st.liked) hearCard.append(el('p', 'np-hear-meta', st.liked));
          const take = st.take;
          if (take && take.text) {
            hearCard.append(el('p', 'np-hear', take.text));
          } else {
            const state = st.takeState || '';
            let note = '—';
            if (state === 'off') note = t.cardOff;
            else if (state === 'body-off') note = t.bodyOff;
            else if (state === 'pending') note = t.hearing;
            else if (state === 'no-model') note = t.noModel;
            else if (state === 'no-lyric') note = t.noLyric;
            else if (state === 'model-error' || state === 'empty') note = t.takeFail;
            const p = el('p', 'np-muted', note);
            if (state === 'pending') p.className = 'np-muted np-hearing';
            hearCard.append(p);
            if (state === 'model-error' && st.takeError) {
              hearCard.append(el('p', 'np-err', st.takeError));
            }
          }

          /* 她听完什么感觉 —— 先引一句歌词，再从这一句说她自己 */
          takeCard.innerHTML = '';
          takeCard.append(el('h3', null, t.herTake));
          const lk = st.like;
          if (lk && lk.feel) {
            if (lk.line) {
              const q = el('p', 'np-like-line');
              q.append(el('span', 'np-like-quote', '「'));
              q.append(el('span', 'np-like-lyric', lk.line));
              q.append(el('span', 'np-like-quote', '」'));
              takeCard.append(q);
            }
            takeCard.append(el('p', 'np-like-why', lk.feel));
          } else {
            const state = st.likeState || '';
            let note = t.notSaid;
            if (state === 'off') note = t.cardOff;
            else if (state === 'pending') note = t.judging;
            else if (state === 'no-model') note = t.noModel;
            else if (state === 'no-lyric') note = t.noLyric;
            else if (state === 'model-error' || state === 'empty') note = t.takeFail;
            /* HIG 一轮（用户并排看出的问题）：这张卡的「空态/未说」原来用 np-verdict
               （17px/650，本来是给「喜欢 / 一般 / 不喜欢」三个字用的），所以跟卡②卡④的
               12px 灰字成了两套。空态一律走 np-muted，跟另外两张卡对齐。 */
            const v = el('p', 'np-muted', note);
            if (state === 'pending') v.className = 'np-muted np-hearing';
            takeCard.append(v);
            if (state === 'model-error' && st.likeError) {
              takeCard.append(el('p', 'np-err', st.likeError));
            }
            if (state === 'no-playing') takeCard.append(el('p', 'np-muted', t.notSaidWhy));
          }

          /* 别人怎么说 —— 评论区热评：一条最多赞、过 50 字的，带谁说的和多少赞 */
          commentCard.innerHTML = '';
          commentCard.append(el('h3', null, t.othersSay));
          const cm = st.comment;
          if (cm && cm.text) {
            const meta2 = el('div', 'np-cm-meta');
            meta2.append(el('span', 'np-cm-likes', `${fmtLikes(cm.likes)}人同意`));
            commentCard.append(meta2);
            /* 0.1.24（用户口径）：先说这句是谁说的，再贴正文 —— 「昵称说：」单独一行。 */
            if (cm.nick) commentCard.append(el('p', 'np-cm-nick np-cm-say-nick', zh ? `${cm.nick}说：` : `${cm.nick} says:`));
            commentCard.append(el('p', 'np-cm-text', cm.text));
            if (Number(cm.total) > 0) {
              commentCard.append(el('p', 'np-muted np-cm-total', t.commentTotal(fmtLikes(cm.total))));
            }
            /* 她看完这条评论，自己说几句 —— 原文整段在上面，这里直接接她的话。
               0.0.1.6.6 起不再挂「她听完说」这种标签：话本身就带「看到这段话 / 这些话」开头（4.0.38 起），
               再挂一个引子反而像转述。 */
            const rp = st.reply;
            if (rp && rp.text) {
              const say = el('div', 'np-cm-say');
              say.append(el('p', 'np-cm-say-text', rp.text));
              commentCard.append(say);
            } else if (st.replyState === 'pending') {
              commentCard.append(el('p', 'np-muted np-hearing', t.replyThinking));
            } else if (st.replyState === 'model-error' && st.replyError) {
              commentCard.append(el('p', 'np-err', st.replyError));
            } else if (st.replyState && st.replyState !== 'no-playing' && st.replyState !== 'no-model') {
              commentCard.append(el('p', 'np-muted', t.replyFail));
            }
          } else {
            const state = st.commentState || '';
            let note = t.noComment;
            if (state === 'off') note = t.cardOff;
            else if (state === 'pending') note = t.readingComments;
            else if (state === 'not-found' || state === 'no-comment') note = t.noComment;
            else if (state === 'unavailable') note = t.commentFail;
            const p = el('p', 'np-muted', note);
            if (state === 'pending') p.className = 'np-muted np-hearing';
            commentCard.append(p);
          }

          /* 今天听点什么 —— 历史听歌 + 点歌次数喂给向量，再跟每日推荐比相似度 */
          recCard.innerHTML = '';
          const recHead = el('div', 'np-rc-head');
          recHead.append(el('h3', null, t.recTitle));
          const again = el('button', 'np-rc-again', recoBusy ? t.recoAgainBusy : t.recoAgain);
          again.type = 'button';
          again.disabled = recoBusy || !histOn;
          again.title = zh ? '重新算一批，AI 也能自己换' : 'Recompute a new batch';
          again.addEventListener('click', () => void recoAgain(again));
          recHead.append(again);
          recCard.append(recHead);
          const rc = st.recommend;
          if (rc && rc.items && rc.items.length) {
            if (Number(rc.historyCount) > 0) {
              recCard.append(el('p', 'np-muted np-rc-hint', t.recHint(rc.historyCount)));
            }
            /* 0.17.16（用户口径）：这行要能同时看出「什么时候拉的」和「池子多大、这轮能挑多少」。
               · 时间取候选数据实际拉取的时刻（poolAt 榜单 / dailyAt 每日推荐，哪个新用哪个）；
               · 池子 = 去重、剔掉听过的之后的总数（rc.poolSize，约 233）；
               · 「本轮可挑」= 打乱抽样后再让开推过的，真正进打分的那批（rc.candidateCount）。 */
            const stampOf = (ms, pool, usable) => {
              const at2 = Number(ms) || 0;
              if (!at2) return '';
              const d = new Date(at2);
              const p2 = (v) => String(v).padStart(2, '0');
              const when = zh
                ? `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${p2(d.getHours())}:${p2(d.getMinutes())}`
                : `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
              const tot = Number(pool) || 0;
              const use = Number(usable) || 0;
              if (zh) {
                if (!tot) return `歌单已于 ${when} 刷新`;
                return use > 0 && use < tot
                  ? `歌单已于 ${when} 刷新 · 候选池 ${tot} 首，本轮可挑 ${use} 首`
                  : `歌单已于 ${when} 刷新 · 候选池 ${tot} 首`;
              }
              if (!tot) return `Playlist refreshed ${when}`;
              return use > 0 && use < tot
                ? `Playlist refreshed ${when} · ${tot} in pool, ${use} usable`
                : `Playlist refreshed ${when} · ${tot} songs`;
            };
            /* 2026-12-09（用户口径）：时间就用「最新榜单获取时间」（池子那一次快照），
               有每日推荐也不抢；都没有才退到整轮推荐时刻 */
            const latest = Number(rc.poolAt) || Number(rc.dailyAt) || Number(rc.at) || 0;
            const stamp = stampOf(latest, rc.poolSize || rc.candidateCount, rc.candidateCount);
            if (stamp) recCard.append(el('p', 'np-muted np-rc-stamp', stamp));
            const list = el('ul', 'np-rc-list');
            // 第 111 节：毫秒 → m:ss；拿不到就返回空串，宁可不显示也别显示 0:00
            const fmtDur = (ms) => {
              const s = Math.round((Number(ms) || 0) / 1000);
              if (s < 30) return '';
              return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
            };
            for (const it of rc.items) {
              const row = el('li', 'np-rc-item');
              // 歌名可点：点一下播这首
              const nm = el('span', 'np-rc-name np-playable', `《${it.name}》`);
              nm.title = zh
                ? `点一下播这首《${it.name}》${it.artist ? ` — ${it.artist}` : ''}（会记一次点歌）`
                : `Play ${it.name}`;
              /* 0.2.75：卡① 以前在这里手抄 6 个字段（title/artist/songId/hash/albumId/mixSongId），
                 QQ 的 songmid/mediaMid 就这么被丢掉 —— 每次点歌白跑一次搜索（实测 0.6~2.6 秒）。
                 现在整项交给 playOne，键由 playArgsOf 统一给。 */
              nm.addEventListener('click', () => void playOne(it, nm, 'reco'));
              row.append(nm);
              if (it.artist) row.append(el('span', 'np-rc-artist', it.artist));
              // 0.16.86：专辑名。快照里一直带着 album，只是前端一直没画出来。
              if (it.album) row.append(el('span', 'np-rc-album', it.album));
              // 这首歌多长 + 网易云那边是哪张歌单推过来的（榜单本身就是官方歌单）
              const dur = fmtDur(it.durMs);
              if (dur) row.append(el('span', 'np-rc-dur', dur));
              const srcName = it.from === 'daily' ? (zh ? '每日推荐' : 'Daily') : String(it.from || '');
              if (srcName) {
                /* 4.0.33（用户口径）：这一小格是「这首从哪个榜来」，按源上色 ——
                   网易云红 / 酷狗蓝 / QQ 绿，跟记忆页那组小标签同一套颜色。
                   先看快照给的 source；老版本快照没这个字段时按 id 形状反推。 */
                const srcKey = String(it.source || (rc.source || '')).toLowerCase()
                  || (it.songmid || it.mediaMid ? 'qq' : (it.hash || it.mixSongId ? 'kugou' : 'netease'));
                const cls = srcKey === 'kugou' ? ' np-rc-from-kg' : srcKey === 'qq' ? ' np-rc-from-qq' : srcKey === 'netease' ? ' np-rc-from-ne' : '';
                row.append(el('span', `np-rc-from${cls}`, srcName));
              }
              // 「像《X》」那首也能点 —— 顺着这条线直接听过去
              if (it.basis && it.basis.title) {
                const b = el('span', 'np-rc-basis np-playable', t.recBasis(it.basis.title));
                b.title = zh
                  ? `点一下播《${it.basis.title}》${it.basis.artist ? ` — ${it.basis.artist}` : ''}（会记一次点歌）`
                  : `Play ${it.basis.title}`;
                b.addEventListener('click', (e) => {
                  e.stopPropagation();
                  void playOne({ title: it.basis.title, artist: it.basis.artist }, b, 'reco');
                });
                row.append(b);
              }
              list.append(row);
            }
            recCard.append(list);
          } else {
            const state = st.recommendState || '';
            let note = t.recPending;
            if (state === 'inactive') note = t.inactive;
            else if (state === 'no-daily') note = t.recNoDaily;
            else if (state === 'no-history') note = t.recNoHistory;
            else if (state === 'no-embed' || state === 'no-model') note = t.recNoEmbed;
            else if (state === 'no-candidate') note = t.recNoCandidate;
            else if (state && state !== 'pending' && state !== 'ready') note = t.recFail;
            const p = el('p', 'np-muted', note);
            if (state === 'pending' || !state) p.className = 'np-muted np-hearing';
            recCard.append(p);
            if (st.recommendError) recCard.append(el('p', 'np-err', st.recommendError));
          }

          /* 安静时她主动开的口：0.0.1.6.19 起不在面板上重复了 ——
             那句话和「要放歌吗」的三选项都由桌宠气泡（pet_say + pet_ask）负责，
             面板只留「已经安静 N 分钟」这行小字，说明她还没到点开口。
             旧逻辑（橙线卡片 + 就放《X》+ 是/不用了）整块撤掉，见 RUN-REQUIREMENTS 第四十一节。 */
          /* 0.2.51（用户口径）：这行「网易云没开」直接去掉 —— 客户端开没开是她的内务，
             选 MPV 时更是完全无关，挂在面板上只会像报错。 */
          if (!st.playing && Number(st.idleSec) > 0) {
            tailNodes.push(el('p', 'np-muted np-idle-quiet', t.idleHint(Math.round(st.idleSec))));
          }
          /* 「一直保持安静」（0.0.1.6.36）：她在气泡里选了第二条、或者点了叉，
             她就不再主动开口了。这件事得让用户看得见，并且给一个放开的按钮。 */
          if (st.quiet && st.quiet.on) {
            const wrap = el('div', 'np-quiet-now');
            wrap.append(el('span', 'np-quiet-text', t.quietOn));
            const off = el('button', 'np-quiet-off', t.quietOff);
            off.type = 'button';
            const off2 = async (btn) => {
              btn.disabled = true;
              try { await ctx.invoke('quietSet', [{ on: false }]); } catch { /* 放不开就下次再说 */ }
              btn.disabled = false;
              void tick(true);
            };
            off.addEventListener('click', () => void off2(off));
            wrap.append(off);
            tailNodes.push(wrap);
          }


          /* 接力点歌：她趁这首快放完时自己接了下一首。
             这一块**播放中**也要显示 —— 它的主场景就是「正在放、快完了」。
             面板这里**没有按钮**（0.0.1.6.21 撤掉了）：她报完歌名就自己放，面板只做状态显示。 */
          /* 0.17.43（C3，用户口径）：标签先写清"现在开的是哪一种"——
               接力点歌开启（听歌历史） / 天气点歌开启 / 自动点歌已停止
             然后才是具体状态。以前固定写「接力点歌」，加了天气之后分不清谁在接管。 */
          const cs = st.chainState || {};
          const chainMode = histOn ? t.chainModeHistory : t.chainModeWeather;
          if (cs.kind === 'picking') {
            const wrap = el('div', 'np-chain');
            wrap.append(el('span', 'np-chain-label', chainMode));
            wrap.append(el('span', 'np-chain-say', `「${t.chainPicking}」`));
            tailNodes.push(wrap);
          } else if (cs.kind === 'picked') {
            /* 0.17.48（用户口径）：天气模式这一条合成一句 ——
                 天气点歌已开启｜「天气话」→《挑到的歌》
               历史模式仍是「我挑中了《X》」。
               只显示**确定要播的下一首**（`cs.idle` 的候选预告不显示）。
               0.17.49：天气模式这一行已经挪到天气卡里（常驻天气话），这里不再重复。 */
            if (!wxOn) {
              if (cs.idle) {
                /* 0.17.57（用户口径）：候选预告不显示，但「他已经接下某一首」这行状态要保留，
                   否则卡①下面会空着。其余情况继续不显示。 */
                if (cs.origin === 'her-offer' && cs.baseName) {
                  const wrap = el('div', 'np-chain np-chain-round');
                  wrap.append(el('span', 'np-chain-label', chainMode));
                  wrap.append(el('span', 'np-chain-wait', t.chainStarted(cs.baseName)));
                  tailNodes.push(wrap);
                }
              } else {
                const wrap = el('div', 'np-chain');
                wrap.append(el('span', 'np-chain-label', chainMode));
                const wxLine = String(((st.wxReco && st.wxReco.line) || '')).trim();
                const say = (wxOn && wxLine)
                  ? `「${wxLine}」→《${cs.name}》`
                  : `「${t.chainSay(cs.name)}」`;
                wrap.append(el('span', 'np-chain-say', say));
                // 0.16.58：不再有「最多 6 首」，只报已经接到第几首
                if (Number(cs.count) > 0) {
                  wrap.append(el('span', 'np-chain-count', t.chainCount(Number(cs.count))));
                }
                if (cs.origin === 'her-offer' && cs.baseName) {
                  // 他已经接受了她推的那首 → 这是「面板提示」，不出声（用户口径）
                  wrap.append(el('span', 'np-chain-wait', t.chainStarted(cs.baseName)));
                } else {
                  wrap.append(el('span', 'np-chain-wait', t.chainWait));
                }
                tailNodes.push(wrap);
              }
            }
          } else if (cs.kind === 'stopped') {
            // 关掉接力、或这轮收场 —— 只写结论，不再重复「我挑中了」
            const wrap = el('div', 'np-chain');
            wrap.append(el('span', 'np-chain-label', t.chainStopped));
            tailNodes.push(wrap);
          } else if (st.chainRound && st.chainRound.baseName) {
            // 点了推荐那首（或者答应了她）→ 面板立刻出一句提示，等这首快放完她才接
            // 用户口径：这个提示**不要语音**，面板上有就够。
            const wrap = el('div', 'np-chain np-chain-round');
            wrap.append(el('span', 'np-chain-label', chainMode));
            wrap.append(el('span', 'np-chain-wait', t.chainStarted(st.chainRound.baseName)));
            tailNodes.push(wrap);
          } else if (st.chainFail) {
            // 播报了却没放成 —— 必须让用户看见，不能只挂在语音上
            const wrap = el('div', 'np-chain np-chain-fail');
            wrap.append(el('span', 'np-chain-label', chainMode));
            wrap.append(el('span', 'np-chain-wait', t.chainFailed(st.chainFail)));
            tailNodes.push(wrap);
          }

          /* 0.17.30：卡片5「按天气听点什么」——版式照卡①，数据源换成天气 */
          wxCard.innerHTML = '';
          const wr = st.wxReco || {};
          const wxHead = el('div', 'np-rc-head');
          wxHead.append(el('h3', null, zh ? '按天气听点什么' : 'Pick for this weather'));
          const wxBtn = el('button', 'np-rc-again', wxBusy ? t.recoAgainBusy : t.recoAgain);
          wxBtn.type = 'button';
          wxBtn.disabled = wxBusy || !wxOn;
          wxBtn.title = zh
            ? '换掉这一句和它配的那一首（本轮剩的少一首，不整批重开）'
            : 'Drop this line and its song (one less left this round, no full rebuild)';
          wxBtn.addEventListener('click', () => void wxAgain(wxBtn));
          wxHead.append(wxBtn);
          wxCard.append(wxHead);
          const wplace = wr.place ? [wr.place.country, wr.place.adm1, wr.place.adm2, wr.place.name].filter(Boolean).join(' / ') : '';
          if (wr.weather) {
            /* 0.17.43（A5/C1）：缓存里的天气如果太久没更新，要写出来 —— 别让旧数据看着像此刻；
               同时把"上次抓取时间"放在旁边，一眼能判断新旧。 */
            const staleNote = Number(wr.staleMin) >= 20
              ? (zh ? `　·　天气数据 ${wr.staleMin} 分钟前` : ` · weather ${wr.staleMin} min old`)
              : '';
            const wxAt = Number(wr.weatherAt) || 0;
            const atNote = wxAt
              ? (zh ? `　·　更新于 ${new Date(wxAt).toLocaleTimeString()}` : ` · updated ${new Date(wxAt).toLocaleTimeString()}`)
              : '';
            // 0.1.19（007）：这一轮还剩几首没投
            const wleftN = Math.max(0, Number(wr.left) || 0);
            const wleft = wleftN
              ? (zh ? `　·　本轮还剩 ${wleftN} 首` : ` · ${wleftN} left this round`)
              : '';
            /* 0.17.48：天气那句话挪到「天气点歌已开启」那一行（和挑到的歌名一起），这里不再重复 */
            wxCard.append(el('p', 'np-muted np-rc-hint', zh
              ? `按天气挑的${wplace ? `　·　${wplace}` : ''}${wleft}${atNote}${staleNote}`
              : `Picked by weather${wplace ? ` · ${wplace}` : ''}${wleft}${atNote}${staleNote}`));
          }
          /* 0.1.19（007）：这一行**始终显示**（哪怕本轮一首还没投）——
             `wr.line` 是刚投那首的句子，`wr.next` 是下一句算出来的那首；
             换轮后 wr.line 变成新一轮第 1 句，这里跟着刷新。 */
          const wxLine = String(wr.line || '').trim();
          const csWx = st.chainState || {};
          const wxPicked = !!(csWx.kind === 'picked' && !csWx.idle);
          const wxFirst = (wr.next && wr.next.name) ? String(wr.next.name) : '';
          const wxSong = wxPicked ? String(csWx.name || '') : wxFirst;
          /* 列表里已经有这首了就不再在上面重复写一遍歌名（只有「下一首」那行时，歌名放在列表里） */
          const wxBarSong = (wxPicked || (wr.items && wr.items.length)) ? wxSong : '';
          if (wxLine) {
            const wbar = el('div', 'np-chain');
            wbar.append(el('span', 'np-chain-label', wxPicked ? t.chainModeWeather : (zh ? '天气推荐' : 'Weather pick')));
            wbar.append(el('span', 'np-chain-say', wxBarSong ? `「${wxLine}」→《${wxBarSong}》` : `「${wxLine}」`));
            wxCard.append(wbar);
          }
          /* 0.1.19（用户口径 11-27「以前不是还有五首候选吗」）：把这一句算出来的 5 首摆回来，
             点哪首就用这一句放哪首（等于投出这一首）；不点就等自动接力按随机那首投。 */
          const wcands = (wr.next && Array.isArray(wr.next.cands)) ? wr.next.cands : [];
          if (wcands.length) {
            const clist = el('ul', 'np-rc-list np-rc-cands');
            for (const cd of wcands) {
              const row = el('li', 'np-rc-item');
              const cn = el('span', 'np-rc-name np-playable', `《${cd.name}》`);
              cn.title = zh
                ? `点一下就用这一句放《${cd.name}》（等于投出这一首）`
                : `Play ${cd.name} with this line`;
              cn.addEventListener('click', () => void wxTakeCand(cn, cd));
              row.append(cn);
              if (cd.artist) row.append(el('span', 'np-rc-artist', cd.artist));
              // 0.2.2（用户口径）：先标来源榜，再给榜内排名，避免只剩一个看不懂的 #16
              /* 4.0.33：这张卡里挑中那一首的榜名同样按源上色 */
              const cKey = String(cd.source || '').toLowerCase();
              const cCls = cKey === 'kugou' ? ' np-rc-from-kg' : cKey === 'qq' ? ' np-rc-from-qq' : cKey === 'netease' ? ' np-rc-from-ne' : '';
              if (cd.from) row.append(el('span', `np-rc-from${cCls}`, cd.from));
              if (cd.rank) row.append(el('span', 'np-rc-from', `#${cd.rank}`));
              if (cd.sim) row.append(el('span', 'np-rc-sim', `${Math.round(cd.sim * 100)}%`));
              clist.append(row);
            }
            wxCard.append(clist);
          }
          /* 0.1.19（用户口径「句子出来了、歌没出来」）：列表装的是「本轮已投出去的」，
             空的时候上面那排候选就是可以点的歌，不再另塞一行「下一首」。 */
          const wrows = (wr.items && wr.items.length) ? wr.items.slice() : [];
          if (wrows.length) {
            const wlist = el('ul', 'np-rc-list');
            const wfmtDur = (ms) => {
              const sec = Math.round((Number(ms) || 0) / 1000);
              if (sec < 30) return '';
              return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
            };
            for (const it of wrows) {
              const row = el('li', 'np-rc-item');
              const nm = el('span', 'np-rc-name np-playable', `《${it.name}》`);
              nm.title = it.__next
                ? (zh ? `点一下就把这一句配《${it.name}》放出来（等于投出这一首）` : `Play ${it.name} now`)
                : (zh
                  ? `点一下播这首《${it.name}》${it.artist ? ` — ${it.artist}` : ''}（会记一次点歌）`
                  : `Play ${it.name}`);
              nm.addEventListener('click', () => void (it.__next
                ? wxTake(nm)
                /* 0.2.75：卡⑤ 也只传了 title/artist/songId —— 同样整项交给 playOne，
                   QQ 的 songmid/mediaMid 才带得回去（否则点一次搜一次）。 */
                : playOne(it, nm, 'wx')));
              row.append(nm);
              if (it.artist) row.append(el('span', 'np-rc-artist', it.artist));
              if (it.album) row.append(el('span', 'np-rc-album', it.album));
              const wdur = wfmtDur(it.durMs);
              if (wdur) row.append(el('span', 'np-rc-dur', wdur));
              if (it.__next) row.append(el('span', 'np-rc-from', zh ? '下一首' : 'next'));
              const wsrc = it.from || '';
              /* 4.0.33（用户口径）：卡⑤ 的榜名小格也要按源上色，跟卡① 一套 */
              const wKey = String(it.source || '').toLowerCase()
                || (it.songmid || it.mediaMid ? 'qq' : (it.hash || it.mixSongId ? 'kugou' : 'netease'));
              const wCls = wKey === 'kugou' ? ' np-rc-from-kg' : wKey === 'qq' ? ' np-rc-from-qq' : wKey === 'netease' ? ' np-rc-from-ne' : '';
              if (wsrc) row.append(el('span', `np-rc-from${wCls}`, wsrc));
              // 相似度只给一个百分比小字，方便一眼看出「像不像今天的天气」
              if (it.sim) row.append(el('span', 'np-rc-sim', `${Math.round(it.sim * 100)}%`));
              wlist.append(row);
            }
            wxCard.append(wlist);
          } else if (!wcands.length) {
            const why = String(wr.reason || '');
            let wnote = zh
              ? (wr.ok ? '这一轮还没投出歌来' : '正在按天气挑…')
              : (wr.ok ? 'Nothing picked yet this round' : 'Picking by weather…');
            if (why === 'inactive') wnote = t.inactive;
            else if (why === 'weather-fail') wnote = zh ? `天气没查到：${wr.error || '—'}` : `Weather failed: ${wr.error || '—'}`;
            else if (why === 'weather-stale') wnote = zh ? `天气数据 ${wr.staleMin || '?'} 分钟没更新，这张先停用` : `Weather data is ${wr.staleMin || '?'} min old`;
            else if (why === 'no-pool') wnote = zh ? '候选池是空的（先让榜单拉一次歌）' : 'Song pool is empty';
            else if (why === 'no-embed') wnote = zh ? '没选向量模型（设置页挑一个）' : 'No embedding model';
            else if (why === 'boot-wait') wnote = zh ? '刚启动，四分钟后再算（想现在看就点「换一批」）' : 'Just started — picks in 4 min (or hit Refresh now)';
            else if (why === 'round-end') wnote = zh ? '这一轮投完了，正在接下一轮…' : 'Round finished — loading the next one…';
            else if (why === 'fail') wnote = zh ? `算不出来：${wr.error || '—'}` : `Failed: ${wr.error || '—'}`;
            const wp = el('p', 'np-muted', wnote);
            if (why === 'pending' || why === 'stale' || why === 'picking') wp.className = 'np-muted np-hearing';
            wxCard.append(wp);
          }
          /* 0.1.19：一句一句地丢，丢满一轮（left 归零）就没有下一句可换了 —— 说清楚，
             别让人以为卡坏了；再点一次「换一批」才开新一轮（那一轮还得等它算完）。 */
          if (!wxLine && Number(wr.left) === 0 && wr.ok) {
            wxCard.append(el('p', 'np-muted', zh
              ? '这一轮的句子用完了，再点「换一批」开新一轮（算好之前会等一会儿）'
              : 'Round used up — hit Refresh for a new round (it waits until it is ready)'));
          }

          /* 0.17.43（D1）：接力/客户端/安静这些共用提示，挂到**当前显示的那张卡**下面。
             选天气时它们就在天气卡里，不会出现「这张已停用却写着我挑中了《X》」。 */
          const activeCard = histOn ? recCard : wxCard;
          for (const n of tailNodes) activeCard.append(n);

          /* HIG 一轮：原来这里挂「每 3 秒读一次」——实现细节，删掉，只留刷新时刻 */
          foot.textContent = new Date().toLocaleTimeString();
        };

        async function tick(fresh = false) {
          try {
            draw(await ctx.invoke(fresh ? 'refresh' : 'snapshot', [{}]));
          } catch (e) {
            foot.textContent = e instanceof Error ? e.message : String(e);
          }
        }

        void tick();
        /* 3 秒一轮：播放器那边本来就按秒推，再快也没用。 */
        ctx.interval(() => void tick(), 2000);
        /* 0.2.58：进度条本地插值 —— 每 500ms 只把上次快照的进度按本地时间往前推一格，
           不发起任何调用。暂停/拖拽/没进度能力时不动，等下一条快照把它校正回来。 */
        ctx.interval(() => {
          if (!lastPos || progHold) return;
          if (!lastPos.playing || !lastPos.dur) return;
          paintProgress(lastPos.pos + (Date.now() - lastPos.at) / 1000, lastPos.dur);
        }, 500);
      },
    },

    model: {
      mount(ctx) {
                /*
         * 「模型」页签：本机 / 云端开关 + 云端填写区。
         *
         * 这一页存在的唯一理由：宿主的设置页做不到「按开关隐藏字段」（没有 x-hidden / x-when），
         * 也没有 password 类型的输入框。这里自己画 DOM，两件事都不受限制：
         *   · 选本机 → 云端整块 hidden，什么都不显示；
         *   · Key 永远是 type=password，而且服务端压根不回传完整 Key，只给尾号。
         */
        const doc = ctx.root.ownerDocument ?? document;
        const zh = String(ctx.language ?? 'zh').toLowerCase().startsWith('zh');
        const el = (tag, cls, text) => {
          const node = doc.createElement(tag);
          if (cls) node.className = cls;
          if (text !== undefined && text !== null) node.textContent = text;
          return node;
        };
        const call = (method, arg) => ctx.invoke(method, [arg ?? {}]);
        const ui = ctx.ui;

        const t = zh
          ? {
            src: '模型来源',
            local: '本机',
            cloud: '云端',
            cloudTitle: '云端模型（OpenAI 兼容）',
            url: '接口地址',
            urlPh: 'https://api.deepseek.com',
            key: 'API Key',
            keyEmpty: '还没填过 Key',
            keyPh: '填新 Key 才会覆盖，留空＝不改',
            show: '显示',
            hide: '隐藏',
            read: '读取模型',
            saving: '保存',
            readOk: (n) => `读到了 ${n} 个模型`,
            saved: '已保存',
            model: '模型',
            modelPh: 'deepseek-flash',
            pickList: '读到的：',
            localTitle: '本机 Ollama',
            localHint: '地址、向量模型、显存模式、小模型都在宿主的设置页里（陪听 · 本机 · 那几项）。这一页只管开关和云端。',
            nowLocal: (m) => `现在生效：本机 · ${m}`,
            nowNone: '现在没有可用的模型，三张卡都不会出话',
            nowCloud: (m) => `现在生效：云端 · ${m}`,
          }
          : {
            src: 'Model source',
            local: 'Local',
            cloud: 'Cloud',
            cloudTitle: 'Cloud model (OpenAI compatible)',
            url: 'Endpoint',
            urlPh: 'https://api.deepseek.com',
            key: 'API key',
            keyEmpty: 'No key yet',
            keyPh: 'Type a new key to replace; leave empty to keep',
            show: 'Show',
            hide: 'Hide',
            read: 'Read models',
            saving: 'Save',
            readOk: (n) => `Found ${n} model(s)`,
            saved: 'Saved',
            model: 'Model',
            modelPh: 'deepseek-flash',
            pickList: 'Found:',
            localTitle: 'Local Ollama',
            localHint: 'Endpoint, embedding model, VRAM mode and chat model live in the host settings page.',
            nowLocal: (m) => `Active: local · ${m}`,
            nowNone: 'No usable model — all three cards stay silent',
            nowCloud: (m) => `Active: cloud · ${m}`,
          };

        let snap = null;
        const draft = { url: '', key: '', model: '' };
        let note = null;   // { text, bad }
        let busy = false;

        const root = el('div', 'np-model');
        const segHost = el('div', 'np-model-src');
        const cloudBox = el('div', 'np-card np-cloud');
        const localBox = el('div', 'np-card np-local');
        const foot = el('p', 'np-muted np-model-foot');

        /* ---------- 云端那一块：建一次，之后只更新 ---------- */
        const urlInput = ui.input({
          cls: 'mono',
          placeholder: t.urlPh,
          onInput: (v) => { draft.url = v; },
        });
        const keyInput = ui.input({
          type: 'password',        // 密文；宿主 fields.ts 直接读 o.type
          cls: 'mono',
          placeholder: t.keyPh,
          onInput: (v) => { draft.key = v; },
        });
        const eyeBtn = ui.button(t.show, {
          size: 'sm',
          onClick: () => {
            const shown = keyInput.type === 'text';
            keyInput.type = shown ? 'password' : 'text';
            eyeBtn.textContent = shown ? t.show : t.hide;
          },
        });
        const readBtn = ui.button(t.read, { size: 'sm', onClick: () => void readModels() });
        const saveBtn = ui.button(t.saving, { size: 'sm', variant: 'primary', onClick: () => void saveCloud() });
        const modelInput = ui.input({
          cls: 'mono',
          placeholder: t.modelPh,
          onInput: (v) => { draft.model = v; },
        });
        const chipsBox = el('div', 'np-chips');
        const statusLine = el('p', 'np-model-status');
        const keyRow = el('div', 'np-key-row', null);
        keyRow.append(keyInput, eyeBtn);
        const acts = el('div', 'np-model-acts', null);
        acts.append(readBtn, saveBtn);

        cloudBox.append(
          el('h3', null, t.cloudTitle),
          ui.field(t.url, urlInput),
          ui.field(t.key, keyRow),
          acts,
          ui.field(t.model, modelInput),
          chipsBox,
          statusLine,
        );

        /* ---------- 本机那一块：只读数 ---------- */
        const localInfo = el('p', 'np-muted');
        localBox.append(el('h3', null, t.localTitle), localInfo, el('p', 'np-muted', t.localHint));

        /* 0.17.67（用户口径）：「模型页面最下面 陪听那个框，当时是弄错了弄上去的，把它删掉。」
           那张只读「扩展信息」卡（包名@版本 / 简介 / 作者 / 安装位置）已整块移除 ——
           快照里的 `about` 仍由后端提供，只是这一页不再画。 */

        /* ---------- 0.17.23：照抄「实时天气」配置页那一整块 ----------
           用户口径：把截图里那一页的内容全抄过来（连接设置、Key 信息、保存密钥、
           测试连接、下面「如何取得密钥」那一整段），位置放在「模型」页，并把这一页
           改成和「设置」页一样的折叠卡片。这一张先只做版式原型，按钮不接后端。 */
        /* 天气卡要等快照回来才填值 —— 先登记画手，render() 里统一调一次。 */
        const cardPainters = [];

        function buildQweatherCard() {
          const opts = {
            /* 0.1.37（用户口径）：这张卡叫「天气」，不叫「配置」。
               收起状态（不点「+」）时，标题行右侧直接显示**当时**那份实况，
               未来两天不往摘要上拼 —— 那些还在卡里，但不用点进来也能看到今天什么样。 */
            title: zh ? '天气' : 'Weather',
            en: 'QWeather',
            desc: '',
            defaultOpen: true,
          };
          const c = typeof ui.foldSheet === 'function'
            ? ui.foldSheet.call(ui, 'set-qweather', opts)
            : ui.sheet(opts);

          /* 0.17.28：卡最上面这一块 —— 实况 + 两天每日预报，按下面「实况检查间隔」自动查，也能手动查。 */
          const liveBox = el('div', 'np-qw-live');
          const liveHead = el('div', 'np-qw-live-head');
          liveHead.append(el('div', 'np-qw-live-title', zh ? '实时天气 · 未来两天' : 'Now · next 2 days'));
          /* 0.17.43（D2，用户口径）：面板只读缓存；这个按钮是唯一主动去抓远端的入口。
             自动刷新（下面 scheduleAuto）永远只读缓存，不触发抓取。 */
          const refreshBtn = ui.button(zh ? '刷新（远端）' : 'Refresh (remote)', { size: 'sm', onClick: () => void refreshWeather() });
          liveHead.append(refreshBtn);
          const liveNow = el('div', 'np-qw-live-now'); // 0.17.29：改成三行，放全部实况指标
              liveNow.append(
                el('div', 'np-qw-live-r1', zh ? '还没查过。保存密钥后会自动查一次，也可以随时点「手动查询」。' : 'Not queried yet.'),
                el('div', 'np-qw-live-r2', ''),
                el('div', 'np-qw-live-r3', ''),
              );
          const liveDays = el('div', 'np-qw-live-days', '');
          /* 0.17.43（C1，用户口径）：天气只用来给模型写那句话，不必强求实时 ——
             但要让人看得见"这份数据是什么时候的"。这行只显示缓存里的更新时间，不触发抓取。 */
          const liveUpdated = el('div', 'np-muted np-qw-updated', '');
          liveBox.append(liveHead, liveNow, liveUpdated, liveDays);
          c.body.append(liveBox);

          c.body.append(el('h3', 'np-qw-h', 'QWeather 连接'));

          const hostIn = ui.input({ cls: 'mono' });
          const badge = el('div', 'np-qw-badge', '');
          const keyIn = ui.input({ cls: 'mono', type: 'password', placeholder: '' });
          const gapIn = ui.input({ cls: 'mono' });
          const alignBox = ui.checkbox('检查时间对齐整点', { checked: false, onChange: () => {} });
          const adminIn = ui.input({ cls: 'mono', placeholder: '省、州或所属城市' });
          const codeIn = ui.input({ cls: 'mono', placeholder: 'ISO 国家代码，如 cn、jp、us' });
          const cityIn = ui.input({ cls: 'mono', placeholder: '城市或区划名称' });
          const placePath = el('div', 'np-qw-path', '');
          const result = el('p', 'np-qw-result', '');
          let filled = false;
          let busy = false;
          let timer = null;
          let querying = false;

          c.body.append(el('div', 'np-qw-label', 'QWeather API Host'));
          c.body.append(hostIn);
          c.body.append(badge);
          c.body.append(el('div', 'np-qw-label', 'QWeather API Key'));
          const keyRow = el('div', 'np-qw-keyrow');
          const saveBtn = ui.button(zh ? '保存密钥' : 'Save key', {
            size: 'sm', variant: 'primary', onClick: () => void saveWeather(true),
          });
          keyRow.append(keyIn, saveBtn);
          c.body.append(keyRow);

          const testLink = doc.createElement('button');
          testLink.type = 'button';
          testLink.className = 'np-qw-test';
          testLink.textContent = zh ? '测试连接' : 'Test connection';
          testLink.addEventListener('click', () => void saveWeather(false));
          c.body.append(testLink);
          c.body.append(result);

          /** 把卡上的值写回 worlds."netease-play"（key 留空＝不改），再决定要不要真查一次。 */
          async function saveWeather(onlySave) {
            if (busy) return;
            busy = true;
            result.textContent = '';
            try {
              const items = [
                { key: 'qwApiHost', value: hostIn.value.trim() },
                { key: 'qwInterval', value: Number(gapIn.value) || 15 },
                { key: 'qwAlign', value: alignBox.input.checked === true },
                { key: 'qwAdmin', value: adminIn.value.trim() },
                { key: 'qwCountryCode', value: codeIn.value.trim() },
                { key: 'qwCity', value: cityIn.value.trim() },
              ];
              if (String(keyIn.value || '').trim()) items.push({ key: 'qwApiKey', value: keyIn.value.trim() });
              for (const it of items) await call('set', it);
              keyIn.value = '';
              snap = await call('snapshot');
              filled = false;
              paintWeather();
              if (onlySave) { result.textContent = zh ? '已保存到配置。' : 'Saved.'; return; }
              result.textContent = '';
              await queryWeather(false);
            } catch (e) {
              result.textContent = (zh ? '失败：' : 'Failed: ') + (e instanceof Error ? e.message : String(e));
            } finally {
              busy = false;
            }
          }

          /** 0.1.17（B5，用户口径 11-25）：点这个按钮**不再立刻打接口**。
           *
           * 只记「最后一次点击的时间」：连点几次都只算最后一次，30 秒内没有新点击才真刷一次。
           * 理由：立刻刷会跟点歌抢网络和 CPU（用户 11-25 现场怀疑过这点），
           * 而面板这份天气本来就不需要秒级更新（自动刷新读的是后台 15 分钟快照）。
           */
          let refreshTimer = 0;
          function refreshWeather() {
            if (refreshTimer) clearTimeout(refreshTimer);
            result.textContent = zh ? '已记下，30 秒后刷新（再点会重新计时）…' : 'Queued — refreshing in 30s';
            refreshTimer = setTimeout(() => {
              refreshTimer = 0;
              void doRefreshWeather();
            }, 30000);
          }

          /* 0.17.43（D2）：手动抓一次远端，成功/失败写回文字；抓完从缓存重画这一块。 */
          async function doRefreshWeather() {
            if (querying) return;
            querying = true;
            result.textContent = zh ? '正在刷新远端天气…' : 'Fetching…';
            try {
              const r = await call('weatherFetch', {});
              result.textContent = r && r.ok
                ? (zh ? `已更新（${new Date().toLocaleTimeString()}）` : 'Updated')
                : ((zh ? '刷新失败：' : 'Failed: ') + ((r && r.error) || '—'));
            } catch (e) {
              result.textContent = (zh ? '刷新失败：' : 'Failed: ') + (e instanceof Error ? e.message : String(e));
            } finally {
              querying = false;
            }
            await queryWeather(true).catch(() => { /* 重画失败就等下一轮自动刷新 */ });
          }

          /** 查一次：填最上面那个框（实况 + 两天预报）。 */
          async function queryWeather(auto) {
            if (querying) return;
            querying = true;
            liveNow.textContent = zh ? '正在查天气…' : 'Checking…';
            try {
              // 0.17.36：只有「手动查询」才真去打接口；自动刷新只读后台那份 15 分钟快照
              const r = await call('weatherNow', { force: !auto });
              if (!r || !r.ok) {
                liveNow.textContent = (zh ? '失败：' : 'Failed: ') + ((r && r.error) || '—');
                if (!auto) result.textContent = liveNow.textContent;
                return;
              }
              const place = [r.place.country, r.place.adm1, r.place.adm2, r.place.name].filter(Boolean).join(' / ');
              placePath.textContent = place;
              const n = r.now || {};
              const dirZh = { n: '北', ne: '东北', e: '东', se: '东南', s: '南', sw: '西南', w: '西', nw: '西北' };
              const ptZh = { none: '无', rain: '雨', snow: '雪', sleet: '雨夹雪', hail: '冰雹', thunderstorm: '雷雨' };
              const f1 = (v) => (v == null || v === '' ? '—' : String(Math.round(Number(v) * 10) / 10));
              const rows = [
                `${r.place.name} · ${n.text || '—'}　${f1(n.temp)}℃（体感 ${f1(n.feelsLike)}℃）　（${place}）`,
                `风 ${dirZh[n.windDir] || n.windDir || '—'} ${n.windScale == null ? '' : n.windScale + '级'} · 风速 ${f1(n.windSpeed)} m/s · 阵风 ${f1(n.windGust)} m/s · 气压 ${f1(n.pressure)} hPa`,
                `湿度 ${n.humidity === '' ? '—' : n.humidity + '%'} · 能见度 ${n.visibility == null ? '—' : (n.visibility / 1000).toFixed(1) + ' km'} · 云量 ${n.cloudCover === '' ? '—' : n.cloudCover + '%'} · 露点 ${f1(n.dewPoint)}℃ · 紫外线 ${n.uvIndex == null ? '—' : n.uvIndex} · 降水 ${f1(n.precipAmount)} mm（${ptZh[n.precipType] || n.precipType || '—'}）`,
              ];
              liveNow.innerHTML = '';
              for (let i = 0; i < rows.length; i += 1) liveNow.append(el('div', `np-qw-live-r${i + 1}`, rows[i]));

              /* 0.17.28：改每日预报，只显示两天。 */
              liveDays.innerHTML = '';
              for (const d of (r.daily || [])) {
                const row = el('div', 'np-qw-daily');
                let label = String(d.date || '');
                try {
                  label = new Date(`${d.date}T00:00:00+08:00`).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', weekday: 'short' });
                } catch { /* 用原字符串 */ }
                row.append(el('div', 'np-qw-daily-d', label));
                const wt = [d.dayText ? `白天 ${d.dayText}` : '', d.nightText ? `夜间 ${d.nightText}` : ''].filter(Boolean).join(' · ');
                row.append(el('div', 'np-qw-daily-w', wt || '—'));
                row.append(el('div', 'np-qw-daily-t', `${Math.round(Number(d.min))}° ~ ${Math.round(Number(d.max))}°`));
                if (Number(d.precip) > 0) row.append(el('div', 'np-qw-daily-p', `降水 ${d.precip}%`));
                liveDays.append(row);
              }
              /* 0.17.43（C1）：写清这份天气是什么时候抓的（缓存里的 at），不是"现在" */
              const wat = Number(r.at) || 0;
              liveUpdated.textContent = wat
                ? (zh ? `上次更新：${new Date(wat).toLocaleString()}` : `Last update: ${new Date(wat).toLocaleString()}`)
                : (zh ? '上次更新：未知' : 'Last update: unknown');
              if (!auto) result.textContent = '';
            } catch (e) {
              liveNow.textContent = (zh ? '失败：' : 'Failed: ') + (e instanceof Error ? e.message : String(e));
            } finally {
              querying = false;
            }
          }

          /** 按「实况检查间隔」自动查；勾了「对齐整点」就先等到下一个整分再起。 */
          function scheduleAuto() {
            if (timer) { clearInterval(timer); timer = null; }
            const w = (snap && snap.weather) || {};
            if (!w.keySet) return;
            const min = Math.max(1, Number(w.interval) || 15);
            const ms = min * 60 * 1000;
            const start = () => {
              if (timer) clearInterval(timer);
              timer = setInterval(() => void queryWeather(true), ms);
            };
            if (w.align) {
              const now = Date.now();
              const wait = ms - (now % ms);
              setTimeout(() => { void queryWeather(true); start(); }, wait);
            } else start();
          }

          /* 首屏填一次；用户改过之后 reload 不再覆盖。 */
          function paintWeather() {
            /* 0.1.37：标题行右侧那句摘要 —— 收起状态也能看到「当时」的天气。
               只取实况那一条（后端 weatherLive 已经只挑了 now 那一份），未来两天不往这拼。
               每轮快照都刷，不跟 filled 绑定（那是输入框的"别覆盖用户输入"）。 */
            const live = (snap && snap.weatherLive) || null;
            const liveText = String((live && live.text) || '');
            const liveTime = String((live && live.time) || '');
            if (liveText && liveText !== '还没查过') {
              c.note.textContent = liveTime ? `${liveText} · ${liveTime}` : liveText;
            } else {
              c.note.textContent = zh ? '还没查过' : 'Not queried yet';
            }
            if (filled) return;
            const w = (snap && snap.weather) || {};
            hostIn.value = w.host || '';
            keyIn.placeholder = w.keySet ? `已配置 ${w.keyMask}，留空＝不改` : '粘贴 API Key';
            badge.textContent = w.keySet ? '密钥已配置' : '还没配置密钥';
            badge.classList.toggle('np-qw-badge-off', !w.keySet);
            gapIn.value = String(w.interval || 15);
            alignBox.setChecked(w.align === true);
            adminIn.value = w.admin || '';
            codeIn.value = w.countryCode || '';
            cityIn.value = w.city || '';
            placePath.textContent = w.keySet ? '' : '';
            filled = true;
            scheduleAuto();
            if (w.keySet) void queryWeather(true);
          }
          cardPainters.push(paintWeather);

          /* 「如何取得密钥」：外面是白的圆角块，右上角一个减号（收起）。 */
          const help = el('div', 'np-qw-help');
          const helpHead = el('div', 'np-qw-help-head');
          helpHead.append(el('div', 'np-qw-help-title', zh ? '如何取得密钥' : 'How to get a key'));
          const minus = el('div', 'np-qw-help-minus', '−');
          helpHead.append(minus);
          help.append(helpHead);
          const helpBody = el('div', 'np-qw-help-body');
          /* 0.17.24：用户口径 —— 这一块只留标题和橙字「注册QWeather账号」，下面七步全删。
             0.1.10（用户口径）：橙字下面再加两段操作提示（就这两段，别的不要）。
             0.1.11（用户口径）：橙字本身要能点，点了打开 QWeather 注册页。
               宿主 Electron 的 setWindowOpenHandler 对 https: 链接走 shell.openExternal，
               所以这里做成 target=_blank 的正常链接就行，不用自己调宿主接口。 */
          const signup = doc.createElement('a');
          signup.className = 'np-qw-step-link';
          signup.href = 'https://dev.qweather.com/';
          signup.target = '_blank';
          signup.rel = 'noopener noreferrer';
          signup.title = zh ? '点一下打开 QWeather 开发者注册页' : 'Open the QWeather signup page';
          signup.textContent = '注册QWeather账号';
          helpBody.append(signup);
          helpBody.append(el('p', 'np-qw-tip', '进入开发服务控制台的「设置」，找到并复制 API Host，填入上方的「QWeather API Host」。'));
          helpBody.append(el('p', 'np-qw-tip', '进入「项目管理」，创建项目；在项目中添加凭据，认证方式选择「API KEY」。'));
          help.append(helpBody);
          helpHead.addEventListener('click', () => {
            const hidden = helpBody.hidden;
            helpBody.hidden = !hidden;
            minus.textContent = hidden ? '−' : '+';
          });
          c.body.append(help);


          /* 图二 —— 实况检查间隔 + 对齐整点（已接配置）。 */
          c.body.append(el('div', 'np-qw-label', '实况检查间隔（分钟）'));
          c.body.append(gapIn);
          c.body.append(alignBox.el);

          /* 图三 —— 地点：上级行政区 / 国家代码 / 城市或区划 + 搜索。 */
          c.body.append(el('h3', 'np-qw-h np-qw-mt', '地点'));
          c.body.append(placePath);
          const cols = el('div', 'np-qw-cols');
          const col1 = el('div', 'np-qw-col');
          col1.append(el('div', 'np-qw-label', '上级行政区（可选）'));
          col1.append(adminIn);
          const col2 = el('div', 'np-qw-col');
          col2.append(el('div', 'np-qw-label', '国家或地区代码（可选）'));
          col2.append(codeIn);
          cols.append(col1, col2);
          c.body.append(cols);

          const searchBtn = ui.button(zh ? '搜索' : 'Search', {
            size: 'sm', variant: 'primary', onClick: () => void saveWeather(false),
          });
          const searchRow = el('div', 'np-qw-searchrow');
          searchRow.append(cityIn, searchBtn);
          c.body.append(searchRow);
          return c;
        }
        const qweatherCard = buildQweatherCard();

        /* 原来的本机 / 云端那一套收进第二张折叠卡，控件和逻辑都不动。 */
        function buildModelCard() {
          const opts = {
            title: zh ? '模型来源' : 'Model source',
            en: zh ? '本机 / 云端' : 'local / cloud',
            desc: '',
            defaultOpen: true,
          };
          const c = typeof ui.foldSheet === 'function'
            ? ui.foldSheet.call(ui, 'set-model-src', opts)
            : ui.sheet(opts);
          c.body.append(segHost, cloudBox, localBox);
          return c;
        }

        /* ---------- 0.1.34（用户口径）：酷狗从独立页签挪进「模型」页，做成一张卡 ----------
           只干一件事：从本机浏览器的登录态里把酷狗的 userid / token 取出来存进本机配置。
           方法是后端起一个独立 profile 的 Edge（带调试口），从那个窗口自己发出的
           play/songinfo 请求地址里抠参数 —— 不碰 cookie、不碰 localStorage。
           只有一个按钮「登录并获取 ID」：打开窗口、登录后取 token，验活通过才保存。 */
        function buildKugouCard() {
          const k = zh
            ? {
              title: '酷狗账号',
              en: 'Kugou',
              id: '酷狗 ID',
              tok: 'token',
              mid: '机器标识',
              at: '上次获取',
              state: '登录状态',
              brow: '浏览器',
              noId: '未配置',
              noTok: '未配置',
              tokTail: '已保存 · 尾号 ',
              login: '登录',
              loggingIn: '正在打开登录窗口…',
              confirm: '登录并获取 ID',
              fetching: '正在取…（最多等十几秒）',
              guide: '点「登录并获取 ID」会打开酷狗窗口；在窗口里扫码或手机号登录，没取到就再点一次。验活通过后才会保存。',
              ok: '拿到了，并且已经验证可用',
              okTail: ' · 该窗口下次还能复用，不用每次登录',
              fail: '没取到',
              loading: '正在读配置…',
              verify: '查会员时间',
              verifying: '正在查会员时间…',
              verifyDone: '会员时间已更新',
              verifyFail: '没查到，稍后再点一次',
              vip: '会员到期',
              vipNone: '还没查到',
              vipQuery: '正在查…',
              vipNoPwd: '缺登录凭据 · 点上面「登录并获取 ID」补一次',
              vipHint: '点这一行查 / 刷新（直接问酷狗会员中心）',
              foot: 'token 只存本机配置；浏览器登录态在 %LOCALAPPDATA%\\netease-play\\kugou-profile，删掉那个目录等于退出登录。',
            }
            : {
              title: 'Kugou account',
              en: 'Kugou',
              id: 'Kugou ID',
              tok: 'token',
              mid: 'Machine ids',
              at: 'Last grab',
              state: 'Login state',
              brow: 'Browser',
              noId: 'not set',
              noTok: 'not set',
              tokTail: 'saved · tail ',
              login: 'Sign in',
              loggingIn: 'Opening the sign-in window…',
              confirm: 'Sign in & fetch ID',
              fetching: 'Fetching… (up to ~15s)',
              guide: 'Hit "Sign in & fetch ID" to open the kugou window, then sign in there (QR or phone). Try again if it misses. The token is saved only after it verifies.',
              ok: 'Got it, and it verified',
              okTail: ' · that window can be reused next time',
              fail: 'Not found',
              loading: 'Reading config…',
              verify: 'Check membership',
              verifying: 'Checking membership…',
              verifyDone: 'membership updated',
              verifyFail: 'No answer — try once more',
              vip: 'Membership ends',
              vipNone: 'not checked yet',
              vipQuery: 'Checking…',
              vipNoPwd: 'sign-in proof missing · hit "Sign in & fetch ID" once',
              vipHint: 'Click to check / refresh (asks the kugou membership center)',
              foot: 'The token lives in the local config only; the login state lives in %LOCALAPPDATA%\\netease-play\\kugou-profile. ',
            };

          const opts = { title: k.title, en: k.en, desc: '', defaultOpen: true };
          const c = typeof ui.foldSheet === 'function'
            ? ui.foldSheet.call(ui, 'set-kugou', opts)
            : ui.sheet(opts);

          const rows = el('div', 'np-kg-rows');
          const kgActs = el('div', 'np-model-acts');
          const guide = el('p', 'np-muted', k.guide);
          const kgStatus = el('p', 'np-model-status');
          const kgFoot = el('p', 'np-muted np-model-foot', k.foot);

          let kgSnap = null;
          let kgNote = null;
          let kgBusy = false;
          /* 0.2.70：会员到期日 —— vip.kugou.com/recharge/roleinfo 那一份。 */
          let kgVip = null;
          let kgVipBusy = false;
          let kgVipTried = false;

          const confirmBtn = ui.button(k.confirm, { size: 'sm', variant: 'primary', onClick: () => void kgFetch() });
          /* 3.0.3（用户口径）：加一颗显式的「验证账号」按钮 ——
             以前只有状态行能点，看着像纯文字，不知道还能重验。 */
          const kgVerifyBtn = ui.button(k.verify, { size: 'sm', onClick: () => void kgVerify() });
          kgActs.append(confirmBtn, kgVerifyBtn);
          guide.hidden = true;

          /* 3.0.3：MPV 那一行整块搬到「播放器」卡（三档 MPV 共用一个 exe，挂在这里会误解）。 */
 /* 4.0.37（2026-12-21 用户口径）：酷狗客户端路径放在这张卡的最下面 ——
    留空就走 kugoulocate（设置项 → 注册表 Software\\KuGou 的 AppPath/KuGou8 → 各盘 Program Files → %LOCALAPPDATA%）。 */
 const kPathTitle = el('div', 'np-kg-label', zh ? '客户端路径' : 'Client path');
 const kPathRow = el('div', 'np-dl-row');
 const kPathInput = doc.createElement('input');
 kPathInput.type = 'text';
 kPathInput.className = 'np-dl-input';
 kPathInput.spellcheck = false;
 kPathInput.placeholder = zh ? '留空自动找（可填 KuGou.exe 或安装目录）' : 'blank = auto (KuGou.exe or install dir)';
 const kPathBtn = ui.button(zh ? '保存并重找' : 'Save & re-scan', { size: 'sm', onClick: () => void kPathSave() });
 kPathRow.append(kPathInput, kPathBtn);
 const kPathNote = el('p', 'np-muted np-kg-note', zh ? '自动找的顺序：设置项 → 注册表 Software\\KuGou（AppPath / KuGou8）→ 各盘 Program Files 下的 KuGou\\KGMusic → %LOCALAPPDATA%。' : 'Lookup order: setting → registry Software\\KuGou (AppPath/KuGou8) → KuGou\\KGMusic on every drive\'s Program Files → %LOCALAPPDATA%.');

 /* 3.0.3：MPV 那一行整块搬到「播放器」卡（三档 MPV 共用一个 exe，挂在这里会误解）。 */
 c.body.append(
   rows, kgActs, guide, kgStatus,
   kPathTitle, kPathRow, kPathNote,
   kgFoot,
 );

          function kgPaintNote() {
            kgStatus.textContent = kgNote ? kgNote.text : '';
            kgStatus.className = 'np-model-status' + (kgNote && kgNote.bad ? ' bad' : '');
          }

          function kgAddRow(label, value) {
            const row = el('div', 'np-kg-row');
            row.append(el('span', 'np-kg-k', label), el('span', 'np-kg-v', value));
            rows.append(row);
          }

          /* ---------- 0.2.70：会员到期日（行内 + 折叠态摘要共用一套判断） ----------
             酷狗给的是「到期日」不是「到期时刻」：vipEndTime=2026-12-01 意思就是
             这天还能用、到 12-01 23:59:49 为止（rawVipEndTime 也这么写）。
             所以剩几天按「最后一天还能听」算：只差不到一天就说「今天最后一天」，
             跟官网那个「倒计时 0 天」对得上，也不会在到期当天误报已过期。 */
          function kgVipLeft(v) {
            const end = (v && (v.endAt || v.endDate)) || '';
            if (!end) return null;
            const iso = end.length >= 16 ? end.slice(0, 19) : `${end}T23:59:59`;
            const t = Date.parse(iso.replace(' ', 'T'));
            if (!t) return null;
            return { t, left: Math.floor((t - Date.now()) / 86400000), iso };
          }

          function kgVipShort() {
            if (!kgSnap) return zh ? '正在读…' : 'loading…';
            if (!kgSnap.ready) return zh ? '未登录' : 'signed out';
            /* 4.0.29（用户口径）：登录状态 + 时间直接写在会员日期后面 ——
               有效就写「登录有效（几点验过）」，被判失效就写「登录已失效」，都没验过写「登录待验证」。 */
            const hm = (t) => { const d = new Date(t); const q = (x) => String(x).padStart(2, '0'); return `${q(d.getMonth() + 1)}-${q(d.getDate())} ${q(d.getHours())}:${q(d.getMinutes())}`; };
            const lost = kgSnap.loginLost
              ? (zh ? ' · 登录已失效' : ' · login expired')
              : kgSnap.loginStale
                /* 酷狗 token 24 小时整过期：到点先判失效，不必等放歌被服务端拒 */
                ? (zh ? ' · 登录已失效（已满 24 小时）' : ' · login expired (>24h)')
                : kgSnap.loginOkAt
                  ? (zh ? ` · 登录有效（${hm(kgSnap.loginOkAt)} 验过）` : ` · login ok (${hm(kgSnap.loginOkAt)})`)
                  : (zh ? ' · 登录待验证' : ' · login unverified');
            const g = kgVipLeft(kgVip);
            if (!g) {
              return (kgSnap.vipReady === false
                ? (zh ? '会员到期未知 · 需重新取一次 ID' : 'end date unknown · re-fetch ID')
                : (zh ? '会员到期未知' : 'end date unknown')) + lost;
            }
            const shown = g.iso.slice(5, 16);
            if (g.left < 0) return (zh ? `会员已过期（${g.iso.slice(0, 10)}）` : `expired (${g.iso.slice(0, 10)})`) + lost;
            if (g.left === 0) return (zh ? `会员 ${shown} 到期 · 今天最后一天` : `ends ${shown} · last day`) + lost;
            return (zh ? `会员 ${shown} 到期 · 剩 ${g.left} 天` : `ends ${shown} · ${g.left} d left`) + lost;
          }

          function paintKgVipNote() {
            if (!c.note) return;
            /* 折叠态右侧只有一行，塞「会员到期」这句话 —— 收起以后也看得见。 */
            c.note.textContent = kgVipShort();
          }

          async function kgVipQuery() {
            if (kgVipBusy) return;
            kgVipBusy = true;
            kgVipTried = true;
            paintKugou();
            try {
              const r = await call('kugouVip', { force: true });
              if (r && r.ok) kgVip = r;
              else if (r && r.error) kgNote = { text: r.error, bad: true };
            } catch (e) {
              kgNote = { text: e instanceof Error ? e.message : String(e), bad: true };
            } finally {
              kgVipBusy = false;
              paintKugou();
            }
          }

          function paintKugou() {
            rows.replaceChildren();
            if (!kgSnap) { kgAddRow(k.id, k.loading); return; }
            // 0.2.59：状态先说清楚（未登录 / 登录失效 / 会员过期 / 正常），一眼知道下一步做什么。
            const st = kgSnap.state || '';
            const stTxt = kgSnap.stateText || kgSnap.text || '';
            if (stTxt) {
              const row = el('div', 'np-kg-row np-kg-state');
              const v = el('span', 'np-kg-v', stTxt);
              if (st && st !== 'ok' && st !== 'unknown') v.classList.add('bad');
              // 0.2.60：点一下重新检测（会员续费后不用等 5 分钟，也不用重新扫码）
              row.title = zh ? '点一下重新检测酷狗登录/会员状态' : 'Click to re-check';
              row.addEventListener('click', () => { void kgProbeNow(); });
              row.append(el('span', 'np-kg-k', k.state), v);
              rows.append(row);
            }
            kgAddRow(k.id, kgSnap.userid || k.noId);
            /* 0.2.70：会员到期（点一下重新问一次酷狗；没凭据时提示去补一次 ID）。 */
            {
              const g = kgVipLeft(kgVip);
              const val = kgVipBusy ? k.vipQuery : kgVipShort();
              const row = el('div', 'np-kg-row np-kg-vip');
              const v = el('span', 'np-kg-v', val);
              if (!kgVipBusy && g && g.left < 0) v.classList.add('bad');
              row.title = k.vipHint;
              row.style.cursor = 'pointer';
              row.addEventListener('click', () => { void kgVipQuery(); });
              row.append(el('span', 'np-kg-k', k.vip), v);
              rows.append(row);
            }
            kgAddRow(k.tok, kgSnap.tokenSet ? `${k.tokTail}${kgSnap.tokenTail}` : k.noTok);
            kgAddRow(k.mid, kgSnap.mid ? `${kgSnap.mid} · ${kgSnap.dfid}` : k.noId);
            kgAddRow(k.at, kgSnap.at ? new Date(kgSnap.at).toLocaleString() : k.noId);
            kgAddRow(k.brow, kgSnap.browser || 'Edge / Chrome 都没找到');
            kgPaintNote();
            paintKgVipNote();
          }

          /* ---------- 0.1.35：搜歌 ---------- */
          const mmss = (n) => {
            const s = Number(n) || 0;
            return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
          };


          /* 0.2.60：状态行点一下就重新检测（会员刚续费、或者卡片开着一整天了）。
             探针 600ms，只打一次 songinfo，不碰浏览器。 */
          async function kgProbeNow() {
            try {
              const p = await call('kugouProbe');
              if (p && p.state) {
                kgSnap = { ...(kgSnap || {}), state: p.state, stateText: p.text || '', probedAt: Date.now() };
                paintKugou();
              }
            } catch { /* 探针失败就保持原样 */ }
          }

          /* 4.0.29（用户口径）：这个按钮不再验账号，改成「手动查一次会员时间」——
             问的是酷狗的会员中心网页接口；查到登录失效（没凭据/被拒）就直接提示请先登录。 */
          let kgVerifying = false;
          async function kgVerify() {
            if (kgVerifying) return;
            kgVerifying = true;
            kgVerifyBtn.disabled = true;
            kgNote = { text: k.vipQuery };
            kgPaintNote();
            try {
              const r = await call('kugouVip', { force: true });
              if (r && r.ok) {
                kgVip = r;
                kgVipTried = true;
                kgNote = { text: k.verifyDone };
              } else {
                const err = String((r && r.error) || k.verifyFail);
                const loginish = /登录|token|凭据|30020|重新扫码/i.test(err);
                kgNote = { text: loginish ? `${zh ? '登录已失效，请先登录' : 'Login expired, sign in first'} —— ${err}` : err, bad: true };
              }
              paintKugou();
            } catch (e) {
              kgNote = { text: e instanceof Error ? e.message : String(e), bad: true };
              kgPaintNote();
            } finally {
              kgVerifying = false;
              kgVerifyBtn.disabled = false;
            }
          }

 /* 4.0.37：保存酷狗客户端路径，然后重读一次账号卡。 */
 async function kPathSave() {
   kPathBtn.disabled = true;
   try {
     const r = await call('set', { key: 'kugouExe', value: String(kPathInput.value || '').trim() });
     if (!r || r.ok !== true) throw new Error((r && r.error) || (zh ? '保存失败' : 'save failed'));
     await kgReload();
   } catch (e) {
     kPathNote.textContent = e instanceof Error ? e.message : String(e);
     kPathNote.className = 'np-muted np-kg-note bad';
   } finally {
     kPathBtn.disabled = false;
   }
 }

 async function kgReload() {
            try {
              kgSnap = await call('kugouSnapshot');
              // 0.2.60：以前只在「还没探过」时探一次，探针结果一直不失效 ——
              // 会员续费后卡片还挂着「会员已过期」。现在超过 5 分钟（PROBE_TTL_MS）就重探。
              const age = Date.now() - Number(kgSnap && kgSnap.probedAt || 0);
              const stale = !kgSnap || !kgSnap.state || kgSnap.state === 'unknown' || !(age < 5 * 60 * 1000);
              if (kgSnap && kgSnap.ready && stale) {
                try {
                  const p = await call('kugouProbe');
                  if (p && p.state) kgSnap = { ...kgSnap, state: p.state, stateText: p.text || '', probedAt: Date.now() };
                } catch { /* 探针失败不影响卡面 */ }
              }
              /* 4.0.29（用户口径）：会员到期只读缓存 —— 打开卡不刷新，只在「登录并获取 ID」成功时后端刷。
                 先把缓存套上再画，否则首帧会闪一下「会员到期未知」。 */
 if (!kgVip && kgSnap && kgSnap.vip) kgVip = kgSnap.vip;
 paintKugou();
 if (document.activeElement !== kPathInput) kPathInput.value = kgSnap.clientManual || '';
 kPathNote.textContent = kgSnap.clientPath
   ? (zh ? `已找到：${kgSnap.clientPath}` : `found: ${kgSnap.clientPath}`)
   : (zh ? '没找到酷狗客户端（可在这里手填 exe 或安装目录）' : 'client not found — fill a path here');
 kPathNote.className = 'np-muted np-kg-note' + (kgSnap.clientPath ? '' : ' bad');
            } catch (e) {
              kgNote = { text: e instanceof Error ? e.message : String(e), bad: true };
              kgPaintNote();
            }
          }

          async function kgFetch() {
            if (kgBusy) return;
            kgBusy = true;
            confirmBtn.disabled = true;
            kgNote = { text: k.fetching };
            kgPaintNote();
            try {
              const r = await call('kugouFetchToken');
              // 0.2.59：只认「ok 且真的写回配置」；会员过期虽然登录成功，也要把那句话显示出来。
              if (r && r.ok && r.saved) {
                kgSnap = r;
                kgNote = { text: r.text || (k.ok + k.okTail), bad: r.state === 'vip-expired' };
              } else if (r && r.needLogin) {
                kgSnap = r;
                kgNote = { text: r.hint || r.text || k.guide, bad: true };
                guide.hidden = false;
              } else {
                kgSnap = (r && r.ok !== undefined) ? r : await call('kugouSnapshot');
                kgNote = { text: (r && r.error) || k.fail, bad: true };
              }
              paintKugou();
            } catch (e) {
              kgNote = { text: e instanceof Error ? e.message : String(e), bad: true };
              kgPaintNote();
            } finally {
              kgBusy = false;
              confirmBtn.disabled = false;
            }
          }

          cardPainters.push(paintKugou);
          void kgReload();
          return c;
        }

        /* ---------- 0.2.48（用户口径）：网易云账号卡 ----------
           样式照「酷狗账号」卡，但内容换成本地 Cookies：
           不开客户端、不开浏览器，直接读 %LOCALAPPDATA%\\NetEase\\CloudMusic\\webapp*\\Cookies，
           DPAPI + AES-GCM 解出 MUSIC_U，再验一次账号。
           0.2.49：MUSIC_U 明文存 data\netease-session.json；失效自动重读，
           读不到时卡片顶部出登录框，可打开客户端并自动轮询读取。 */
        function buildNeteaseCard() {
          const n = zh
            ? {
              title: '网易云账号',
              en: 'NetEase',
              account: '账号',
              cookie: '登录凭据',
              source: '本地数据',
              expires: '有效期',
              at: '上次读取',
              noAccount: '未读取',
              accountSaved: '已保存（未验证）',
              noCookie: '未读取',
              noSource: '没找到本地 Cookies',
              noExpires: '未知',
              cookieTail: 'MUSIC_U 尾号 ',
              pathTitle: '客户端路径',
              pathPh: '留空按默认位置（Program Files\\Netease\\CloudMusic）',
              pathSave: '保存并重找',
              pathNote: '客户端没开时，她会用这个路径自己启动它。',
              pathFound: '已找到',
              pathMiss: '没找到；把 cloudmusic.exe 的完整路径填进去再保存',
              savedFail: '没保存上',
              read: '读取并保存',
              reading: '正在读本地 Cookies…',
              verify: '查会员时间',
              verifying: '正在查会员时间…',
              verifyDone: '会员时间已更新',
              clear: '清除已保存凭据',
              cleared: '已清掉 session 文件和内存里的 MUSIC_U（网易云本地 Cookies 没动）',
              guide: '4.0.39（用户口径）：只点一下「网页登录」——它会开一个独立浏览器窗口（Edge/Chrome，独立 profile，不碰你日常浏览器），你在里面扫码 / 手机号 / 密码登录都行；登录一完成就自动把 MUSIC_U 读出来存进 data\\netease-session.json，不用再点第二个按钮。客户端登录着的话，「读取并保存」那条老路也还能用。',
              ok: '已读取并保存，账号可用',
              fail: '读取失败',
              sourceWeb: '网页登录（netease-profile）',
              sourceSession: '已保存（netease-session.json）',
              loginTitle: '需要登录网易云',
              loginText: '没有可用的 MUSIC_U。点一下「网页登录」就把窗口开了，自己在里面登录（方式随意），登录完自动读取并保存；也可以打开客户端登录后点「读取并保存」。',
              openClient: '打开网易云客户端',
              opening: '正在打开…',
              loginRead: '我已登录，读取',
              loginNoClient: '没找到客户端路径，先在这张卡上面填 cloudmusic.exe',
              webLogin: '网页登录（自动读取）',
              webOpening: '正在打开浏览器…',
              webReading: '窗口已开，等你在里面登录（登录完自动读取）…',
              webTimeout: '等了 3 分钟还没读到登录态：在窗口里登录（或重新登录）后再点一次这个按钮',
              webRead: '已登录，读取凭据',
              webNote: '已打开网易云网页：在窗口里扫码 / 手机号 / 密码都行，登录完自动读取。',
              vip: '会员到期',
              vipHint: '点一下重新查会员（续费后不用重新登录）',
              vipQuery: '正在查…',
              vipUnknown: '还没查到',
              vipNoLogin: '未登录',
              vipNone: '不是会员',
              vipRow: '会员到期',
              vipNoLoginShort: '未登录',
              /* 4.0.21（用户口径）：这张卡里的音质选择已删除，音质统一在「播放器卡」那一个下拉里选
                 （那条下拉按当前音源写 neteaseTier / kugouTier / qqTier，跟这里以前写的字段是同一个）。 */
              foot: 'MUSIC_U 明文保存在 data\\netease-session.json，会跟 data 目录一起备份；别把配置或备份发给别人。',
              loading: '正在读本地状态…',
            }
            : {
              title: 'NetEase account',
              en: 'NetEase',
              account: 'Account',
              cookie: 'Credential',
              source: 'Local data',
              expires: 'Expires',
              at: 'Last read',
              noAccount: 'not read',
              accountSaved: 'saved (not verified)',
              noCookie: 'not read',
              noSource: 'no local Cookies',
              noExpires: 'unknown',
              cookieTail: 'MUSIC_U tail ',
              pathTitle: 'Client path',
              pathPh: 'Empty = default (Program Files\\Netease\\CloudMusic)',
              pathSave: 'Save & find again',
              pathNote: 'Used to launch the client when it is closed.',
              pathFound: 'found',
              pathMiss: 'not found; paste the full cloudmusic.exe path and save',
              savedFail: 'not saved',
              read: 'Read & save',
              reading: 'Reading local Cookies…',
              verify: 'Check membership',
              verifying: 'Checking membership…',
              verifyDone: 'Membership updated',
              clear: 'Clear saved',
              cleared: 'Removed the session file and in-memory MUSIC_U; local Cookies untouched',
              guide: '4.0.39: one click only — "Sign in on web (auto-read)" opens a separate browser window (Edge/Chrome, own profile, your daily browser is untouched). Sign in there however you like (QR / phone / password); as soon as you are signed in, MUSIC_U is read and saved into data\\netease-session.json automatically — no second button. The old local-client path still works as a fallback.',
              ok: 'Read, saved and verified',
              fail: 'Read failed',
              sourceWeb: 'web sign-in (netease-profile)',
              sourceSession: 'saved (netease-session.json)',
              loginTitle: 'NetEase sign-in needed',
              loginText: 'No usable MUSIC_U. One click on "Sign in on web (auto-read)" opens the window; sign in there (any method) and it reads+saves automatically; or open the client, sign in and click "Read & save".',
              openClient: 'Open NetEase client',
              opening: 'Opening…',
              loginRead: 'I signed in, read now',
              loginNoClient: 'Client exe not found; fill it in on this card first',
              webLogin: 'Sign in on web (auto-read)',
              webOpening: 'Opening browser…',
              webReading: 'Window is open — waiting for your sign-in (auto-read when done)…',
              webTimeout: 'No sign-in detected after 3 minutes: sign in (or re-sign in) in the window, then click this button again',
              webRead: 'I signed in, read now',
              webNote: 'The NetEase page is open: sign in by QR / phone / password, it reads automatically after that.',
              vip: 'VIP ends',
              vipHint: 'Click to re-check VIP (no need to sign in again after renewal)',
              vipQuery: 'checking…',
              vipUnknown: 'not checked yet',
              vipNoLogin: 'signed out',
              vipNone: 'not a VIP',
              vipRow: 'VIP ends',
              vipNoLoginShort: 'signed out',
              /* 4.0.21（用户口径）：音质选择从这张卡里删掉 —— 跟「播放器卡」那个三条源共用的
                 音质下拉写的是同一个 `neteaseTier`，属于同一条链路的两个入口。 */
              foot: 'MUSIC_U is stored as plaintext in data\\netease-session.json and will be included in data backups. Do not send configs or backups to others.',
              loading: 'Reading local state…',
            };

          const opts = { title: n.title, en: n.en, desc: '', defaultOpen: true };
          const c = typeof ui.foldSheet === 'function'
            ? ui.foldSheet.call(ui, 'set-netease', opts)
            : ui.sheet(opts);

          const rows = el('div', 'np-kg-rows');
          const acts = el('div', 'np-model-acts');
          const guide = el('p', 'np-muted', n.guide);
          const status = el('p', 'np-model-status');
          const loginBox = el('div', 'np-netease-login');
          const loginTitle = el('div', 'np-netease-login-title', n.loginTitle);
          const loginText = el('p', 'np-netease-login-text', n.loginText);
          const loginActs = el('div', 'np-netease-login-acts');
          loginBox.append(loginTitle, loginText, loginActs);
          loginBox.hidden = true;

          /* 4.0.37（用户口径）：网易云客户端路径也放在账号卡里（原来在「听歌设置」那张卡）。 */
          const pathLabel = el('div', 'np-kg-label', n.pathTitle);
          const pathRow = el('div', 'np-dl-row');
          const pathInput = doc.createElement('input');
          pathInput.type = 'text';
          pathInput.className = 'np-dl-input';
          pathInput.spellcheck = false;
          pathInput.placeholder = n.pathPh;
          const pathBtn = ui.button(n.pathSave, { size: 'sm', onClick: () => void savePath() });
          pathRow.append(pathInput, pathBtn);
          const pathNote = el('p', 'np-muted np-kg-note', n.pathNote);

          const foot = el('p', 'np-muted np-model-foot', n.foot);

          let snap = null;
          let note = null;
          let busy = false;
          let vip = null;
          let vipBusy = false;
          let loginPoll = null;

          const readBtn = ui.button(n.read, { size: 'sm', variant: 'primary', onClick: () => void readLocal() });
          const verifyBtn = ui.button(n.verify, { size: 'sm', variant: 'plain', onClick: () => void verify() });
          const clearBtn = ui.button(n.clear, { size: 'sm', variant: 'plain', onClick: () => void clearMem() });
          /* 4.0.39（用户口径）：网页登录和「读取凭据」合成一步 —— 只有一个按钮，
             点下去开窗口，登录一完成自动读取并保存。 */
          const webBtn = ui.button(n.webLogin, { size: 'sm', variant: 'primary', onClick: () => void webLogin() });
          const openBtn = ui.button(n.openClient, { size: 'sm', variant: 'primary', onClick: () => void openClient() });
          const loginReadBtn = ui.button(n.loginRead, { size: 'sm', variant: 'plain', onClick: () => void readLocal() });
          acts.append(webBtn, readBtn, verifyBtn, clearBtn);
          loginActs.append(openBtn, loginReadBtn);
          guide.hidden = true;

          c.body.append(loginBox, rows, acts, guide, status, pathLabel, pathRow, pathNote, foot);

          /* 4.0.37：保存客户端的 exe / 目录，然后重走一次读本地状态。 */
          async function savePath() {
            pathBtn.disabled = true;
            try {
              const r = await call('set', { key: 'clientExe', value: String(pathInput.value || '').trim() });
              if (!r || r.ok !== true) throw new Error((r && r.error) || n.savedFail);
              await reload();
            } catch (e) {
              pathNote.textContent = e instanceof Error ? e.message : String(e);
              pathNote.className = 'np-muted np-kg-note bad';
            } finally {
              pathBtn.disabled = false;
            }
          }

          function paintNote() {
            const text = note ? note.text : (snap && snap.error ? snap.error : '');
            status.textContent = text || '';
            status.className = 'np-model-status' + ((note && note.bad) || (snap && snap.error) ? ' bad' : '');
          }

          function addRow(label, value) {
            const row = el('div', 'np-kg-row');
            row.append(el('span', 'np-kg-k', label), el('span', 'np-kg-v', value));
            rows.append(row);
          }

          function fmtTime(v) {
            if (!v) return n.noAccount;
            const d = new Date(v);
            return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleString();
          }

          /* ---------- 3.0.2：会员到期（对齐酷狗那一行） ----------
             weapi 问 /api/music-vip-membership/front/vip/info，拿 associator.expireTime。
             本机时区显示；剩几天按「还能用几天」算，到期当天说「今天最后一天」。 */
          function vipEnd(v) {
            if (!v || !v.expireAt) return null;
            const t = Date.parse(v.expireAt);
            if (!t) return null;
            const d = new Date(t);
            const q = (x) => String(x).padStart(2, '0');
            const iso = `${d.getFullYear()}-${q(d.getMonth() + 1)}-${q(d.getDate())} ${q(d.getHours())}:${q(d.getMinutes())}`;
            return { t, iso, left: Math.floor((t - Date.now()) / 86400000) };
          }

          function vipShort() {
            if (!snap) return zh ? '正在读…' : 'loading…';
            if (!snap.ready) return n.vipNoLogin;
            if (vipBusy) return n.vipQuery;
            if (!vip) return n.vipUnknown;
            if (vip.ok === false) return vip.error || n.vipUnknown;
            /* 4.0.29（用户口径）：有效写「登录有效（几点验过）」，被判失效写「登录已失效」 */
            const hm = (t) => { const d = new Date(t); const q = (x) => String(x).padStart(2, '0'); return `${q(d.getMonth() + 1)}-${q(d.getDate())} ${q(d.getHours())}:${q(d.getMinutes())}`; };
            const lost = snap.loginLost
              ? (zh ? ' · 登录已失效' : ' · login expired')
              : snap.loginOkAt
                ? (zh ? ` · 登录有效（${hm(snap.loginOkAt)} 验过）` : ` · login ok (${hm(snap.loginOkAt)})`)
                : (zh ? ' · 登录待验证' : ' · login unverified');
            const g = vipEnd(vip);
            if (!g) return (vip.vip ? n.vipUnknown : n.vipNone) + lost;
            const shown = g.iso.slice(5, 16);
            if (g.left < 0) return (zh ? `会员已过期（${g.iso.slice(0, 10)}）` : `expired (${g.iso.slice(0, 10)})`) + lost;
            if (g.left === 0) return (zh ? `会员 ${shown} 到期 · 今天最后一天` : `ends ${shown} · last day`) + lost;
            return (zh ? `会员 ${shown} 到期 · 剩 ${g.left} 天` : `ends ${shown} · ${g.left} d left`) + lost;
          }

          function paintVipNote() {
            if (!c.note) return;
            c.note.textContent = vipShort();
          }

          async function vipQuery(force) {
            if (vipBusy) return;
            vipBusy = true;
            paint();
            try {
              const r = await call('neteaseVip', force ? { force: true } : undefined);
              if (r && (r.ok || r.error)) vip = r;
            } catch (e) {
              vip = { ok: false, error: e instanceof Error ? e.message : String(e) };
            } finally {
              vipBusy = false;
              paint();
            }
          }

          function paint() {
            rows.replaceChildren();
            if (!snap) {
              loginBox.hidden = true;
              addRow(n.account, n.loading);
              return;
            }
            const acct = snap.account || null;
            const vip = acct && Number(acct.vipType) > 0 ? (zh ? ' · 会员' : ' · VIP') : '';
            const acctText = acct && acct.nickname
              ? `${acct.nickname}${vip}`
              : (snap.saved ? n.accountSaved : n.noAccount);
            addRow(n.account, acctText);
            {
              const val = vipBusy ? n.vipQuery : vipShort();
              const row = el('div', 'np-kg-row np-kg-vip');
              const v = el('span', 'np-kg-v', val);
              const g = vipEnd(vip);
              if (!vipBusy && g && g.left < 0) v.classList.add('bad');
              row.title = n.vipHint;
              row.style.cursor = 'pointer';
              row.addEventListener('click', () => { void vipQuery(true); });
              row.append(el('span', 'np-kg-k', n.vipRow), v);
              rows.append(row);
            }
            addRow(n.cookie, snap.cookieSet ? `${n.cookieTail}${snap.cookieTail}` : n.noCookie);
            const src = snap.source === 'web'
              ? n.sourceWeb
              : (snap.source === 'session'
                ? n.sourceSession
                : (snap.profile ? String(snap.profile).split('\\').slice(-2).join('\\') : n.noSource));
            addRow(n.source, src);
            addRow(n.expires, snap.expiresAt ? fmtTime(snap.expiresAt) : n.noExpires);
            addRow(n.at, snap.at ? fmtTime(snap.at) : n.noAccount);
            loginBox.hidden = !snap.needLogin;
            openBtn.disabled = !snap.clientFound;
            if (snap.needLogin && snap.clientFound === false) {
              loginText.textContent = `${n.loginText} ${n.loginNoClient}`;
            } else {
              loginText.textContent = n.loginText;
            }
            if (document.activeElement !== pathInput) pathInput.value = snap.clientManual || '';
            pathNote.textContent = snap.clientFound
              ? `${n.pathFound}：${snap.clientPath || ''}`
              : n.pathMiss;
            pathNote.className = 'np-muted np-kg-note' + (snap.clientFound ? '' : ' bad');
            paintNote();
            paintVipNote();
          }

          function setNote(text, bad) {
            note = { text, bad: Boolean(bad) };
            paintNote();
          }

          function stopLoginPoll() {
            if (loginPoll) {
              clearInterval(loginPoll);
              loginPoll = null;
            }
          }

          function startLoginPoll(task = readLocal) {
            stopLoginPoll();
            let tries = 0;
            loginPoll = setInterval(() => {
              tries += 1;
              if (tries > 8 || !snap || !snap.needLogin) {
                stopLoginPoll();
                return;
              }
              void task({ quiet: true });
            }, 5000);
          }

          async function reload() {
            try {
              snap = await call('neteaseSnapshot');
              /* 4.0.29（用户口径）：打开卡不刷新 —— 只读现有的登录态和会员到期缓存，
                 真验活 / 刷新会员都只在「登录」时才做。 */
              if (snap && snap.vip) vip = snap.vip;
              paint();
            } catch (e) {
              setNote(e instanceof Error ? e.message : String(e), true);
            }
          }

          /* ---------- 4.0.39：网页登录 + 读取凭据 一步到位 ----------
             点一下：开窗口 → 每 3 秒试着从窗口里读一次 MUSIC_U（最多 3 分钟）→
             读到并验过账号就自动存 session、刷新会员；读不到就给超时提示。 */
          async function webLogin() {
            webBtn.disabled = true;
            setNote(n.webOpening, false);
            try {
              const r = await call('neteaseOpenWeb');
              if (!r || !r.ok) {
                setNote((r && r.error) || n.webOpening, true);
                guide.hidden = false;
                return;
              }
              setNote(n.webReading, false);
              stopLoginPoll();
              let tries = 0;
              let done = false;
              loginPoll = setInterval(() => {
                void (async () => {
                  if (done) return;
                  tries += 1;
                  if (tries > 60) {
                    stopLoginPoll();
                    setNote(n.webTimeout, true);
                    guide.hidden = false;
                    return;
                  }
                  const got = await readWeb({ quiet: true });
                  if (got) { done = true; stopLoginPoll(); }
                })();
              }, 3000);
            } catch (e) {
              setNote(e instanceof Error ? e.message : String(e), true);
            } finally {
              webBtn.disabled = false;
            }
          }

          async function readWeb(opts = {}) {
            if (busy) return false;
            busy = true;
            webBtn.disabled = true;
            if (!opts.quiet) setNote(n.reading, false);
            let got = false;
            try {
              const r = await call('neteaseWebFetch');
              snap = r || snap;
              if (r && r.ok) {
                got = true;
                stopLoginPoll();
                setNote(n.ok, false);
                void vipQuery(true);
              } else if (!opts.quiet) {
                setNote((r && r.error) || n.fail, true);
                guide.hidden = false;
              }
              paint();
            } catch (e) {
              if (!opts.quiet) setNote(e instanceof Error ? e.message : String(e), true);
            } finally {
              busy = false;
              webBtn.disabled = false;
            }
            return got;
          }

          async function readLocal(opts = {}) {
            if (busy) return;
            busy = true;
            readBtn.disabled = true;
            loginReadBtn.disabled = true;
            if (!opts.quiet) setNote(n.reading, false);
            try {
              const r = await call('neteaseFetch');
              snap = r || snap;
              if (r && r.ok) {
                stopLoginPoll();
                setNote(n.ok, false);
              } else {
                if (!opts.quiet) setNote((r && r.error) || n.fail, true);
                guide.hidden = false;
              }
              paint();
            } catch (e) {
              if (!opts.quiet) setNote(e instanceof Error ? e.message : String(e), true);
            } finally {
              busy = false;
              readBtn.disabled = false;
              loginReadBtn.disabled = false;
            }
          }

          async function openClient() {
            openBtn.disabled = true;
            setNote(n.opening, false);
            try {
              const r = await call('neteaseLogin');
              if (r && r.ok) {
                setNote(zh ? '已打开客户端；登录后会自动再读一次' : 'Client opened; it will retry after you sign in', false);
                startLoginPoll();
              } else {
                setNote((r && r.error) || n.loginNoClient, true);
                guide.hidden = false;
              }
            } catch (e) {
              setNote(e instanceof Error ? e.message : String(e), true);
            } finally {
              openBtn.disabled = !(snap && snap.clientFound);
            }
          }

          /* 4.0.29（用户口径）：这个按钮改成「手动查会员时间」（网易云会员接口，网页取数）；
             查询被判登录失效就提示请先登录。 */
          async function verify() {
            if (busy) return;
            busy = true;
            verifyBtn.disabled = true;
            setNote(n.verifying, false);
            try {
              const r = await call('neteaseVip', { force: true });
              if (r && r.ok) {
                vip = r;
                setNote(n.verifyDone, false);
                paint();
                paintVipNote();
              } else {
                const err = String((r && r.error) || n.fail);
                const loginish = /登录|MUSIC_U|301|cookie/i.test(err);
                setNote(loginish ? `${zh ? '登录已失效，请先登录' : 'Login expired, sign in first'} —— ${err}` : err, true);
              }
            } catch (e) {
              setNote(e instanceof Error ? e.message : String(e), true);
            } finally {
              busy = false;
              verifyBtn.disabled = false;
            }
          }

          async function clearMem() {
            stopLoginPoll();
            try {
              const r = await call('neteaseClear');
              snap = r || snap;
              setNote(n.cleared, false);
              paint();
            } catch (e) {
              setNote(e instanceof Error ? e.message : String(e), true);
            }
          }

          cardPainters.push(paint);
          void reload();
          return c;
        }

        /* ---------- 0.1.36（用户口径）：播放器卡 ----------
           放在「模型来源」下面、「酷狗账号」上面。两件事拼一张卡：
             · 挑播放器 —— 歌从哪来（网易云 / 酷狗）× 谁来放（客户端 / MPV），四选一；
             · 挑榜单  —— 「从哪几个榜里挑歌」从设置页的接力点歌卡整块搬过来，
                          读写同一个 chainCharts，两处不会各存一份。
           选定播放器后，跟它无关的卡整块变灰（.np-dim：压暗 + 不吃点击），
           规则由后端 playerSnapshot().dim 给，前端不自己猜。 */
        let kugouCardRef = null;
        let neteaseCardRef = null;

        function buildPlayerCard() {
          const p = zh
            ? {
              title: '播放器',
              en: 'player & charts',
              pick: '用哪一条链路播',
              chartsTitle: '从哪几个榜里挑歌',
              chartsDesc: '接力递出的下一首、以及「今天听什么」里的候选，都从勾的这几个榜里挑。点右边按钮展开：七组一共 65 个榜，可以勾多个，最多 8 个；一个都不勾按默认两个榜算。',
              none: '一个都没勾（按默认两个榜） ›',
              picked: (n, head, more) => `已选 ${n} 个 · ${head}${more ? ' 等' : ''} ›`,
              saving: '正在保存…',
              saved: '已保存，立刻生效',
              max: (n) => `最多勾 ${n} 个榜，再多算推荐就慢得没法用了。`,
              keep: '至少要留一个榜 —— 全不勾就按默认两个榜算。',
              chartNote: '',
              /* 4.0.27（用户口径 2026-12-12）：歌单选择下面加「全部向量化」。 */
              vecTitle: '歌单向量',
              vecBtn: '全部向量化',
              vecAuto: '以后每轮拉榜完自动补全部',
              vecRunning: (done, total) => `正在补向量 ${done}/${total}…`,
              vecDone: (n, mb, ms) => `已向量 ${n} 条 · 库 ${mb} MB · 上次用时 ${Math.round(ms / 1000)} 秒`,
              vecErr: (e) => `上次没跑完：${e}`,
              vecNote: '默认只给勾选的那几个榜新增的歌补向量（几秒钟）。点「全部向量化」会把盘上三源所有榜（约 8000 首）一次补齐，在本机后台跑（约 1–2 分钟），这期间页面不会卡；补完以后每轮拉榜自动补差额。',
              vecAutoOnMsg: '以后每轮拉榜完自动补全部向量',
              vecAutoOffMsg: '已关掉自动补，回到默认（只补勾选榜新增）',
              dimKugou: '当前选的不是酷狗，下面那张「酷狗账号」用不到，已变灰。',
              dimNetease: '当前选的不是网易云，下面那张「网易云账号」用不到，已变灰。',
              listTitle: 'MPV 播放列表',
              listNote: '这只是 MPV 后台的队列，不影响客户端播放。永久保留：点新歌只往队尾加；固定上限：超过这个数就删最早的；每次清空：每次从新点的第一首开始。',
              listLimit: '上限',
              listUnit: '首',
              keepAliveTitle: 'MPV 不随宿主退出（常驻）',
              keepAliveNote: '勾上：第一次点歌拉起 MPV 后就一直留着，关掉豆包/重启宿主都不会打断播放，下次直接接着用。去掉：宿主一停就把 MPV 一起收掉。MPV 与宿主目录早已脱钩，常驻也不会锁升级要用的文件。',
              tierTitle: '音质（MPV·网易云 / MPV·酷狗 / MPV·QQ音乐）',
              tierNote: '选中即保存，下一次取链就按这一档；拿不到就自动降一档。客户端那条不处理音质。',
              loading: '正在读配置…',
              /* 3.0.3（用户口径）：MPV 的下载从「酷狗账号」卡搬到这张卡 ——
                 MPV 是 MPV·网易云 / MPV·酷狗 / MPV·QQ 三档共用的一个 exe，
                 挂在酷狗卡里会让人以为只服务酷狗。 */
              mpvTitle: 'MPV 播放器（三档 MPV 共用）',
              dlMpv: '下载 MPV',
              dlAgain: '重新下载',
              mpvFound: '已找到',
              mpvMissing: '未找到',
              mpvLoading: '正在查本机有没有 mpv…',
              mpvAuto: '未找到，已自动开始下载',
              /* 3.0.6（用户口径）：此刻页「下载」存到哪个文件夹 —— 默认 D:\陪听MP3。 */
              dlTitle: 'MP3 下载目录',
              dlNote: (d) => `默认 ${d}。直接手输路径，点「确认」生效，下一首就存到这里。`,
              dlOk: '确认',
              dlSaved: '已保存，下一首就存到这里',
              dlBad: '要填绝对路径，例如 D:\\陪听MP3',
              /* 4.0.43（用户口径 2026-12-26）：响度归一开关 —— 放在 MPV 那一行（重新下载）后面。
                 只对 MPV 四档显示：客户端那两档的音频不经过 mpv，插不进去。 */
              loudTitle: '播放时统一音量（响度均衡）',
              loudBox: '统一音量',
              loudNote: '自动测不同音源的响度差、平滑补增益（EBU R128，目标 −16 LUFS，真峰值 −1.5 dB 限幅），减少切歌时忽大忽小。只对 MPV 四档生效：实测原声两首差 4.8~11.2 dB，开了以后 0.03~0.9 dB。',
            }
            : {
              title: 'Player',
              en: 'player & charts',
              pick: 'Which chain to use',
              chartsTitle: 'Charts to pick from',
              chartsDesc: 'The next song chained over and the candidates in the daily card are picked from the charts you tick here. 65 charts in seven groups, up to 8.',
              none: 'none (defaults) ›',
              picked: (n, head, more) => `${n} selected · ${head}${more ? ' …' : ''} ›`,
              saving: 'Saving…',
              saved: 'Saved, takes effect now',
              max: (n) => `Up to ${n} charts.`,
              keep: 'Keep at least one chart.',
              vecTitle: 'Song vectors',
              vecBtn: 'Vectorize all',
              vecAuto: 'Auto-fill all after every chart sync',
              vecAutoOnMsg: 'Auto-fill all after each chart sync',
              vecAutoOffMsg: 'Auto-fill off — back to only the ticked charts',
              vecRunning: (done, total) => `Embedding ${done}/${total}…`,
              vecDone: (n, mb, ms) => `${n} songs · ${mb} MB · last run ${Math.round(ms / 1000)}s`,
              vecErr: (e) => `Last run failed: ${e}`,
              vecNote: 'By default only the new songs of the ticked charts are embedded. "Vectorize all" embeds every song on disk (about 8000), in the background on this machine (1–2 min), without freezing the page; afterwards each chart sync tops up the rest.',
              dimKugou: 'Not using Kugou, so the Kugou card below is dimmed.',
              dimNetease: 'Not using NetEase, so the NetEase card below is dimmed.',
              listTitle: 'MPV playlist',
              listNote: 'Only the headless MPV queue. Keep forever appends new songs; fixed limit removes the oldest when over; clear each time starts a fresh queue.',
              listLimit: 'Limit',
              listUnit: 'songs',
              keepAliveTitle: 'Keep MPV running after the host quits',
              keepAliveNote: 'Checked: once MPV is started it stays alive — quitting Doubao or restarting the host will not interrupt playback, and the next launch just reattaches. Unchecked: MPV is shut down together with the host. MPV is already detached from the host folder, so keeping it alive will not block upgrades.',
              tierTitle: 'Quality (MPV · NetEase / Kugou / QQ)',
              tierNote: 'Saved as soon as you pick; the next link uses this tier, falling back one step if unavailable.',
              loading: 'Reading config…',
              mpvTitle: 'MPV player (shared by all MPV backends)',
              dlMpv: 'Download MPV',
              dlAgain: 'Download again',
              mpvFound: 'found',
              mpvMissing: 'not found',
              mpvLoading: 'Checking for mpv…',
              mpvAuto: 'not found — auto download started',
              dlTitle: 'MP3 download folder',
              dlNote: (d) => `Default ${d}. Type the path and press "Confirm"; the next download goes here.`,
              dlOk: 'Confirm',
              dlSaved: 'Saved — the next download goes here',
              dlBad: 'Use an absolute path such as D:\\陪听MP3',
              loudTitle: 'Normalize playback volume',
              loudBox: 'Normalize volume',
              loudNote: 'Measures the loudness gap between sources and applies smooth gain (EBU R128, −16 LUFS target, −1.5 dBTP limiter) so switching songs no longer jumps in volume. MPV backends only: the original gap was 4.8–11.2 dB, after enabling 0.03–0.9 dB.',
            };

          const c = typeof ui.foldSheet === 'function'
            ? ui.foldSheet.call(ui, 'set-player', { title: p.title, en: p.en, desc: '', defaultOpen: true })
            : ui.sheet({ title: p.title, en: p.en, desc: '', defaultOpen: true });

          const selLabel = el('div', 'np-kg-label', p.pick);
          /* 下拉要等快照回来才知道有哪几项，所以先放个空壳，第一次画的时候才真建 ——
             这样也不用假设宿主 ui.select 返回的是 <select> 还是包了一层。 */
          const selHost = el('div', 'np-pl-sel');
          let sel = null;
          const descLine = el('p', 'np-muted np-kg-note', '');
          /* ---------- 3.0.3：MPV 一行 + 进度条（从酷狗卡挪过来） ----------
             位置就在「用哪一条链路播」下面：选完 MPV·网易云 / MPV·酷狗 / MPV·QQ，
             下一眼就能看到本机有没有 mpv.exe、要不要下载。
             下载跑在后端一个 job 里，这里 0.9 秒读一次进度（只 stat 文件，很轻）。 */
          const mpvTitle = el('div', 'np-kg-label', p.mpvTitle);
          const mpvRow = el('div', 'np-kg-mpv');
          const mpvText = el('span', 'np-kg-v', '');
          const mpvBtn = ui.button(p.dlMpv, { size: 'sm', onClick: () => void dlMpv() });
          mpvRow.append(mpvText, mpvBtn);
          const barWrap = el('div', 'np-kg-bar');
          const barFill = el('i', 'np-kg-bar-i');
          barWrap.append(barFill);
          barWrap.hidden = true;
          const mpvNote = el('p', 'np-muted np-kg-note', '');
          /* ---------- 4.0.43（用户口径 2026-12-26）：响度归一 ----------
             位置：紧跟 MPV 那一行（三档 MPV 共用 + 重新下载）后面，只有 MPV 四档才显示。
             开关一改就存配置，后端把 `af` 属性发进正在跑的那只 mpv，当场生效。 */
          const loudLabel = el('div', 'np-kg-label', p.loudTitle);
          const loudRow = el('div', 'np-list-row');
          const loudBox = ui.checkbox(p.loudBox, { checked: false, onChange: (v) => void saveLoudNorm(v) });
          loudRow.append(loudBox.el);
          const loudNote = el('p', 'np-muted np-kg-note', p.loudNote);
          loudLabel.hidden = true;
          loudRow.hidden = true;
          loudNote.hidden = true;
          /* ---------- 3.0.6（用户口径）：MP3 下载目录 ----------
             3.0.8 改：不再弹系统文件夹对话框（会闪黑窗、还容易弹到窗口后面）。
             就是一行输入框 + 一颗「确认」：手输路径，点确认才保存；
             输入框回车等于点确认。 */
          const dlLabel = el('div', 'np-kg-label', p.dlTitle);
          const dlRow = el('div', 'np-dl-row');
          const dlInput = doc.createElement('input');
          dlInput.type = 'text';
          dlInput.className = 'np-dl-input';
          dlInput.spellcheck = false;
          const dlOkBtn = ui.button(p.dlOk, { size: 'sm', onClick: () => { void saveDlDir(dlInput.value); } });
          dlRow.append(dlInput, dlOkBtn);
          const dlNote = el('p', 'np-muted np-kg-note', '');
          /* 0.2.20：MPV 播放列表保留策略 —— 只在 MPV 后端显示。 */
          const listLabel = el('div', 'np-kg-label', p.listTitle);
          const listRow = el('div', 'np-list-row');
          const listModeHost = el('div', 'np-pl-sel');
          const listLimitWrap = el('div', 'np-list-limit');
          const listLimitInput = doc.createElement('input');
          listLimitInput.type = 'number';
          listLimitInput.min = '1';
          listLimitInput.max = '500';
          listLimitInput.step = '1';
          listLimitInput.className = 'np-list-num';
          listLimitWrap.append(
            el('span', 'np-ctl-k', p.listLimit),
            listLimitInput,
            el('span', 'np-ctl-k', p.listUnit),
          );
          listRow.append(listModeHost, listLimitWrap);
          const listNote = el('p', 'np-muted np-kg-note', p.listNote);
          listLabel.hidden = true;
          listRow.hidden = true;
          listNote.hidden = true;
          /* 3.0.20（用户口径）：MPV 常驻开关 —— 勾上不随宿主退出，去掉就随宿主收掉。 */
          const keepLabel = el('div', 'np-kg-label', p.keepAliveTitle);
          const keepRow = el('div', 'np-list-row');
          const keepBox = ui.checkbox(zh ? '不随宿主退出' : 'Keep running', {
            checked: true,
            onChange: (v) => void saveKeepAlive(v),
          });
          keepRow.append(keepBox.el);
          const keepNote = el('p', 'np-muted np-kg-note', p.keepAliveNote);
          keepLabel.hidden = true;
          keepRow.hidden = true;
          keepNote.hidden = true;
          /* 音质下拉**只对三档 MPV 露出来**（客户端那两档整行不显示，不是灰掉）。
             4.0.21（用户口径）：这是全项目**唯一**的音质入口 —— 「网易云账号」卡里那个
             已删掉，因为它跟这里写的是同一个 `neteaseTier`（酷狗/QQ 分别是 kugouTier/qqTier）。 */
          const tierLabel = el('div', 'np-kg-label', p.tierTitle);
          const tierHost = el('div', 'np-pl-sel');
          const tierNote = el('p', 'np-muted np-kg-note', p.tierNote);
          tierLabel.hidden = true;
          tierHost.hidden = true;
          tierNote.hidden = true;
          const chartLabel = el('div', 'np-kg-label', p.chartsTitle);
          const chartNote = el('p', 'np-muted np-kg-note', p.chartsDesc);
          const chartWrap = el('div', 'np-multi');
          const chartBtn = el('button', 'np-btn np-multi-btn');
          chartBtn.type = 'button';
          chartBtn.textContent = p.none;
          const chartPanel = el('div', 'np-multi-panel');
          chartPanel.hidden = true;
          /* 4.0.27（用户口径 2026-12-12）：歌单选择下面那一行 —— 全部向量化按钮 + 自动补开关 + 状态。 */
          const vecLabel = el('div', 'np-kg-label', p.vecTitle);
          const vecBtn = el('button', 'np-btn np-btn-sm', p.vecBtn);
          vecBtn.type = 'button';
          const vecBox = ui.checkbox(p.vecAuto, { checked: false, onChange: (v) => void saveVecAuto(v) });
          const vecStat = el('span', 'np-muted np-vec-stat', '');
          const vecRow = el('div', 'np-list-row');
          vecRow.append(vecBtn, vecBox.el, vecStat);
          const vecNote = el('p', 'np-muted np-kg-note', p.vecNote);
          const plNote = el('p', 'np-model-status');
          chartWrap.append(chartBtn);
          c.body.append(selLabel, selHost, descLine, mpvTitle, mpvRow, barWrap, mpvNote, loudLabel, loudRow, loudNote, dlLabel, dlRow, dlNote, listLabel, listRow, listNote, keepLabel, keepRow, keepNote, tierLabel, tierHost, tierNote, chartLabel, chartWrap, chartPanel, chartNote, vecLabel, vecRow, vecNote, plNote);

          let pData = null;
          let chartGroups = [];
          let chartMax = 8;
          let boxes = [];
          let groupsBuilt = false;
          let groupsSource = '';
          let plBusy = false;

          const readIds = () => (pData && Array.isArray(pData.charts.ids) ? pData.charts.ids.slice() : []);
          const labelOf = (id) => {
            for (const g of chartGroups) {
              const hit = (g.items || []).find((x) => x.value === id);
              if (hit) return hit.label;
            }
            return '';
          };
          const setChartBtn = (ids) => {
            if (!ids.length) { chartBtn.textContent = p.none; return; }
            const names = ids.map(labelOf).filter(Boolean);
            chartBtn.textContent = p.picked(ids.length, names.slice(0, 2).join('、'), names.length > 2);
          };
          const syncBoxes = (ids) => { for (const b of boxes) b.setChecked(ids.includes(b.value)); };
          const paintPlNote = () => {
            plNote.textContent = plNote.dimText || '';
            plNote.className = 'np-model-status' + (plNote.bad ? ' bad' : '');
          };
          const setNote = (text, bad) => { plNote.dimText = text || ''; plNote.bad = bad === true; paintPlNote(); };

          function buildGroups() {
            if (groupsBuilt) return;
            groupsBuilt = true;
            for (const g of chartGroups) {
              chartPanel.append(el('div', 'np-multi-g', g.label));
              for (const one of g.items || []) {
                const box = ui.checkbox(one.label, { checked: false, onChange: (on) => void toggleChart(one.value, on, box) });
                const row = el('div', 'np-multi-item');
                row.append(box.el);
                chartPanel.append(row);
                boxes.push({ value: one.value, setChecked: (v) => box.setChecked(v) });
              }
            }
          }

          async function toggleChart(id, on, box) {
            const ids = readIds();
            let next;
            if (on) {
              if (ids.includes(id)) return;
              if (ids.length >= chartMax) { setNote(p.max(chartMax), true); box.setChecked(false); return; }
              next = [...ids, id];
            } else {
              next = ids.filter((x) => x !== id);
              if (!next.length) { setNote(p.keep, true); box.setChecked(true); return; }
            }
            if (plBusy) return;
            plBusy = true;
            setNote(p.saving);
            try {
              pData = toPlayer(await call('playerCharts', { ids: next }));
              paintPlayer();
              setNote(p.saved);
            } catch (e) {
              setNote(e instanceof Error ? e.message : String(e), true);
              paintPlayer();
            } finally {
              plBusy = false;
            }
          }

          async function pickPlayer(v) {
            if (plBusy || !v || (pData && pData.backend === v)) return;
            plBusy = true;
            setNote(p.saving);
            try {
              pData = toPlayer(await call('playerSet', { backend: v }));
              paintPlayer();
              setNote(p.saved);
              void maybeAutoMpv(v);
            } catch (e) {
              setNote(e instanceof Error ? e.message : String(e), true);
            } finally {
              plBusy = false;
            }
          }

          async function pickTier(v) {
            if (plBusy || !v) return;
            plBusy = true;
            setNote(p.saving);
            try {
              pData = toPlayer(await call('playerSet', { tier: v }));
              paintPlayer();
              setNote(p.saved);
            } catch (e) {
              setNote(e instanceof Error ? e.message : String(e), true);
            } finally {
              plBusy = false;
            }
          }

          async function pickListMode(v) {
            if (plBusy || !v || (pData && pData.list && pData.list.mode === v)) return;
            plBusy = true;
            setNote(p.saving);
            try {
              pData = toPlayer(await call('playerSet', { listMode: v }));
              paintPlayer();
              setNote(p.saved);
            } catch (e) {
              setNote(e instanceof Error ? e.message : String(e), true);
            } finally {
              plBusy = false;
            }
          }

          async function saveKeepAlive(on) {
            if (plBusy) return;
            plBusy = true;
            setNote(p.saving);
            try {
              pData = toPlayer(await call('playerSet', { keepAlive: on === true }));
              paintPlayer();
              setNote(p.saved);
            } catch (e) {
              setNote(e instanceof Error ? e.message : String(e), true);
              if (pData) keepBox.setChecked(pData.keepAlive !== false);
            } finally {
              plBusy = false;
            }
          }

          /* 4.0.43：响度归一开关 —— 存配置 + 立刻把 af 发进正在跑的 mpv。 */
          async function saveLoudNorm(on) {
            if (plBusy) return;
            plBusy = true;
            setNote(p.saving);
            try {
              pData = toPlayer(await call('playerSet', { loudNorm: on === true }));
              paintPlayer();
              setNote(p.saved);
            } catch (e) {
              setNote(e instanceof Error ? e.message : String(e), true);
              if (pData) loudBox.setChecked(pData.loudNorm === true);
            } finally {
              plBusy = false;
            }
          }

          async function saveListLimit() {
            const n = Math.round(Number(listLimitInput.value));
            const list = (pData && pData.list) || {};
            const min = Number(list.min) || 1;
            const max = Number(list.max) || 500;
            if (!Number.isFinite(n)) {
              listLimitInput.value = String(list.limit || 20);
              return;
            }
            const clamped = Math.max(min, Math.min(max, n));
            listLimitInput.value = String(clamped);
            if (plBusy || clamped === Number(list.limit)) return;
            plBusy = true;
            setNote(p.saving);
            try {
              pData = toPlayer(await call('playerSet', { listLimit: clamped }));
              paintPlayer();
              setNote(p.saved);
            } catch (e) {
              setNote(e instanceof Error ? e.message : String(e), true);
            } finally {
              plBusy = false;
            }
          }

          listLimitInput.addEventListener('change', () => { void saveListLimit(); });

          /* ---------- 3.0.6：MP3 下载目录 ---------- */
          async function saveDlDir(v) {
            const raw = String(v || '').trim();
            if (plBusy) return;
            plBusy = true;
            setNote(p.saving);
            try {
              const r = await call('playerSet', { dlDir: raw });
              /* 路径不合法时后端返回 ok:false + 一句原因，别让它静默变成「已保存」 */
              if (r && r.ok === false) {
                const msg = String(r.error || p.dlBad);
                setNote(msg, true);
                toast(msg, 'bad');
                return;
              }
              pData = toPlayer(r);
              /* 后端会把路径归一（去多余分隔符/尾斜杠），把归一后的写回输入框，别让人以为没改成功 */
              dlInput.value = String((pData.dl && pData.dl.dir) || raw);
              paintPlayer();
              setNote(p.dlSaved);
            } catch (e) {
              setNote(e instanceof Error ? e.message : String(e), true);
            } finally {
              plBusy = false;
            }
          }
          dlInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); void saveDlDir(dlInput.value); }
          });

          let listSel = null;
          function paintList() {
            if (!pData) return;
            const show = Boolean(pData.needs && pData.needs.backend === 'mpv');
            const list = pData.list || {};
            listLabel.hidden = !show;
            listRow.hidden = !show;
            listNote.hidden = !show;
            keepLabel.hidden = !show;
            keepRow.hidden = !show;
            keepNote.hidden = !show;
            if (!show) return;
            keepBox.setChecked(pData.keepAlive !== false);
            const modes = Array.isArray(list.modes) && list.modes.length ? list.modes : [{ id: 'clear', label: '每次清空', labelEn: 'Clear each time' }];
            if (!listSel) {
              listSel = ui.select({
                cls: 'np-sel',
                options: modes.map((one) => ({ value: one.id, label: zh ? one.label : (one.labelEn || one.label) })),
                value: list.mode || 'clear',
                onChange: (v) => void pickListMode(v),
              });
              listModeHost.append(listSel);
            }
            if (listSel) listSel.value = list.mode || 'clear';
            listLimitWrap.hidden = String(list.mode || 'clear') !== 'limit';
            listLimitInput.value = String(Number(list.limit) || 20);
            listLimitInput.min = String(Number(list.min) || 1);
            listLimitInput.max = String(Number(list.max) || 500);
          }

          let tierSel = null;
          function paintTier() {
            if (!pData) return;
            const show = pData.backend === 'mpv-kugou' || pData.backend === 'mpv-netease' || pData.backend === 'mpv-qq' || pData.backend === 'mpv-qishui';
            tierLabel.hidden = !show;
            tierHost.hidden = !show;
            tierNote.hidden = !show;
            if (!show) return;
            const opts = pData.tiers || [];
            if (!tierSel && opts.length) {
              tierSel = ui.select({
                cls: 'np-sel',
                options: opts.map((one) => ({ value: one.id, label: zh ? one.label : (one.labelEn || one.label) })),
                value: pData.tier || '320',
                onChange: (v) => void pickTier(v),
              });
              tierHost.append(tierSel);
            }
            if (tierSel) tierSel.value = pData.tier || '320';
          }

          /* 4.0.43（用户口径 2026-12-26）：响度均衡 —— 跟「音质」同一个门槛，只给 MPV 四档看。 */
          function paintLoud() {
            if (!pData) return;
            const show = pData.backend === 'mpv-kugou' || pData.backend === 'mpv-netease' || pData.backend === 'mpv-qq' || pData.backend === 'mpv-qishui';
            loudLabel.hidden = !show;
            loudRow.hidden = !show;
            loudNote.hidden = !show;
            if (!show) return;
            loudBox.setChecked(pData.loudNorm === true);
          }

          /* 0.2.51（用户口径）：变灰的卡要**真的不能用** —— 鼠标被 .np-dim 挡住，
             键盘也不能 Tab 进去搜/选。放在 paintPlayer 最前面，避免后面任何一步抛错把它跳过。 */
          function setCardDim(ref, on, tip) {
            if (!ref || !ref.el) return;
            ref.el.classList.toggle('np-dim', on);
            ref.el.title = on ? tip : '';
            const nodes = ref.el.querySelectorAll('input, button, select, textarea, [tabindex]');
            for (const n of nodes) {
              if (on) {
                if (!n.hasAttribute('data-dim-was-disabled')) {
                  n.setAttribute('data-dim-was-disabled', n.disabled === true ? '1' : '0');
                }
                n.disabled = true;
                if (n.hasAttribute('tabindex') && !n.hasAttribute('data-dim-tabindex')) {
                  n.setAttribute('data-dim-tabindex', n.getAttribute('tabindex') ?? '');
                  n.setAttribute('tabindex', '-1');
                }
              } else if (n.hasAttribute('data-dim-was-disabled')) {
                n.disabled = n.getAttribute('data-dim-was-disabled') === '1';
                n.removeAttribute('data-dim-was-disabled');
                if (n.hasAttribute('data-dim-tabindex')) {
                  const ti = n.getAttribute('data-dim-tabindex');
                  if (ti === '' || ti == null) n.removeAttribute('tabindex');
                  else n.setAttribute('tabindex', ti);
                  n.removeAttribute('data-dim-tabindex');
                }
              }
            }
          }

          function paintPlayer() {
            if (!pData) return;
            /* 变灰规则：只用后端给的 dim，前端不重复判断 */
            const dimNow = (pData.dim) || {};
            setCardDim(kugouCardRef, dimNow.kugouCard === true, p.dimKugou);
            setCardDim(neteaseCardRef, dimNow.neteaseCard === true, p.dimNetease);
            const list = pData.players || [];
            if (!sel && list.length) {
              sel = ui.select({
                cls: 'np-sel',
                options: list.map((one) => ({ value: one.id, label: zh ? one.label : (one.labelEn || one.label) })),
                value: pData.backend,
                onChange: (v) => void pickPlayer(v),
              });
              selHost.append(sel);
            }
            if (sel && list.length) sel.value = pData.backend;
            paintTier();
            paintList();
            paintLoud();
            /* 3.0.6：下载目录（没拿到就用默认值占位，不让输入框空着）
               3.0.8：正在手输的时候不要回填，否则刷新一次就把人打的字吃了 */
            const dlNow = pData.dl || {};
            if (doc.activeElement !== dlInput) dlInput.value = String(dlNow.dir || dlNow.defaultDir || '');
            dlInput.placeholder = String(dlNow.defaultDir || '');
            dlNote.textContent = p.dlNote(dlNow.defaultDir || '');
            const meta = list.find((x) => x.id === pData.backend) || null;
            descLine.textContent = meta ? (zh ? meta.desc : (meta.descEn || meta.desc)) : '';

            chartGroups = (pData.charts && pData.charts.groups) || [];
            chartMax = Number(pData.charts && pData.charts.max) || 8;
            /* 0.1.37（用户口径）：切音源，榜单目录整块换（网易云 65 个 / 酷狗 56 个），
               两组 id 各存各的。目录变了就把旧的勾选框全拆掉重铺，不能留着网易云的框去勾酷狗的榜。 */
            const srcNow = String((pData.charts && pData.charts.source) || 'netease');
            const chartCount = chartGroups.reduce((n, g) => n + ((g.items || []).length), 0);
            chartNote.textContent = zh
              ? `从下面这几张榜里挑歌：接力的下一首、以及「今天听什么」的候选，都从勾了的榜里来。共 ${chartCount} 个榜、分 ${chartGroups.length} 组，最多勾 ${chartMax} 个。`
              : `The next song and today's candidates come from the charts you tick here — ${chartCount} charts in ${chartGroups.length} groups, up to ${chartMax}.`;
            if (groupsBuilt && srcNow !== groupsSource) {
              chartPanel.innerHTML = '';
              boxes = [];
              groupsBuilt = false;
              groupsSource = srcNow;
              chartLabel.textContent = (pData.charts && pData.charts.title) || p.chartsTitle;
              chartPanel.hidden = true;
              chartWrap.classList.remove('open');
            }
            if (!groupsSource) groupsSource = srcNow;
            buildGroups();
            if (pData.charts && pData.charts.title) chartLabel.textContent = pData.charts.title;
            const ids = readIds();
            setChartBtn(ids);
            syncBoxes(ids);
            paintVec();

            /* 变灰规则：已经在 paintPlayer 开头统一处理（0.2.51 挪上去的） */
            paintPlNote();
          }

          chartBtn.addEventListener('click', (e) => {
            if (e && e.preventDefault) e.preventDefault();
            chartPanel.hidden = !chartPanel.hidden;
            chartWrap.classList.toggle('open', !chartPanel.hidden);
          });

          /* ---------- 4.0.27（用户口径 2026-12-12）：全部向量化 ----------
             跑一次约 1–2 分钟，后端按 500 首一批在后台跑；这里只负责
             「点一下、把开关记上、每 3 秒读一次进度」，页面上别的都照用。 */
          let vecPoll = null;

          function paintVec() {
            if (!pData) return;
            const v = pData.vec || {};
            vecBox.setChecked(v.auto === true);
            vecBtn.disabled = v.running === true;
            vecBtn.classList.toggle('busy', v.running === true);
            if (v.running) vecStat.textContent = p.vecRunning(Number(v.done) || 0, Number(v.total) || 0);
            else if (v.error) vecStat.textContent = p.vecErr(v.error);
            else if (Number(v.items) || Number(v.mb)) vecStat.textContent = Number(v.items)
              ? p.vecDone(Number(v.items), Number(v.mb) || 0, Number(v.ms) || 0)
              : `库 ${Number(v.mb) || 0} MB`;
            else vecStat.textContent = '';
          }

          function stopVecPoll() {
            if (vecPoll) { clearInterval(vecPoll); vecPoll = null; }
          }

          function startVecPoll() {
            stopVecPoll();
            vecPoll = ctx.interval(() => {
              void (async () => {
                try {
                  const r = await call('playerSet', {});
                  pData = toPlayer(r);
                  paintPlayer();
                  if (!(pData && pData.vec && pData.vec.running)) stopVecPoll();
                } catch { /* 读不到就下一轮再读 */ }
              })();
            }, 3000);
          }

          async function saveVecAuto(on) {
            try {
              pData = toPlayer(await call('vecAutoAll', { on: on === true }));
              paintPlayer();
              toast(on ? p.vecAutoOnMsg : p.vecAutoOffMsg, 'ok');
            } catch (e) {
              setNote(e instanceof Error ? e.message : String(e), true);
            }
          }

          async function vecAll() {
            if (plBusy) return;
            plBusy = true;
            vecBtn.disabled = true;
            try {
              const r = await call('vecWarmAll', {});
              if (r && r.ok === false) { setNote(String(r.error || p.vecBtn), true); return; }
              pData = toPlayer(r);
              paintPlayer();
              startVecPoll();
            } catch (e) {
              setNote(e instanceof Error ? e.message : String(e), true);
            } finally {
              plBusy = false;
              paintVec();
            }
          }

          vecBtn.addEventListener('click', (e) => {
            if (e && e.preventDefault) e.preventDefault();
            void vecAll();
          });

          /* ---------- 3.0.3：MPV 状态 / 下载 ----------
             跟酷狗卡里原来那套逻辑一模一样，只是换了位置和文案来源：
             后端 kugouMpvStatus 读的是 D:\Dev\mpvx\mpv.exe 这一个文件，三档 MPV 共用。 */
          const fmtMB = (n) => `${((Number(n) || 0) / 1048576).toFixed(1)} MB`;
          let mpvSt = null;

          function paintMpv() {
            if (!mpvSt) { mpvText.textContent = p.mpvLoading; return; }
            const j = mpvSt.job || {};
            const running = j.state === 'resolving' || j.state === 'downloading' || j.state === 'extracting';
            if (running) {
              mpvText.textContent = `${j.note || '正在下载'} ${Number(j.pct) || 0}%`;
              barWrap.hidden = false;
              barFill.style.width = `${Math.max(2, Number(j.pct) || 2)}%`;
              mpvNote.textContent = j.total ? `${fmtMB(j.got)} / ${fmtMB(j.total)}` : (j.file || '');
              mpvBtn.disabled = true;
              return;
            }
            barWrap.hidden = true;
            mpvBtn.disabled = false;
            if (mpvSt.exists) {
              mpvText.textContent = `${p.mpvFound} · ${fmtMB(mpvSt.size)}`;
              mpvBtn.textContent = p.dlAgain;
              mpvNote.textContent = mpvSt.path;
            } else {
              mpvText.textContent = p.mpvMissing;
              mpvBtn.textContent = p.dlMpv;
              mpvNote.textContent = j.state === 'error' ? `失败：${j.error}` : (mpvSt.path || '');
            }
          }

          async function mpvTick() {
            try {
              mpvSt = await call('kugouMpvStatus');
              paintMpv();
            } catch { /* 读不到就先不动 */ }
          }

          async function dlMpv() {
            mpvBtn.disabled = true;
            try {
              /* 4.0.29（用户口径）：点「下载 MPV」后自己先探三个源，谁回得最快就从谁下；其他的不用管。 */
              mpvNote.textContent = zh ? '正在检测下载源…' : 'Checking mirrors…';
              let pr = null;
              try { pr = await call('kugouMpvProbe', {}); } catch { pr = null; }
              if (!pr || !pr.ok || !pr.best) {
                mpvNote.textContent = zh ? '三个下载源都连不上，稍后再试' : 'All mirrors unreachable, try later';
                mpvBtn.disabled = false;
                return;
              }
              const r = await call('kugouMpvDownload', { url: pr.best.url, file: pr.best.file });
              if (r && r.job) { mpvSt = { ...mpvSt, ...r }; paintMpv(); }
              if (r && r.note) mpvNote.textContent = r.note;
            } catch (e) {
              mpvNote.textContent = e instanceof Error ? e.message : String(e);
            } finally {
              mpvBtn.disabled = false;
            }
          }

          /* 3.0.4（用户口径）：选了 MPV 那三档，但本机还没 mpv.exe 时，自动开始下载。
             只对「本次选中的这个后端」自动试一次；手动按钮照旧，失败也不会自己循环重试。 */
          let autoMpvFor = '';
          const isMpvBackend = (id) => String(id || '').startsWith('mpv-');
          async function maybeAutoMpv(v) {
            if (!isMpvBackend(v) || autoMpvFor === v) return;
            autoMpvFor = v;
            try { mpvSt = await call('kugouMpvStatus'); paintMpv(); } catch { return; }
            const j = (mpvSt && mpvSt.job) || {};
            const running = j.state === 'resolving' || j.state === 'downloading' || j.state === 'extracting';
            if (!mpvSt || mpvSt.exists || running) return;
            mpvNote.textContent = p.mpvAuto;
            await dlMpv();
          }

          cardPainters.push(paintPlayer);
          /* render() 拿到新快照后从这里灌进来，再由 cardPainters 统一重画。 */
          c.__setPlayer = (pd) => { pData = toPlayer(pd); };
          void mpvTick();
          ctx.interval(() => void mpvTick(), 900);
          return c;
        }

        /** 后端 playerSet / playerCharts 返回的是 {ok,...,backend,needs,players,charts,dim,ready}，
            拼成快照里 player 那一块同样的形状，后面统一走 paintPlayer。 */
        function toPlayer(r) {
          if (!r) return null;
          if (r.player) return r.player;
          return {
            ok: r.ok !== false,
            backend: r.backend,
            needs: r.needs || {},
            players: r.players || [],
            charts: r.charts || { groups: [], ids: [], max: 8 },
            dim: r.dim || {},
            ready: r.ready || {},
            tier: r.tier || '320',
            tiers: r.tiers || [],
            list: r.list || { mode: 'clear', limit: 20, modes: [], min: 1, max: 500 },
            /* 3.0.20：MPV 常驻开关；后端没给就按默认「常驻」。 */
            keepAlive: r.keepAlive !== false,
            /* 4.0.43：响度均衡开关（默认关）。 */
            loudNorm: r.loudNorm === true,
            /* 3.0.9：下载目录漏在这儿了 —— 后端 playerSnapshot 明明返回了 dl，
               这里没透传，前端拿到 undefined，输入框就空、说明行变成「默认 。…」 */
            dl: r.dl || {},
            /* 4.0.27：全部向量化的进度/开关 */
            vec: r.vec || {},
          };
        }

        /* ---------- 0.2.68（用户口径）：酷狗下面再来一张「QQ 音乐」卡 ----------
           和酷狗那张的差别：QQ 这边不需要 token、不需要 mpv。
             · 取信息 —— 公开搜索接口（歌名/歌手/专辑/时长/songid），匿名可读；
             · 放歌   —— 客户端命令行 /playbysongid "cmd_count==1&&id_0==<songid>&&songtype_0==0"。
           实测那串命令不抢前台、不还原窗口、不弹窗，最小化也照放，所以这里不挂「换源」按钮，
           点一下就是直接放。唯一要提示的是 payplay=1 的曲子（非绿钻只有 60 秒试听）。 */
        /* ---------- 0.2.68（用户口径）：模型页的账号区再加一张「QQ 音乐账号」卡 ----------
           位置照截图：网易云账号 / 酷狗账号 / **QQ 音乐账号** / 模型来源。
           这一张只干账号这件事：登录一次、把登录态存住、随时能验活。
             · 登录：独立 profile 的 Edge（调试口 9224）打开 y.qq.com，用户在窗口里扫码；
               后端从 CDP 读 qm_keyst / uin / euin 存进配置，并当场用「晴天」换一次直链验活，
               验不过就不落盘 —— 避免存一枚过期 cookie 还显示成功。
             · 关键字段：验活顺手把 songmid → sip / purl / vkey / 直链 全打出来，
               这几项就是后面 mpv 起播要吃的全部东西。 */
        /* ---------- 4.0.30：汽水音乐卡（客户端 / 登录态 / 音质） ---------- */
        function buildQishuiCard() {
          const k = zh
            ? {
              title: '汽水音乐',
              en: 'Qishui Music',
              client: '客户端',
              state: '登录状态',
              tier: '音质',
              refresh: '重新读取',
              open: '打开客户端',
              none: '没找到客户端',
              yes: '已登录',
              no: '未登录',
              missing: '要装汽水客户端（SodaMusic）才能取链',
              guide: '会员曲要客户端登录着才能放；登录态直接读客户端的 cookie，不用在这里再登录一次。换音质只影响 MPV·汽水。',
              foot: '只在本机读客户端的 cookie；不往云端传。',
            }
            : {
              title: 'Qishui Music',
              en: 'Qishui Music',
              client: 'Client',
              state: 'Login state',
              tier: 'Quality',
              refresh: 'Reload',
              open: 'Open client',
              none: 'client not found',
              yes: 'signed in',
              no: 'signed out',
              missing: 'Install the SodaMusic client to fetch links',
              guide: 'Member tracks need the client signed in; its cookie is read directly, no login here. Quality only affects MPV · Qishui.',
              foot: 'Reads the local client cookie only.',
            };
          const opts = { title: k.title, en: k.en, desc: '', defaultOpen: true };
          const c = typeof ui.foldSheet === 'function'
            ? ui.foldSheet.call(ui, 'set-qishui', opts)
            : ui.sheet(opts);
          const rows = el('div', 'np-kg-rows');
          const acts = el('div', 'np-model-acts');
          const guide = el('p', 'np-muted', k.guide);
          const status = el('p', 'np-model-status');
          const foot = el('p', 'np-muted np-model-foot', k.foot);
          let snap = null;
          const qsRow = (label) => {
            const row = el('div', 'np-kg-row');
            row.append(el('span', 'np-kg-k', label), el('span', 'np-kg-v', '…'));
            rows.append(row);
            return row;
          };
 const rState = qsRow(k.state);
 const rTier = qsRow(k.tier);
 const rClient = qsRow(k.client);

          const refreshBtn = ui.button(k.refresh, { size: 'sm', variant: 'plain', onClick: () => void load() });
          const openBtn = ui.button(k.open, { size: 'sm', variant: 'primary', onClick: () => void call('qishuiOpen').catch(() => {}) });
          acts.append(refreshBtn, openBtn);
          guide.hidden = false;

          const TIER_OPT = [
            { value: 'auto', label: zh ? '自动（最好）' : 'Auto (best)' },
            { value: 'lossless', label: 'FLAC' },
            { value: 'hires', label: 'Hi-Res' },
            { value: 'spatial', label: zh ? '空间音频' : 'Spatial' },
            { value: 'highest', label: '320k' },
            { value: 'higher', label: zh ? '较高' : 'Higher' },
          ];
          let tierSel = null;

          function paint() {
            const s = snap || {};
            rClient.lastChild.textContent = s.client ? String(s.dir || '') : k.none;
            rClient.lastChild.className = 'np-kg-v' + (s.client ? '' : ' bad');
            rState.lastChild.textContent = s.client ? (s.loggedIn ? `${k.yes}（${s.state || ''}）` : k.no) : k.missing;
            rState.lastChild.className = 'np-kg-v' + (s.loggedIn ? '' : ' bad');
            if (!tierSel && s.tier) {
              tierSel = ui.select({ cls: 'np-sel', options: TIER_OPT, value: s.tier, onChange: (v) => void setTier(v) });
              rTier.lastChild.replaceWith(tierSel);
            }
            if (tierSel && s.tier) tierSel.value = s.tier;
            c.note && (c.note.textContent = s.client ? (s.loggedIn ? k.yes : k.no) : k.none);
          }

          async function load() {
            try {
              const r = await call('qishuiCard');
              if (r && r.ok !== false) snap = r;
              else status.textContent = (r && r.error) || k.none;
            } catch (e) { status.textContent = String((e && e.message) || e); }
            paint();
          }

          async function setTier(v) {
            try {
              const r = await call('qishuiSet', { tier: v });
              if (r && r.ok !== false) { snap = r; status.textContent = ''; }
              else status.textContent = (r && r.error) || '';
            } catch (e) { status.textContent = String((e && e.message) || e); }
            paint();
          }

          c.body.append(rows, acts, guide, status, foot);
          void load();
          cardPainters.push(() => { void load(); });
          return c;
        }

        function buildQQCard() {
          const k = zh
            ? {
              title: 'QQ 音乐账号',
              en: 'QQ Music',
              state: '登录状态',
              uin: '账号 uin',
              key: '登录凭据',
              guid: '设备 guid',
              at: '上次登录',
              tier: '音质',
              none: '未配置',
              login: '登录并获取',
              logging: '正在等窗口里的登录…（最多 20 秒）',
              probe: '查会员时间',
              probing: '正在查会员时间…',
              clear: '清空',
              guide: '点「登录并获取」会打开一个 QQ 音乐窗口（独立配置，不影响你日常浏览器）。在窗口里扫码或手机号登录，登录成功后回到这里再点一次即可保存。',
              loading: '正在读配置…',
              fields: '验活时取到的关键字段',
              saved: '登录态已保存并验证通过',
              cleared: '已清空本机保存的登录态（窗口里的登录还在）',
              fMedia: 'media_mid',
              fName: 'filename',
              fSip: 'sip',
              fPurl: 'purl',
              fVkey: 'vkey',
              fExp: '有效到',
              fUrl: '拼好的直链',
              fNone: '（空）',
              vip: '会员到期',
              vipNone: '还没查到',
              vipQuery: '正在查…',
              vipHint: '点这一行查 / 刷新（直接问 QQ 音乐会员接口）',
              vipLevel: '会员等级',
              pathTitle: '客户端路径',
              pathPh: '留空自动找；也可以填 …\\QQMusic.exe 或安装目录',
              pathSave: '保存并重找',
              pathNote: '自动找的顺序：设置项 → 注册表安装路径 → 所有盘符 Program Files 下的 Tencent\\QQMusic → %LOCALAPPDATA%。',
              pathFound: '已找到',
              pathMiss: '没找到；把完整 exe 路径填进去再保存一次',
              savedFail: '没保存上',
              foot: 'cookie 只存本机配置；登录窗口的 profile 在 %LOCALAPPDATA%\\netease-play\\qq-profile，删掉那个目录等于退出登录。',
            }
            : {
              title: 'QQ Music account',
              en: 'QQ Music',
              state: 'Login state',
              uin: 'Account uin',
              key: 'Cookie',
              guid: 'Device guid',
              at: 'Signed in at',
              tier: 'Quality',
              none: 'not set',
              login: 'Sign in & fetch',
              logging: 'Waiting for the sign-in… (up to 20s)',
              probe: 'Check membership',
              probing: 'Checking membership…',
              clear: 'Clear',
              guide: 'Hit "Sign in & fetch" to open a QQ Music window (separate profile, your daily browser is untouched). Sign in there, then hit it again to save.',
              loading: 'Reading config…',
              fields: 'Key fields seen during the check',
              saved: 'saved & verified',
              cleared: 'cleared',
              fMedia: 'media_mid',
              fName: 'filename',
              fSip: 'sip',
              fPurl: 'purl',
              fVkey: 'vkey',
              fExp: 'valid until',
              fUrl: 'assembled url',
              fNone: '(empty)',
              vip: 'Membership ends',
              vipNone: 'not checked yet',
              vipQuery: 'Checking…',
              vipHint: 'Click to check / refresh (asks the QQ Music VIP endpoint)',
              vipLevel: 'VIP level',
              pathTitle: 'Client path',
              pathPh: 'Empty = auto-detect; or fill …\\QQMusic.exe / install folder',
              pathSave: 'Save & find again',
              pathNote: 'Lookup order: setting → registry install path → Tencent\\QQMusic on every drive\'s Program Files → %LOCALAPPDATA%.',
              pathFound: 'found',
              pathMiss: 'not found; paste the full exe path and save again',
              savedFail: 'not saved',
              foot: 'The cookie stays in the local config; the login window profile lives in %LOCALAPPDATA%\\netease-play\\qq-profile. Deleting that folder signs you out.',
            };

          const opts = { title: k.title, en: k.en, desc: '', defaultOpen: true };
          const c = typeof ui.foldSheet === 'function'
            ? ui.foldSheet.call(ui, 'set-qq', opts)
            : ui.sheet(opts);

          const rows = el('div', 'np-kg-rows');
          const acts = el('div', 'np-model-acts');
          const guide = el('p', 'np-muted', k.guide);
          const status = el('p', 'np-model-status');
          const fieldTitle = el('div', 'np-kg-label', k.fields);
          const fieldBox = el('div', 'np-kg-rows');
          /* 4.0.37（用户口径）：QQ 客户端路径就放在账号卡里，跟账号一起看。 */
          const pathLabel = el('div', 'np-kg-label', k.pathTitle);
          const pathRow = el('div', 'np-dl-row');
          const pathInput = doc.createElement('input');
          pathInput.type = 'text';
          pathInput.className = 'np-dl-input';
          pathInput.spellcheck = false;
          pathInput.placeholder = k.pathPh;
          const pathBtn = ui.button(k.pathSave, { size: 'sm', onClick: () => void savePath() });
          pathRow.append(pathInput, pathBtn);
          const pathNote = el('p', 'np-muted np-kg-note', k.pathNote);
          const foot = el('p', 'np-muted np-model-foot', k.foot);

          let snap = null;
          /* 0.2.70：会员到期（userInfo.VipQueryServer / SRFVipQuery_V2 那一份）。 */
          let qqVip = null;
          let qqVipBusy = false;
          let qqVipTried = false;

          const loginBtn = ui.button(k.login, { size: 'sm', variant: 'primary', onClick: () => void doLogin() });
          const probeBtn = ui.button(k.probe, { size: 'sm', variant: 'plain', onClick: () => void doProbe() });
          const clearBtn = ui.button(k.clear, { size: 'sm', variant: 'plain', onClick: () => void doClear() });
          acts.append(loginBtn, probeBtn, clearBtn);
          guide.hidden = true;

          function addRow(host, label, value, bad) {
            const row = el('div', 'np-kg-row');
            row.append(el('span', 'np-kg-k', label), el('span', bad ? 'np-kg-v bad' : 'np-kg-v', value));
            host.append(row);
            return row;
          }

          /* ---------- 0.2.70：会员到期（行内 + 折叠态摘要共用一套判断） ----------
             QQ 给的是「时刻」：sOverDateTime=2026-12-02 00:00:00，意思就是到那一刻为止，
             最后能用的那天是 12-01 —— 所以显示成「12-02 00:00 到期」，再补一句还剩多久，
             不让人误以为 12-02 整天都能听。 */
          function qqVipLeft(v) {
            const end = (v && v.endAt) || '';
            if (!end) return null;
            const t = Date.parse(end.replace(' ', 'T'));
            if (!t) return null;
            return { t, left: Math.floor((t - Date.now()) / 86400000), end };
          }

          function qqVipShort() {
            if (!snap) return zh ? '正在读…' : 'loading…';
            if (!snap.ready) return zh ? '未登录' : 'signed out';
            /* 4.0.29（用户口径）：有效写「登录有效（几点验过）」，被判失效写「登录已失效」 */
            const hm = (t) => { const d = new Date(t); const q = (x) => String(x).padStart(2, '0'); return `${q(d.getMonth() + 1)}-${q(d.getDate())} ${q(d.getHours())}:${q(d.getMinutes())}`; };
            const lost = snap.loginLost
              ? (zh ? ' · 登录已失效' : ' · login expired')
              : snap.loginOkAt
                ? (zh ? ` · 登录有效（${hm(snap.loginOkAt)} 验过）` : ` · login ok (${hm(snap.loginOkAt)})`)
                : (zh ? ' · 登录待验证' : ' · login unverified');
            const g = qqVipLeft(qqVip);
            if (!g) return (zh ? '会员到期未知' : 'end date unknown') + lost;
            /* 接口给的是「下一段开始」的时刻，减 1 秒才是最后一刻能听的时刻。 */
            const last = new Date(g.t - 1000);
            const p2 = (n) => String(n).padStart(2, '0');
            const shown = `${p2(last.getMonth() + 1)}-${p2(last.getDate())} ${p2(last.getHours())}:${p2(last.getMinutes())}`;
            if (g.left < 0) return (zh ? `会员已过期（${g.end.slice(0, 10)}）` : `expired (${g.end.slice(0, 10)})`) + lost;
            if (g.left === 0) return (zh ? `会员 ${shown} 到期 · 今天最后一天` : `ends ${shown} · last day`) + lost;
            return (zh ? `会员 ${shown} 到期 · 剩 ${g.left} 天` : `ends ${shown} · ${g.left} d left`) + lost;
          }

          function paintQqVipNote() {
            if (!c.note) return;
            /* 折叠态右侧一行摘要 —— 收起后也看得见会员什么时候到期。 */
            c.note.textContent = qqVipShort();
          }

          async function qqVipQuery() {
            if (qqVipBusy) return;
            qqVipBusy = true;
            qqVipTried = true;
            paint();
            try {
              const r = await call('qqVip', { force: true });
              if (r && r.ok) qqVip = r;
              else if (r && r.error) {
                status.textContent = r.error;
                status.className = 'np-model-status bad';
              }
            } catch (e) {
              status.textContent = e instanceof Error ? e.message : String(e);
              status.className = 'np-model-status bad';
            } finally {
              qqVipBusy = false;
              paint();
            }
          }

          function paint() {
            rows.replaceChildren();
            if (!snap) { addRow(rows, k.state, k.loading); return; }
            const st = snap.state || '';
            const stRow = addRow(rows, k.state, snap.stateText || '', st !== 'ok');
            stRow.title = zh ? '点一下重新验一次' : 'Click to verify';
            stRow.addEventListener('click', () => void doProbe());
            addRow(rows, k.uin, snap.uin || k.none, !snap.uin);
            /* 0.2.70：会员到期（点一下重新问一次；QQ 那个接口离线就能问，不用开浏览器）。 */
            {
              const g = qqVipLeft(qqVip);
              const val = qqVipBusy ? k.vipQuery : qqVipShort();
              const vRow = addRow(rows, k.vip, val, !qqVipBusy && g && g.left < 0);
              vRow.title = k.vipHint;
              vRow.style.cursor = 'pointer';
              vRow.addEventListener('click', () => { void qqVipQuery(); });
            }
            addRow(rows, k.key, snap.keystSet ? `${zh ? '已保存 · 尾号 ' : 'saved · tail '}${snap.keystTail}` : k.none, !snap.keystSet);
            addRow(rows, k.guid, snap.guid || k.none, !snap.guid);
            addRow(rows, k.at, snap.at ? new Date(snap.at).toLocaleString() : k.none, !snap.at);
            addRow(rows, k.tier, snap.tier || '320k');
            /* 4.0.37：输入框回显已保存的路径，下面一行说「这次找没找到」。 */
            if (document.activeElement !== pathInput) pathInput.value = snap.clientManual || '';
            pathNote.textContent = snap.exe
              ? `${k.pathFound}：${snap.exe}`
              : k.pathMiss;
            pathNote.className = 'np-muted np-kg-note' + (snap.exe ? '' : ' bad');
            paintQqVipNote();
          }

          /** 验活结果里挑出「mpv 要吃的那些字段」铺成行。 */
          function paintFields(detail) {
            fieldBox.replaceChildren();
            if (!detail) return;
            /* 0.2.68：filename 用的是 media_mid，不是 songmid —— 这两行要并排显示，
               否则下次又有人拿 songmid 去拼，只能换来一句 fnameHitCache_200。 */
            addRow(fieldBox, k.fMedia, detail.mediaMid || k.fNone, !detail.mediaMid);
            addRow(fieldBox, k.fName, detail.filename || k.fNone, !detail.filename);
            addRow(fieldBox, k.fSip, detail.sip || k.fNone, !detail.sip);
            addRow(fieldBox, k.fPurl, detail.purl || k.fNone, !detail.purl);
            addRow(fieldBox, k.fVkey, detail.vkey || k.fNone, !detail.vkey);
            addRow(fieldBox, k.fExp, detail.expiration ? new Date(Date.now() + Number(detail.expiration) * 1000).toLocaleString() : k.fNone, !detail.expiration);
            addRow(fieldBox, k.fUrl, detail.url || k.fNone, !detail.url);
            if (!detail.ok && detail.msg) addRow(fieldBox, 'msg', detail.msg, true);
          }

          /** 验活的那句话里带上「整首 / 只给 60 秒试听」，这是这张卡最该一眼看清的事。 */
          function qualityLine(r) {
            if (!r || !r.ok) return '';
            if (r.preview) return zh ? ' · 这首只给 60 秒试听（会员歌）' : ' · 60s preview only (VIP track)';
            return zh ? ' · 整首' : ' · full track';
          }

          /* 4.0.37：保存后重扫一次（后端缓存 60 秒，force 那条路走的是同一个入口）。 */
          async function savePath() {
            pathBtn.disabled = true;
            try {
              const r = await call('set', { key: 'qqClientPath', value: String(pathInput.value || '').trim() });
              if (!r || r.ok !== true) throw new Error((r && r.error) || k.savedFail);
              await refresh();
            } catch (e) {
              pathNote.textContent = e instanceof Error ? e.message : String(e);
              pathNote.className = 'np-muted np-kg-note bad';
            } finally {
              pathBtn.disabled = false;
            }
          }

          async function refresh() {
            try {
              snap = await call('qqSnapshot');
              if (snap && snap.vip) qqVip = snap.vip;
              paint();
              /* 4.0.29（用户口径）：会员到期只读缓存 —— 打开卡不刷新，只在「登录并获取」成功时后端刷。 */
              if (!qqVip && snap && snap.vip) qqVip = snap.vip;
            } catch (e) {
              status.textContent = e instanceof Error ? e.message : String(e);
            }
          }

          async function doLogin() {
            loginBtn.disabled = true;
            status.textContent = k.logging;
            status.className = 'np-model-status';
            try {
              const r = await call('qqFetchLogin', { waitMs: 20000 });
              if (r && r.ok) {
                status.textContent = `${k.saved} · uin=${r.uin} · guid=${r.guid}`;
                if (r.probe && r.probe.detail) paintFields(r.probe.detail);
              } else {
                status.textContent = (r && (r.hint || r.error)) || k.loading;
                status.className = 'np-model-status bad';
              }
              await refresh();
            } catch (e) {
              status.textContent = e instanceof Error ? e.message : String(e);
              status.className = 'np-model-status bad';
            } finally {
              loginBtn.disabled = false;
            }
          }

          /* 4.0.29（用户口径）：这里也改成「手动查会员时间」—— 走 QQ 的会员接口（网页取数）；
             查询被判登录失效就提示请先登录。 */
          async function doProbe() {
            probeBtn.disabled = true;
            status.textContent = k.probing;
            status.className = 'np-model-status';
            try {
              const r = await call('qqVip', { force: true });
              if (r && r.ok) {
                qqVip = r;
                qqVipTried = true;
                status.textContent = qqVipShort();
                status.className = 'np-model-status';
                paint();
              } else {
                const err = String((r && r.error) || k.fail);
                const loginish = /登录|cookie|签名|1000|重新/i.test(err);
                status.textContent = loginish ? `${zh ? '登录已失效，请先登录' : 'Login expired, sign in first'} —— ${err}` : err;
                status.className = 'np-model-status bad';
              }
            } catch (e) {
              status.textContent = e instanceof Error ? e.message : String(e);
              status.className = 'np-model-status bad';
            } finally {
              probeBtn.disabled = false;
            }
            await refresh();
          }

          async function doClear() {
            clearBtn.disabled = true;
            try {
              await call('qqClear');
              status.textContent = k.cleared;
              fieldBox.replaceChildren();
              await refresh();
            } catch (e) {
              status.textContent = e instanceof Error ? e.message : String(e);
            } finally {
              clearBtn.disabled = false;
            }
          }

          c.body.append(rows, acts, guide, status, fieldTitle, fieldBox, pathLabel, pathRow, pathNote, foot);
          void refresh();

          return c;
        }


        function buildLyricCard() {
          const c = typeof ui.foldSheet === 'function'
            ? ui.foldSheet.call(ui, 'set-lyric', { title: zh ? '歌词窗' : 'Lyric window', en: 'Lyric', desc: '', defaultOpen: false })
            : ui.sheet({ title: zh ? '歌词窗' : 'Lyric', desc: '', defaultOpen: false });

          let lyr = {};
          const conf = () => (lyr && lyr.conf) || {};

          async function save(patch) {
            try {
              const r = await call('lyricSet', { patch });
              if (r && r.conf) lyr = { ...lyr, conf: r.conf, running: r.conf.on === true };
            } catch (e) { /* 下一次 snapshot 会纠正 */ }
            paint();
          }

          const onBox = ui.checkbox(zh ? '显示歌词窗' : 'Show window', { checked: false, onChange: (v) => void save({ on: v === true }) });
          const ctBox = ui.checkbox(zh ? '鼠标穿透' : 'Click-through', { checked: true, onChange: (v) => void save({ clickThrough: v === true }) });
          // 居中：上下不管（纵坐标按拖动的位置），中心点固定在屏幕中间
          const centerBox = ui.checkbox(zh ? '居中' : 'Center', { checked: true, onChange: (v) => void save({ centerH: v === true }) });
          const bgBox = ui.checkbox(zh ? '显示背景' : 'Background', { checked: true, onChange: (v) => void save({ showBg: v === true }) });
          const textBgBox = ui.checkbox(zh ? '不显示背景时，给每行文字垫一块底色' : 'Text backdrop when no background', { checked: false, onChange: (v) => void save({ textBg: v === true }) });
          // 浓淡：0 = 完全看不见，100 = 现在的效果（歌词）
          const opRange = doc.createElement('input');
          opRange.type = 'range'; opRange.min = '0'; opRange.max = '100'; opRange.step = '1'; opRange.value = '100';
          opRange.className = 'np-ly-range';
          const opVal = el('span', 'np-ly-rangeval', '100');
          const opRow = el('div', 'np-ly-row');
          opRow.append(el('span', 'np-ly-src', zh ? '歌词不透明度' : 'Lyric opacity'), opRange, opVal);
          // 拖动时只更新数字，松手才写配置（避免每像素写一次文件）
          opRange.addEventListener('input', () => { opVal.textContent = opRange.value; });
          opRange.addEventListener('change', () => {
            const v = Math.max(0, Math.min(100, Math.round(Number(opRange.value) || 0)));
            void save({ textOpacity: v });
          });
          // AI 那一行单独一档浓淡
          const aiOpRange = doc.createElement('input');
          aiOpRange.type = 'range'; aiOpRange.min = '0'; aiOpRange.max = '100'; aiOpRange.step = '1'; aiOpRange.value = '100';
          aiOpRange.className = 'np-ly-range';
          const aiOpVal = el('span', 'np-ly-rangeval', '100');
          const aiOpRow = el('div', 'np-ly-row');
          aiOpRow.append(el('span', 'np-ly-src', zh ? 'AI字体不透明度' : 'AI opacity'), aiOpRange, aiOpVal);
          aiOpRange.addEventListener('input', () => { aiOpVal.textContent = aiOpRange.value; });
          aiOpRange.addEventListener('change', () => {
            const v = Math.max(0, Math.min(100, Math.round(Number(aiOpRange.value) || 0)));
            void save({ aiOpacity: v });
          });
          const themeBox = ui.checkbox(zh ? '跟随宿主主题（颜色取客户端当前配色）' : 'Follow host theme', { checked: false, onChange: (v) => void save({ themeFollow: v === true }) });

          /* 跟随主题的取色区：勾上才展开。五条槽位，点一行摊开这行的全部主题色卡，
             点色卡就直接给这个槽位换色 —— 面板里也能「看到颜色再挑」。 */
          const TSLOTS = [
            ['lyric', zh ? '当前歌词' : 'Lyric'],
            ['speak', zh ? '下一句' : 'Next'],
            ['ai', zh ? 'AI 行' : 'AI'],
            ['outline', zh ? '描边' : 'Outline'],
            ['bg', zh ? '背景底板' : 'Backdrop'],
          ];
          let tpal = null;
          let tmode = 'light';
          let tactive = '';
          let tlast = 0;
          const themeWrap = el('div', 'np-ly-theme');
          const themeHead = el('div', 'np-ly-theme-hd');
          const themeRowsBox = el('div', 'np-ly-theme-rows');
          themeWrap.append(themeHead, themeRowsBox);
          themeWrap.style.display = 'none';

          const tmap = () => (conf().themeMap || {});
          const tcur = () => (!tpal ? {} : (tmode === 'dark' ? (tpal.darkPal || {}) : (tpal.light || {})));

          async function loadTheme() {
            try {
              const r = await call('lyricThemePalette');
              tpal = r && r.ok ? r : null;
              if (tpal) tmode = tpal.dark ? 'dark' : 'light';
            } catch (e) { tpal = null; }
            renderTheme();
          }
          /* 主题文件可能被用户在客户端里换掉，节流 30 秒重读一次。 */
          function ensureTheme() {
            const now = Date.now();
            if (tpal && now - tlast < 30000) return;
            tlast = now;
            void loadTheme();
          }

          function renderTheme() {
            const on = conf().themeFollow === true;
            themeWrap.style.display = on ? '' : 'none';
            if (!on) return;
            const cur = tcur();
            const map = tmap();
            themeHead.replaceChildren();
            if (!tpal) {
              themeHead.append(el('span', 'np-ly-theme-s', zh ? '读不到客户端的 theme.json' : 'theme.json not found'));
            } else {
              themeHead.append(el('span', 'np-ly-theme-s', (tpal.name || (zh ? '当前方案' : 'theme')) + (tmode === 'dark' ? (zh ? ' · 深色' : ' · dark') : (zh ? ' · 浅色' : ' · light'))));
              [['light', zh ? '浅色' : 'Light'], ['dark', zh ? '深色' : 'Dark']].forEach(([v, label]) => {
                const b = el('button', 'np-ly-mode' + (tmode === v ? ' on' : ''), label);
                b.onclick = () => { tmode = v; renderTheme(); };
                themeHead.append(b);
              });
            }
            themeRowsBox.replaceChildren();
            TSLOTS.forEach(([k, label]) => {
              const row = el('div', 'np-ly-th-row' + (tactive === k ? ' on' : ''));
              const sw = el('span', 'np-ly-th-sw');
              sw.style.background = cur[map[k]] ? String(cur[map[k]]) : 'transparent';
              row.append(el('span', 'np-ly-th-nm', label), sw,
                el('span', 'np-ly-th-key', ((map[k] || '-') + ' ' + (cur[map[k]] || '')).trim()),
                el('span', 'np-ly-th-more', tactive === k ? '▲' : '▼'));
              row.onclick = () => { tactive = (tactive === k ? '' : k); renderTheme(); };
              themeRowsBox.append(row);
              if (tactive !== k) return;
              const tray = el('div', 'np-ly-th-tray');
              Object.keys(cur).forEach((ck) => {
                const sc = el('div', 'np-ly-th-sc' + (map[k] === ck ? ' on' : ''));
                const dot = el('span', 'np-ly-th-i');
                dot.style.background = String(cur[ck] || '');
                sc.append(dot, el('span', 'np-ly-th-b', ck));
                sc.onclick = (e) => {
                  e.stopPropagation();
                  void save({ themeMap: { ...map, [k]: ck } });
                };
                tray.append(sc);
              });
              themeRowsBox.append(tray);
            });
          }
          const aiBox = ui.checkbox(zh ? '显示第一行：AI 说的话' : 'AI line', { checked: true, onChange: (v) => void save({ showAi: v === true }) });
          const lyricBox = ui.checkbox(zh ? '显示歌词' : 'Lyric lines', { checked: true, onChange: (v) => void save({ showLyric: v === true }) });

          const layoutHost = el('div', 'np-pl-sel');
          const rowsHost = el('div', 'np-pl-sel');
          const zorderHost = el('div', 'np-pl-sel');
          /* 只留字号：颜色由「跟随宿主主题」决定；字号也只有一套，不再按音源分。 */
          const sizeIn = doc.createElement('input');
          sizeIn.type = 'number'; sizeIn.min = '10'; sizeIn.max = '80'; sizeIn.step = '1';
          sizeIn.className = 'np-list-num';
          const aiSizeIn = doc.createElement('input');
          aiSizeIn.type = 'number'; aiSizeIn.min = '8'; aiSizeIn.max = '60'; aiSizeIn.step = '1';
          aiSizeIn.className = 'np-list-num';

          const applyStyle = () => {
            const size = Math.min(80, Math.max(10, Number(sizeIn.value) || 20));
            void save({ lyricSize: size, speakSize: size });
          };
          sizeIn.addEventListener('change', applyStyle);
          // AI 那一行单独一个字号：窗口那边按「窗口宽度 + 这个字号」量宽度切屏
          const applyAiSize = () => {
            const v = Math.min(60, Math.max(8, Math.round(Number(aiSizeIn.value) || 14)));
            void save({ aiSize: v });
          };
          aiSizeIn.addEventListener('change', applyAiSize);

          // 换句滚动效果：勾上才做「整块上滑」，不勾就是原地换字
          const scrollBox = ui.checkbox(zh ? '滚动效果' : 'Scroll', { checked: false, onChange: (v) => void save({ scrollAni: v === true }) });
          const styleRow = el('div', 'np-ly-row');
          styleRow.append(
            el('span', 'np-ly-src', zh ? '字号' : 'size'), sizeIn,
            el('span', 'np-ly-src', zh ? 'AI字号' : 'AI size'), aiSizeIn,
            scrollBox.el,
          );

          const previewBtn = ui.button(zh ? '试一句' : 'Preview', { size: 'sm', variant: 'primary', onClick: () => void preview() });          const status = el('p', 'np-muted np-ly-status', '');

          c.body.append(
            onBox.el,
            el('div', 'np-kg-label', zh ? '版式' : 'Layout'),
            layoutHost,
            el('div', 'np-kg-label', zh ? '歌词行数' : 'Lyric rows'),
            rowsHost,
            el('p', 'np-muted np-ly-status', zh ? '单行＝只有当前这句；双行＝当前句＋下一句。AI 那句算第一行，不算在歌词行数里。' : 'One = current line only; two = current + next.'),
            el('div', 'np-kg-label', zh ? '层级' : 'Z-order'),
            zorderHost,
            ctBox.el,
            centerBox.el,
            bgBox.el,
            textBgBox.el,
            opRow,
            aiOpRow,
            themeBox.el,
            themeWrap,
            aiBox.el,
            lyricBox.el,
            el('div', 'np-kg-label', zh ? '字号' : 'Size'),
            styleRow,
            previewBtn,
            status,
          );

          async function preview() {
            try {
              const r = await call('lyricPreview', {
                text: zh ? '背负着梦 也扛着生活' : 'Carrying a dream',
                next: zh ? '以为翻过这座山丘' : 'Thought I crossed the hill',
                ai: zh ? '她说：这一句我挺喜欢的' : 'She says: I like this line',
              });
              status.textContent = r && r.running ? (zh ? '已拉起窗口，看屏幕' : 'Window up') : (zh ? '窗口没起来：把“歌词窗”开关关一下再打开' : 'Not started');
            } catch (e) {
              status.textContent = String((e && e.message) || e);
            }
          }

          function paint() {
            const cfg = conf();
            if (onBox.setChecked) onBox.setChecked(cfg.on === true);
            if (ctBox.setChecked) ctBox.setChecked(cfg.clickThrough !== false);
            if (centerBox.setChecked) centerBox.setChecked(cfg.centerH !== false);
            if (bgBox.setChecked) bgBox.setChecked(cfg.showBg !== false);
            if (textBgBox.setChecked) textBgBox.setChecked(cfg.textBg === true);
            if (scrollBox.setChecked) scrollBox.setChecked(cfg.scrollAni === true);
            const opv = Number(cfg.textOpacity);
            opRange.value = String(Number.isFinite(opv) ? Math.round(opv) : 100);
            opVal.textContent = opRange.value;
            const aopv = Number(cfg.aiOpacity);
            aiOpRange.value = String(Number.isFinite(aopv) ? Math.round(aopv) : 100);
            aiOpVal.textContent = aiOpRange.value;
            if (themeBox.setChecked) themeBox.setChecked(cfg.themeFollow === true);
            if (aiBox.setChecked) aiBox.setChecked(cfg.showAi !== false);
            if (lyricBox.setChecked) lyricBox.setChecked(cfg.showLyric !== false);
            layoutHost.innerHTML = '';
            layoutHost.append(ui.segmented(
              [{ value: 'bar', label: zh ? '横条' : 'Bar' }, { value: 'column', label: zh ? '竖排' : 'Column' }],
              { value: cfg.layout || 'bar', onSelect: (v) => void save({ layout: v }) },
            ).el);
            rowsHost.innerHTML = '';
            rowsHost.append(ui.segmented(
              [{ value: 'single', label: zh ? '单行' : 'One' }, { value: 'double', label: zh ? '双行' : 'Two' }],
              { value: cfg.lyricRows === 'single' ? 'single' : 'double', onSelect: (v) => void save({ lyricRows: v }) },
            ).el);
            zorderHost.innerHTML = '';
            zorderHost.append(ui.segmented(
              [
                { value: 'top', label: zh ? '置顶' : 'Top' },
                { value: 'normal', label: zh ? '普通' : 'Normal' },
                { value: 'bottom', label: zh ? '沉到桌面' : 'Desktop' },
              ],
              { value: cfg.zorder || 'top', onSelect: (v) => void save({ zorder: v }) },
            ).el);
            ensureTheme();
            renderTheme();
            const st = cfg;
            sizeIn.value = String(st.lyricSize || 20);
            aiSizeIn.value = String(Math.max(8, Math.round(Number(st.aiSize) || 14)));

            status.textContent = lyr && lyr.running
              ? (zh ? ('窗口在跑 · ' + (cfg.layout === 'column' ? '竖排' : '横条') + ' · ' + (cfg.clickThrough ? '穿透中' : '可拖可缩放'))
                    : 'running')
              : (zh ? '窗口没跑（打开「显示歌词窗」或点「试一句」会自动拉起）' : 'not running');
          }

          async function loadSnapshot() {
            try {
              const s = await call('snapshot');
              if (s && s.lyric) { lyr = s.lyric; paint(); }
            } catch (e) { /* 读不到就保持上一次的 */ }
          }

          cardPainters.push(function () { paint(); void loadSnapshot(); });
          return c;
        }

        const lyricCard = buildLyricCard();
        const modelCard = buildModelCard();
        const playerCard = buildPlayerCard();
        const neteaseCard = buildNeteaseCard();
        neteaseCardRef = neteaseCard;
        const kugouCard = buildKugouCard();
        kugouCardRef = kugouCard;
        /* 0.2.68：QQ 音乐卡紧挨在酷狗下面（用户口径：在酷狗的下面做一个 QQ 的窗口）。 */
        const qqCard = buildQQCard();
        const qishuiCard = buildQishuiCard();

        /* 0.2.48：新顺序 —— 天气 / 播放器 / 网易云账号 / 酷狗账号 / QQ 音乐 / 汽水 / 模型来源 / 页脚。 */
        root.append(qweatherCard.el, lyricCard.el, playerCard.el, neteaseCard.el, kugouCard.el, qqCard.el, qishuiCard.el, modelCard.el, foot);

        function paintNote() {
          statusLine.textContent = note ? note.text : '';
          statusLine.className = 'np-model-status' + (note && note.bad ? ' bad' : '');
        }

        function paintChips() {
          chipsBox.innerHTML = '';
          const list = (snap && snap.cloud && snap.cloud.modelList) || [];
          if (!list.length) return;
          chipsBox.append(el('span', 'np-chips-label', t.pickList));
          for (const name of list) {
            const chipEl = ui.chip(name, 'plain');
            chipEl.classList.add('np-playable');
            chipEl.addEventListener('click', () => {
              draft.model = name;
              modelInput.value = name;
            });
            chipsBox.append(chipEl);
          }
        }

        function render() {
          const src = (snap && snap.source) === 'cloud' ? 'cloud' : 'local';

          segHost.innerHTML = '';
          const seg = ui.segmented(
            [{ value: 'local', label: t.local }, { value: 'cloud', label: t.cloud }],
            { value: src, onSelect: (v) => void setSource(v) },
          );
          segHost.append(seg.el);

          // 开关就是这里：选本机，云端整块直接不显示
          cloudBox.hidden = src !== 'cloud';
          localBox.hidden = src === 'cloud';

          const cl = (snap && snap.cloud) || {};
          urlInput.value = draft.url || cl.url || '';
          // Key 永远不回填：只把「已设置 · 尾号」写进占位
          keyInput.value = draft.key;
          keyInput.placeholder = cl.keySet ? `${cl.keyMask}（已设置，留空＝不改）` : t.keyPh;
          modelInput.value = draft.model || cl.model || '';

          const lo = (snap && snap.local) || {};
          localInfo.textContent = lo.model
            ? `${lo.url || '-'}　·　${lo.model}${lo.vram ? `　·　${lo.vram}` : ''}`
            : t.nowNone;

          const mode = snap && snap.mode;
          if (mode === 'cloud') foot.textContent = t.nowCloud((snap.cloud && snap.cloud.model) || '-');
          else if (mode === 'local') foot.textContent = t.nowLocal((snap.local && snap.local.model) || '-');
          else foot.textContent = t.nowNone;

          paintChips();
          paintNote();
          if (typeof playerCard.__setPlayer === 'function') playerCard.__setPlayer(snap && snap.player);
          for (const f of cardPainters) f();
        }

        async function reload() {
          try {
            snap = await call('snapshot');
            draft.url = (snap.cloud && snap.cloud.url) || '';
            draft.model = (snap.cloud && snap.cloud.model) || '';
            render();
          } catch (e) {
            note = { text: e instanceof Error ? e.message : String(e), bad: true };
            paintNote();
          }
        }

        async function setSource(src) {
          if (busy) return;
          busy = true;
          try {
            snap = await call('setSource', { source: src });
            note = null;
            render();
          } catch (e) {
            note = { text: e instanceof Error ? e.message : String(e), bad: true };
            paintNote();
          } finally {
            busy = false;
          }
        }

        async function readModels() {
          if (busy) return;
          busy = true;
          note = { text: t.read + '…' };
          paintNote();
          try {
            const r = await call('listModels', { url: draft.url, key: draft.key });
            if (r && r.models) snap = {...snap, ...r, cloud: {...(r.cloud || {})}};
            if (r && r.ok) note = { text: t.readOk(r.count ?? (r.models || []).length) };
            else note = { text: (r && r.error) || '读不到', bad: true };
            render();
          } catch (e) {
            note = { text: e instanceof Error ? e.message : String(e), bad: true };
            paintNote();
          } finally {
            busy = false;
          }
        }

        async function saveCloud() {
          if (busy) return;
          busy = true;
          try {
            const r = await call('saveCloud', { url: draft.url, key: draft.key, model: draft.model });
            if (r && r.ok) {
              draft.key = '';
              keyInput.value = '';
              snap = r.source ? r : (await call('snapshot'));
              note = { text: t.saved };
              render();
            } else {
              note = { text: (r && r.error) || '保存失败', bad: true };
              paintNote();
            }
          } catch (e) {
            note = { text: e instanceof Error ? e.message : String(e), bad: true };
            paintNote();
          } finally {
            busy = false;
          }
        }

        ctx.root.append(root);
        void reload();
      },
    },

    /**
     * 「设置」页签（0.16.50）：四张折叠卡。
     *
     * 照「大肥鱼语音全能包」那一页的结构：一张卡 = 一个功能块，标题 + 英文小字，
     * 右上 ±，折叠时右侧那行摘要（card.note）仍然可见 —— 收起状态也能一眼看到开着没有。
     * 折叠态由宿主的 ui.foldSheet 存进面板 memo，切页回来还是原来的开合。
     *
     * 老宿主没有 foldSheet 时退回 ui.sheet（平铺），不白屏。
     * 改一项存一项（call('set') 打后端，ctx.persist 落盘），保存成功只重画摘要与控件，
     * 不整页重建 —— 否则正在填的输入框会被清空。
     */
    settings: {
      mount(ctx) {
                const ui = ctx.ui;
        const zh = String(ctx.language ?? 'zh').toLowerCase().startsWith('zh');
        const call = (method, arg) => ctx.invoke(method, [arg ?? {}]);
        const doc = ctx.root.ownerDocument;
        const el = (tag, cls, text) => {
          const node = doc.createElement(tag);
          if (cls) node.className = cls;
          if (text !== undefined && text !== null) node.textContent = text;
          return node;
        };

        /* 0.17.13：默认原文兜底。宿主快照里没带 aiPlayPromptDefault 时（老版本后端、
           字段被裁剪）就用这份本地副本 —— 用户打开设置必须看得见文字，不能空着。 */
        const AI_PLAY_PROMPT_FALLBACK = '点歌。按歌名搜，把这批歌排到歌单最前面，然后从这批的第一首开始连续播放。'
          + '对方明确说"放某首歌""听某首歌"时用它（auto=false，会记次数，同一首点两次会自动加进"我喜欢的音乐"）。'
          + '他说"放几首"但没给歌名时，你自己先挑好再调，并传 auto=true（歌是你选的，不记账）。'
          + '你自己主动挑的歌也必须传 auto=true。'
          + '一次可以给一到多首，会按给的顺序连续播放。'
          + '放好以后只回一句「现在为你播放{歌手}的《{歌名}》」；'
          + '不知道歌手就说「现在为你播放《{歌名}》」。';
        const data = { values: {}, options: {}, known: {}, chainChartNames: '', chainChartMax: 8, texts: {}, quiet: {} };
        const root = el('div', 'np-set');
        const hint = ui.msgline(zh ? '改一项存一项，存完立刻生效，不用重启。' : 'Each change is saved on the spot and takes effect immediately.');
        let note = null;
        let busy = false;

        const GROUPS = [
          {
            id: 'accompany',
            title: zh ? '陪听开关' : 'Companion switches',
            en: 'the three cards',
            desc: zh
              ? '「今天听点什么」下面那三张卡，加上到点出声，全在这张卡里。关掉的那张不调模型、不抓评论、到点也不出声，面板上只留一句「打开单独开关就显示内容」。'
              : 'Every switch behind the three detail cards and the spoken lines.',
            items: [
              { key: 'cardsOn', kind: 'bool' },
              { key: 'showLiked', kind: 'bool', group: 'hear', groupLabel: zh ? '卡② 她听这首歌时 · 下面两项只管这张卡' : 'Card ② only' },
              { key: 'sayBody', kind: 'bool', group: 'hear' },
              { key: 'sayBodyFirst', kind: 'bool', group: 'hear' },
              { key: 'cardFeel', kind: 'bool', group: 'feel', groupLabel: zh ? '卡③ 她听完什么感觉 · 下面只管这张卡' : 'Card ③ only' },
              { key: 'cardComment', kind: 'bool', group: 'comment', groupLabel: zh ? '卡④ 别人怎么说 · 下面只管这张卡' : 'Card ④ only' },
              { key: 'cardCommentPic', kind: 'bool', group: 'comment' },
              { key: 'cardsPreview', kind: 'bool' },
              { key: 'announce', kind: 'bool' },
              /* 0.17.11：安静时间（开始 / 结束 / 开关）。窗口内一句都不出声，
                 自动推歌也不触发；推荐刷新、榜单缓存这些后台动作照常跑。 */
              { key: 'quietStart', kind: 'time', group: 'quiet', groupLabel: zh ? '安静时间 · 起始 / 结束 / 开关（窗口内一句都不出声）' : 'Quiet hours' },
              { key: 'quietEnd', kind: 'time', group: 'quiet' },
              { key: 'quietOn', kind: 'bool', group: 'quiet' },
            ],
          },
          {
            id: 'ai',
            title: zh ? 'AI 设置' : 'AI behaviour',
            en: 'AI takeover',
            desc: zh
              ? '随机播放的请求怎么处理，以及榜单变动时的主动开口。'
              : 'Random-play handling and chart-rise announcements.',
            items: [
              /* 2026-12-09（用户口径）：榜动播报的开关与次数放到这张卡最上面。
                 以前只在 config.json 里，界面上找不到。 */
              { key: 'chartRise', kind: 'bool' },
              { key: 'chartRisePerHour', kind: 'int' },
              { key: 'aiRandomChain', kind: 'bool' },
              /* 0.17.10：发给 AI 的前置语句（netease_play 的工具说明）改成可写。
                 默认原文当占位符，清空即回默认。 */
              { key: 'aiPlayPrompt', kind: 'text', rows: 8 },
            ],
          },
          /* 0.16.58：接力点歌单独一张卡（原来只有一个小勾挂在「此刻设置」末尾）。
             这里的项和卡②③④ 一样用分组小方框圈起来，以后继续往里加就行。 */
          {
            id: 'chain',
            title: zh ? '接力点歌' : 'Chain the next song',
            en: 'chaining',
            desc: zh
              ? '这首歌快放完时，她把下一首也挑好递过来，一首接一首。只在你「接受了她推的那首」之后才接 —— 你自己叫她放的歌、程序自己放的，一律不接。递出一首之后会立刻刷新推荐，再从新推荐里读下一首。'
              : 'She hands over the next song before this one ends. Only after you accept a song she offered; songs you asked for never chain.',
            items: [
              { key: 'chainPick', kind: 'bool' },
              /* 0.17.33：接力挑歌的来源二选一（用户口径：点一个开，另一个自动关）。
                 「今天听点什么」= 卡① 推荐名单；「按天气听点什么」= 卡片5 天气名单。
                 自动接力这一路完全跟着这个开关走，播报那一句也跟着换。 */
              {
                key: 'chainSource',
                kind: 'choice',
                options: [
                  { value: 'reco', label: zh ? '今天听点什么' : 'Daily card' },
                  { value: 'wx', label: zh ? '按天气听点什么' : 'Weather card' },
                ],
              },
              /* 0.16.89：接力那声「即将播放…」单独一个勾（用户口径：语音播报要能关） */
              { key: 'chainSpeak', kind: 'bool' },
              /* 0.1.36（用户口径）：「从哪几个榜里挑歌」从这张卡搬走了 ——
                 搬去「模型」页新加的「播放器」卡（榜单是给选歌用的，跟播放器是一件事）。
                 这里不再画，键还是 chainCharts，两处不会各存一份。 */
              { key: 'chainPlaylist', kind: 'bool', group: 'recoList', groupLabel: zh ? '接力落进「AI 推荐歌单」· 下面三项只管这张歌单' : 'The AI playlist' },
              { key: 'chainClearDaily', kind: 'bool', group: 'recoList' },
              { key: 'chainClearHour', kind: 'int', group: 'recoList' },
              /* 0.16.86：原来「此刻设置」那一整组搬进来了（用户 2026-11-23 要求「整组过去，打个括号」）。
              这四项还是用 group 打一个括号圈住，一眼看得出它们是一整块，不是接力本身的项。 */
              { key: 'selfPick', group: 'idle', groupLabel: zh ? '此刻设置（整块从上面挪进来的）' : 'While idle', kind: 'bool' },
              { key: 'idleFirstMin', group: 'idle', kind: 'int' },
              { key: 'idleRepeatMin', group: 'idle', kind: 'int' },
              { key: 'askTwoOnly', group: 'idle', kind: 'bool' },
              ],
          },
          {
            id: 'music',
            title: zh ? '听歌设置' : 'Listening',
            en: 'playlists & client',
            desc: zh
              ? '歌单、加喜欢、以及跟网易云客户端打交道的方式（仅选择网易云客户端时有效）。数据库和出声软件那一摊在第④张卡里。'
              : 'Playlists, favourites, and how she talks to the client (NetEase client only).',
            items: [
              { key: 'playlist', kind: 'select' },
              { key: 'autoFav', kind: 'bool' },
              { key: 'favThreshold', kind: 'int' },
              { key: 'allowRestart', kind: 'bool' },
              /* 0.1.30（用户口径）：只去掉「网易云调试端口（CDP）」这一项 —— 端口固定 9229，不再让人填。
                 「允许脚本重启网易云」那个开关保留，行为不变。 */
              /* 4.0.37（用户口径 2026-12-21）：客户端路径两项（clientExe / qqClientPath）都搬到
                 「模型」页对应的账号卡里了 —— 这张卡在「播放器 ≠ 网易云客户端」时整卡收起，
                 放在这里等于看不见，QQ 用户根本找不到。 */
            ],
          },
          {
            id: 'store',
            title: zh ? '模型与语音' : 'Model & voice',
            en: 'models & tts',
            desc: zh
              ? '聊天模型从哪来、用哪个，以及用哪种方式出声。向量服务已经单独放到下一张卡，和这里的「模型来源」互不影响。'
              : 'Where the chat model comes from, which one to use, and how she speaks. Embeddings now have their own card and are independent of this source switch.',
            items: [
              /* 4.0.31（用户口径 2026-12-15）：「跟随当前已加载模型」放到这张卡最上面第一条。 */
              { key: 'followLoadedModel', kind: 'bool' },
              { key: 'modelSource', kind: 'select' },
              /* 4.0.36（用户口径 2026-12-19）：本机聊天这几项单独框起来，
                 明确只在本机来源时有效；向量服务已经搬到下面独立的第④张卡。 */
              { key: 'vramMode', kind: 'select', group: 'localChat', groupLabel: zh ? '本机聊天 · 仅“模型来源 = 本机 Ollama”时有效' : 'Local chat only' },
              { key: 'chatModel', kind: 'select', group: 'localChat' },
              /* 0.1.07：选项不再写死，改成从后端登记表（settingsOptions.ttsEngine）取，
                 以后加引擎只改后端一处。音色紧跟引擎后面，地址放最后。
                 0.1.08（用户口径）：音色框只在「这一路真有多个音色可选」时才出现 ——
                 选 GPT-SoVITS 时它只有一项（随语音包配置），画出来是废的，直接不画；
                 地址框同理，引擎标了不需要地址的不画。 */
              {
                key: 'ttsEngine',
                kind: 'choice',
                optionsKey: 'ttsEngine',
              },
              { key: 'ttsVoice', kind: 'select', showIf: (_v, o) => o.ttsVoicePickable === true },
              { key: 'ttsUrl', kind: 'line', showIf: (_v, o) => o.ttsUrlNeeded !== false },
            ],
          },
          {
            id: 'embed',
            title: zh ? '向量服务（独立）' : 'Embedding service',
            en: 'vector / embeddings',
            desc: zh
              ? '只给「今天听点什么」推荐、相似度、AI 点歌用。它始终走本机 Ollama，和上面「模型来源」选本机还是云端无关；就算聊天切到云端，这里也要留着。'
              : 'Used only for recommendations, similarity and AI song picking. Always local Ollama; independent of the chat model source.',
            items: [
              { key: 'ollamaUrl', kind: 'line' },
              { key: 'embedModel', kind: 'select' },
            ],
          },
        ];

        /**
         * 第 5 张卡「提示词」（0.16.52）。
         *
         * 三张卡每次开口都是同一套开头和结尾，听多了会腻。这里把「说之前怎么引导」
         * 和「说完要求什么（字数、别复述歌词）」拆出来让人自己写；歌词、歌名、热评原文
         * 还是程序拼，所以他改不到数据，只能改腔调。
         * 0.16.91：输入框里**预填**的就是程序默认原文（不再是灰字 / 空格子），可以直接在上面改；
         * 改回和默认一模一样再保存，仍然算「用默认」，不会被记成自定义。
         * 这张卡不「改一项存一项」：六段长文本边打边存太闹，攒好点一次「保存」。
         */
        const PROMPT_SECTIONS = [
          {
            id: 'hear',
            title: zh ? '② 她听这首歌时' : '② When she hears it',
            desc: zh
              ? '程序把歌词塞进来，她说一个画面或一种情绪。字数那类硬要求留在「结尾」，不然容易只吐半句。'
              : 'Program inserts the lyric; you say what comes before and after.',
            head: 'promptHearHead',
            headLabel: zh ? '开头怎么说（引导她的角度）' : 'Opening (the angle)',
            tail: 'promptHearTail',
            tailLabel: zh ? '结尾怎么要求（字数 / 不许做什么 / 输出格式）' : 'Requirements (length, format, bans)',
          },
          {
            id: 'feel',
            title: zh ? '③ 她听完什么感觉' : '③ What it felt like',
            desc: zh
              ? '引一句歌词写「感觉：…」再给一个「喜欢/一般/不喜欢」。本机和云端默认不一样，你写过就用你写的。'
              : 'A lyric, a feeling line, and a like/so-so/no verdict.',
            head: 'promptFeelHead',
            headLabel: zh ? '开头怎么说（引导她的角度）' : 'Opening (the angle)',
            tail: 'promptFeelTail',
            tailLabel: zh ? '结尾怎么要求（两行格式 / 字数 / 不许做什么）' : 'Requirements (two lines, length, bans)',
          },
          {
            id: 'comment',
            title: zh ? '④ 别人怎么说' : '④ What others say',
            desc: zh
              ? '程序把一条热评原文塞进来，她再说两三句自己的看法。想改她的腔调，改这里就行。'
              : 'Program inserts one hot comment; she replies with her own take.',
            head: 'promptCommentHead',
            headLabel: zh ? '开头怎么说（引导她的角度）' : 'Opening (the angle)',
            tail: 'promptCommentTail',
            tailLabel: zh ? '结尾怎么要求（开头词 / 字数 / 不许做什么）' : 'Requirements (opening word, length, bans)',
          },
        ];

        /** 0.16.96：标题与说明一律按 ID 从 data.texts 取（后端 strings.js 是唯一来源）。
         * 取不到就退回条目里残留的 _title / _desc（理论上已经没有），再退回空串。 */
        const lore = (it, f) => (data.texts && data.texts['set.' + it.key + '.' + f]) || it['_' + f] || '';

        /** 建卡：有 foldSheet 就折叠（默认收起），没有就平铺。 */
        const card = (g) => {
          const opts = { title: g.title, en: g.en, desc: g.desc, defaultOpen: g.open === true };
          const fold = ui.foldSheet;
          if (typeof fold === 'function') return fold.call(ui, 'set-' + g.id, opts);
          return ui.sheet(opts);
        };

        /** 一行：左边标题，右边控件，下面一行灰字说明。 */
        const row = (it) => {
          const line = el('div', 'np-setrow');
          const head = el('div', 'np-sethead');
          head.append(el('div', 'np-setlabel', lore(it, 'title')));
          line.append(head);
          const noteText = lore(it, 'desc');
          if (noteText) line.append(el('p', 'np-muted np-setnote', noteText));
          return line;
        };

        const ctrls = new Map();   // key -> { sync(value, enabled) }
        const cards = [];
        /* 0.2.52：分组小方框也留个索引（group id -> 框），变灰时要能只灰一组 */
        const subgroups = new Map();
        const pInputs = new Map(); // 提示词 key -> textarea
        let promptCard = null;     // 第 5 张卡的句柄（摘要单独刷）
        let dirty = false;         // 提示词有没有还没保存的改动

        const makeControl = (it, line) => {
          const value = data.values[it.key];
          /* 0.17.33：二选一（互斥）。点一个就把另一个的「开」去掉 —— 只存一个值，
             不用两个布尔各存一份，省得以后出现「两个都开」。 */
          if (it.kind === 'choice') {
            const wrap = el('div', 'np-choice');
            const btns = [];
            /* 0.1.02：原来这里写死 chainSource 的两个值（wx/reco），加第三个二选一就会串。
               现在按 options 自己的 value 画，值不认识就落到第一个选项。
               0.1.07：也可以给 optionsKey，从快照的 options 表里取（引擎登记表在后端）。 */
            const opts = Array.isArray(it.options) ? it.options
              : ((data.options && Array.isArray(data.options[it.optionsKey])) ? data.options[it.optionsKey] : []);
            const normV = (v) => (opts.some((o) => o.value === v) ? v : (opts[0] && opts[0].value));
            const paintSel = (v) => {
              const nv = normV(v);
              for (const b of btns) b.el.classList.toggle('on', b.value === nv);
            };
            const commit = (v, n = 0) => {
              if (busy && n < 10) { setTimeout(() => commit(v, n + 1), 300); return; }
              void save(it.key, v);
              /* 0.17.62（用户口径）：切到「按天气听点什么」时，第一次开口不到 5 分钟的，
                 直接顶成 5 分钟并存下去（天气名单/向量还没算完，早问没用）。 */
              if (it.key === 'chainSource' && v === 'wx') {
                const cur = Number(data.values.idleFirstMin);
                if (!Number.isFinite(cur) || cur < 5) {
                  data.values.idleFirstMin = 5;
                  const ctl = ctrls.get('idleFirstMin');
                  if (ctl && typeof ctl.sync === 'function') ctl.sync(5);
                  void save('idleFirstMin', 5);
                }
                const ctl2 = ctrls.get('idleFirstMin');
                if (ctl2 && typeof ctl.sync === 'function') ctl2.sync(Number(data.values.idleFirstMin));
              }
            };
            for (const one of opts) {
              const b = ui.button(one.label, {
                size: 'sm',
                variant: 'plain',
                onClick: () => { paintSel(one.value); commit(one.value); },
              });
              b.classList.add('np-choice-btn');
              btns.push({ value: one.value, el: b });
              wrap.append(b);
            }
            paintSel(data.values[it.key]);
            ctrls.set(it.key, { sync: (v) => paintSel(v) });
            return wrap;
          }
          if (it.kind === 'bool') {
            const box = ui.checkbox('', {
              checked: value === true,
              onChange: (v) => void save(it.key, v),
            });
            box.input.setAttribute('aria-label', lore(it, 'title'));
            const wrap = el('div', 'switchbox');
            wrap.append(box.el);
            ctrls.set(it.key, { sync: (v, enabled) => { box.setChecked(v === true); box.input.disabled = enabled === false; } });
            return wrap;
          }
          if (it.kind === 'int') {
            /* 0.17.62（用户口径）：天气源时「安静多少分钟后开口」最少 5 分钟 ——
               输入框直接给 min=5，填 1~4 一律顶到 5 再存。其他数字项不受影响。 */
            const isFirstAsk = it.key === 'idleFirstMin';
            const floor = () => (isFirstAsk && data.values.chainSource === 'wx' ? 5 : 1);
            const inp = ui.input({
              type: 'number',
              cls: 'mono np-num',
              value: value == null ? '' : String(value),
              onChange: (v) => {
                let n = Number(v);
                if (!Number.isFinite(n)) return;
                const min = floor();
                if (n < min) n = min;
                if (String(n) !== String(v)) inp.value = String(n);
                data.values[it.key] = n;
                void save(it.key, n);
              },
            });
            if (isFirstAsk) inp.setAttribute('min', String(floor()));
            ctrls.set(it.key, {
              sync: (v, enabled) => {
                inp.value = v == null ? '' : String(v);
                if (isFirstAsk) inp.setAttribute('min', String(floor()));
                /* 0.2.52：数字框也要能真的禁用（「几点清零」跟着播放器变灰） */
                inp.disabled = enabled === false;
              },
            });
            return inp;
          }
          /* 0.17.10：长文本（发给 AI 的前置语句）。0.17.14 起改成「保存 / 取消 / 设为默认」
             三个按钮，不再边打边存 —— 有「取消」就必须能真的撤销，自动存会让它失效。 */
          if (it.kind === 'text') {
            const def = String((it.key === 'aiPlayPrompt')
              ? (data.aiPlayPromptDefault || AI_PLAY_PROMPT_FALLBACK)
              : ((data.promptDefaults && data.promptDefaults[it.key]) || ''));
            const ta = doc.createElement('textarea');
            ta.className = 'np-prompt mono';
            ta.rows = Number(it.rows) || 6;
            ta.spellcheck = false;
            ta.placeholder = def;
            ta.title = def;
            // 0.17.12（用户口径：默认文本放进去，让知道怎么改）：没自定义过时直接把默认原文
            // 填进框里，而不是只留一行灰字 —— 看着就知道从哪句开始改。
            ta.value = (typeof value === 'string' && value.trim()) ? value : def;

            const wrap = el('div', 'np-promptwrap');
            wrap.append(ta);
            const bar = el('div', 'np-promptbar');
            bar.append(
              ui.button(zh ? '保存' : 'Save', { size: 'sm', variant: 'primary', onClick: () => void save(it.key, ta.value) }),
              ui.button(zh ? '取消' : 'Cancel', { size: 'sm', variant: 'plain', onClick: () => {
                const saved = data.values[it.key];
                ta.value = (typeof saved === 'string' && saved.trim()) ? saved : def;
                note = { text: zh ? '已取消，框里回到最近一次保存的内容。' : 'Reverted.' };
                paint();
              } }),
              ui.button(zh ? '设为默认' : 'Defaults', { size: 'sm', variant: 'plain', onClick: () => {
                ta.value = def;
                void save(it.key, '');
              } }),
            );
            wrap.append(bar);

            ctrls.set(it.key, { sync: (v) => {
              const s = typeof v === 'string' && v.trim() ? v : def;
              if (ta.value !== s && doc.activeElement !== ta) ta.value = s;
            } });
            return wrap;
          }
          /* 0.17.11：HH:MM（安静时间的开始 / 结束）。只收 24 小时制的「23:00」「7:30」，
             写错就退回上一次的值，不让一个手滑把整晚静音搞成 0000。 */
          if (it.kind === 'time') {
            const norm = (v) => {
              const m = /^([01]?\d|2[0-3])\s*[:：]\s*([0-5]\d)$/.exec(String(v == null ? '' : v).trim());
              if (!m) return '';
              return `${String(Number(m[1])).padStart(2, '0')}:${m[2]}`;
            };
            let last = norm(value) || '';
            const inp = ui.input({
              type: 'text',
              cls: 'mono np-time',
              value: String(value == null ? '' : value),
              placeholder: 'HH:MM',
              onChange: (v) => {
                const n = norm(v);
                if (!n) {
                  inp.value = last;
                  note = { text: zh ? '时间要写成 HH:MM（24 小时制，例如 23:00）。' : 'Use HH:MM (24h).', bad: true };
                  paint();
                  return;
                }
                last = n;
                inp.value = n;
                void save(it.key, n);
              },
            });
            inp.maxLength = 5;
            ctrls.set(it.key, { sync: (v) => {
              const n = norm(v);
              last = n || last;
              if (doc.activeElement !== inp) inp.value = String(v == null ? '' : v);
            } });
            return inp;
          }
          /* 多选（0.16.60）：按钮显示「已选 N 个 · 热歌榜、飙升榜 ›」，点开在下面展成
             七组可勾列表。没用宿主 select —— 那是单选的；也没做「三个下拉」，那要存三个值。
             展开区挂在整行末尾（文档流），不做浮层：卡片有自己的 overflow，浮层会被裁。 */
          if (it.kind === 'multi') {
            const groups = Array.isArray(data.options[it.key]) ? data.options[it.key] : [];
            const maxN = Number(data.chainChartMax) || 8;
            const wrap = el('div', 'np-multi');
            const btnEl = el('button', 'np-btn np-multi-btn');
            btnEl.type = 'button';
            const panel = el('div', 'np-multi-panel');
            panel.hidden = true;
            const boxes = [];

            const readIds = () => String(data.values[it.key] ?? '')
              .split(/[,，、\s]+/).map((s) => s.trim()).filter(Boolean);
            const labelOf = (id) => {
              for (const g of groups) {
                const hit = (g.items || []).find((x) => x.value === id);
                if (hit) return hit.label;
              }
              return '';
            };
            const setBtn = (ids) => {
              if (!ids.length) {
                btnEl.textContent = zh ? '一个都没勾（按默认两个榜） ›' : 'none (defaults) ›';
                return;
              }
              const names = ids.map(labelOf).filter(Boolean);
              const head = names.slice(0, 2).join('、');
              btnEl.textContent = zh
                ? `已选 ${ids.length} 个 · ${head}${names.length > 2 ? ' 等' : ''} ›`
                : `${ids.length} selected ›`;
            };
            const syncBoxes = (ids) => {
              for (const b of boxes) b.setChecked(ids.includes(b.id));
            };
            /**
             * 勾完就存。`save` 有 busy 闸（一次只写一项），连点两下时第二个勾会被吞掉 ——
             * 界面勾着、盘上没存，这种「勾了没反应」最难查，所以这里排队重试。
             */
            const commit = (ids, n = 0) => {
              if (busy && n < 10) {
                setTimeout(() => commit(ids, n + 1), 300);
                return;
              }
              void save(it.key, ids.join(','));
            };

            for (const g of groups) {
              const gtitle = el('div', 'np-multi-g', g.label);
              panel.append(gtitle);
              for (const one of g.items || []) {
                const box = ui.checkbox(one.label, {
                  checked: false,
                  onChange: (on) => {
                    const ids = readIds();
                    let next;
                    if (on) {
                      if (ids.includes(one.value)) return;
                      if (ids.length >= maxN) {
                        note = { text: zh ? `最多勾 ${maxN} 个榜，再多算推荐就慢得没法用了。` : `Up to ${maxN} charts.`, bad: true };
                        paint();
                        box.setChecked(false);
                        return;
                      }
                      next = [...ids, one.value];
                    } else {
                      next = ids.filter((x) => x !== one.value);
                      if (!next.length) {
                        note = { text: zh ? '至少要留一个榜 —— 全不勾就按默认两个榜算。' : 'Keep at least one chart.', bad: true };
                        paint();
                        box.setChecked(true);
                        return;
                      }
                    }
                    void commit(next);
                  },
                });
                const itemRow = el('div', 'np-multi-item');
                itemRow.append(box.el);
                panel.append(itemRow);
                boxes.push({ id: one.value, setChecked: (v) => box.setChecked(v) });
              }
            }

            btnEl.addEventListener('click', (e) => {
              if (e && e.preventDefault) e.preventDefault();
              panel.hidden = !panel.hidden;
              wrap.classList.toggle('open', !panel.hidden);
            });

            wrap.append(btnEl);
            if (line) line.append(panel);
            const ids0 = readIds();
            setBtn(ids0);
            syncBoxes(ids0);
            ctrls.set(it.key, { sync: (v) => {
              const ids = String(v ?? '').split(/[,，、\s]+/).map((s) => s.trim()).filter(Boolean);
              setBtn(ids);
              syncBoxes(ids);
            } });
            return wrap;
          }
          if (it.kind === 'select') {
            const opts = Array.isArray(data.options[it.key]) && data.options[it.key].length
              ? data.options[it.key]
              : [{ value: '', label: zh ? '（没有可选项）' : '(none)' }];
            const sel = ui.select({
              cls: 'np-sel',
              options: opts,
              value: value == null ? '' : String(value),
              onChange: (v) => void save(it.key, v),
            });
            /* 4.0.29：模型那两个下拉要能「检测完就地换一批选项」（chatModel / embedModel）。
               原来 options 只在建控件时读一次，重扫完不重建就看不到新装的模型。 */
            const paintOpts = (list) => {
              const arr = Array.isArray(list) && list.length
                ? list
                : [{ value: '', label: zh ? '（没有可选项）' : '(none)' }];
              const node = (sel && sel.el) ? sel.el : sel;
              if (!node) return;
              try {
                const frag = doc.createDocumentFragment();
                for (const o of arr) {
                  const op = doc.createElement('option');
                  op.value = String(o.value);
                  op.textContent = String(o.label);
                  frag.appendChild(op);
                }
                if (node.replaceChildren) node.replaceChildren(frag);
                else {
                  while (node.firstChild) node.removeChild(node.firstChild);
                  node.appendChild(frag);
                }
                const cv = data.values[it.key];
                node.value = cv == null ? '' : String(cv);
              } catch { /* 换不动就保持旧选项，不影响保存 */ }
            };
            ctrls.set(it.key, {
              sync: (v) => { const node = (sel && sel.el) ? sel.el : sel; if (node) node.value = v == null ? '' : String(v); },
              setOptions: paintOpts,
            });
            return sel;
          }
          /* 0.1.02（用户口径）：地址 / 路径这类框压成单行高。 */
          const ADDR_KEYS = new Set(['ollamaUrl', 'ttsUrl', 'clientExe', 'qwApiHost']);
          const inp = ui.input({
            cls: ADDR_KEYS.has(it.key) ? 'mono np-addr' : 'mono',
            value: value == null ? '' : String(value),
            onChange: (v) => void save(it.key, v),
          });
          ctrls.set(it.key, { sync: (v) => { inp.value = v == null ? '' : String(v); } });
          return inp;
        };

        /** 每张卡右侧那行摘要：折叠着也看得到「现在是开是关」。 */
        const summary = (id) => {
          const v = data.values;
          if (id === 'accompany') {
            if (v.cardsOn !== true) return zh ? '陪听：全部关闭' : 'cards: all off';
            // 卡② 两个勾只要有一个开着，这张卡就算在开
            const hear2 = (v.showLiked === true || v.sayBody === true) ? 1 : 0;
            const sub = hear2 + ['cardFeel', 'cardComment', 'cardsPreview'].filter((k) => v[k] === true).length;
            return zh
              ? `陪听：开 · 三张卡 ${sub}/4 · 出声：${v.announce === true ? '开' : '关'}`
              : `cards: ${sub}/4 · voice: ${v.announce === true ? 'on' : 'off'}`;
          }
          if (id === 'idle') {
            return zh
              ? `自选：${v.selfPick === true ? '开' : '关'} · ${v.idleFirstMin} 分钟开口`
              : `pick: ${v.selfPick === true ? 'on' : 'off'} · ${v.idleFirstMin} min`;
          }
          // 0.16.58：接力点歌单独一张卡了，摘要也搬过来
          if (id === 'chain') {
            if (v.chainPick !== true) return zh ? '接力：关' : 'chain: off';
            const charts = data.chainChartNames || '';
            const list = v.chainPlaylist === true
              ? (zh
                ? `落进「AI 推荐歌单」（仅网易云客户端有效）${v.chainClearDaily === true ? `· 每天 ${v.chainClearHour} 点清零` : ''}`
                : `into the AI playlist (NetEase client only)${v.chainClearDaily === true ? ` · cleared at ${v.chainClearHour}:00` : ''}`)
              : (zh ? '推荐页点了也走默认歌单' : 'picks go to the default playlist');
            return zh
              ? `接力：开 · 来源：${v.chainSource === 'wx' ? '按天气听点什么' : '今天听点什么'}（只刷新这一张） · 播报：${v.chainSpeak === false ? '关' : '开'} · 榜：${charts} · ${list}`
              : `chain: on · from: ${v.chainSource === 'wx' ? 'weather card' : 'daily card'} (only this one refreshes) · announce: ${v.chainSpeak === false ? 'off' : 'on'} · charts: ${charts} · ${list}`;
          }
          if (id === 'music') {
            const name = data.playlistName || (v.playlist ? String(v.playlist) : (zh ? '默认歌单' : 'default'));
            return zh
              ? `歌单：${name} · 加喜欢：${v.autoFav === true ? `满 ${v.favThreshold} 次` : '关'} · 仅网易云客户端时有效`
              : `list: ${name} · fav: ${v.autoFav === true ? 'on' : 'off'} · NetEase client only`;
          }
          if (id === 'store') {
            const src = v.modelSource === 'cloud' ? (zh ? '云端' : 'cloud') : (zh ? '本机' : 'local');
            const m = src === (zh ? '云端' : 'cloud') ? (data.cloudModel || '') : (v.chatModel || '');
            return zh
              ? `${src}${m ? ' · ' + m : ' · 没选模型'} · 出声：${v.ttsUrl ? '已配' : '未配'}`
              : `${src}${m ? ' · ' + m : ' · no model'} · tts: ${v.ttsUrl ? 'set' : 'none'}`;
          }
          if (id === 'embed') {
            return zh
              ? `向量：${v.embedModel || '没选模型'} · 地址：${v.ollamaUrl || '默认 127.0.0.1:11434'} · 只影响推荐 / 相似度 / AI 点歌`
              : `embed: ${v.embedModel || 'none'} · ${v.ollamaUrl || 'default 127.0.0.1:11434'}`;
          }
          return '';
        };

        /** 六段里已经自己写过几段（空 = 用默认，所以只数非空）。 */
        const promptCount = () => PROMPT_SECTIONS.reduce(
          (n, s) => n + [s.head, s.tail].filter((k) => String(data.values[k] ?? '').trim()).length,
          0,
        );

        /** 提示词卡右上那行摘要：折叠着也能看出「改了没存 / 改了几段」。 */
        const promptNote = () => {
          const base = zh ? `已自定义 ${promptCount()}/6 段` : `${promptCount()}/6 custom`;
          return dirty ? (zh ? `未保存 · ${base}` : `unsaved · ${base}`) : base;
        };

        /** 输入时只刷这张卡的摘要，别整页 sync —— 否则正在别的框里打字会被拽回旧值。 */
        const touchPrompt = () => {
          dirty = true;
          if (promptCard) promptCard.note.textContent = promptNote();
        };

        const btn = (label, cls, fn) => {
          const b = doc.createElement('button');
          b.type = 'button';
          b.className = 'np-btn' + (cls ? ' ' + cls : '');
          b.textContent = label;
          b.addEventListener('click', fn);
          return b;
        };

        /** 某一格的程序默认原文（预填和「改没改」的比对都用它）。 */
        const pDefault = (key) => String((data.promptDefaults && data.promptDefaults[key]) || '');

        /**
         * 把值填回输入框（首次建卡、取消、存完都用这一处）。
         * 0.16.91（第 144 节）：没存过自定义值的格子**填默认原文**，不再是空格子 ——
         * 用户要的是「照着现在默认的改」，不是「全部重新输入一遍」。
         */
        function fillPrompts() {
          for (const [key, ta] of pInputs) ta.value = String(data.values[key] ?? '') || pDefault(key);
          dirty = false;
          if (promptCard) promptCard.note.textContent = promptNote();
        }

        /**
         * 收六格的值交给 setMany。
         * 和默认原文一样（包括「改完又改回去」）就交空串 —— 仍是「用默认」：
         * 既不占自定义名额，将来默认换了也跟着换。
         */
        const collectPrompts = () => {
          const items = [];
          for (const [key, ta] of pInputs) {
            const v = String(ta.value || '');
            items.push({ key, value: v.trim() === pDefault(key).trim() ? '' : v });
          }
          return items;
        };

        /** 六段一起落盘（setMany），空串 = 回到默认。半套写进去的情况不会发生。 */
        async function writePrompts(items, okText) {
          if (busy) return;
          busy = true;
          try {
            const r = await call('setMany', { items });
            if (r && r.ok) {
              data.values = r.values;
              data.promptDefaults = r.promptDefaults || data.promptDefaults;
              data.aiPlayPromptDefault = r.aiPlayPromptDefault || data.aiPlayPromptDefault || '';
              note = { text: okText };
              fillPrompts();
              paint();
            } else {
              note = { text: (r && r.error) || (zh ? '没保存上' : 'not saved'), bad: true };
              paint();
            }
          } catch (e) {
            note = { text: e instanceof Error ? e.message : String(e), bad: true };
            paint();
          } finally {
            busy = false;
          }
        }

        /** 建第 5 张卡：三组 ×（开头 + 结尾），底下保存 / 取消 / 还原默认。 */
        function buildPromptCard() {
          const opts = {
            title: zh ? '提示词' : 'Prompts',
            en: 'what she is told',
            desc: zh
              ? '三张卡每次开口都是同一个腔调，听多了会腻 —— 这里可以自己改开头和结尾。框里已经是程序原来的默认，直接在框里改就行（不用先把字删光重打）；改回和默认一样也仍算用默认。改完点「保存」才生效。'
              : 'Every box comes pre-filled with the built-in default, so you edit it in place. Leaving it unchanged still counts as using the default.',
            defaultOpen: false,
          };
          const c = typeof ui.foldSheet === 'function'
            ? ui.foldSheet.call(ui, 'set-prompt', opts)
            : ui.sheet(opts);

          for (const s of PROMPT_SECTIONS) {
            const box = el('div', 'np-promptbox');
            box.append(el('div', 'np-prompttitle', s.title));
            if (s.desc) box.append(el('p', 'np-muted np-setnote', s.desc));
            for (const [key, label, rows] of [[s.head, s.headLabel, 2], [s.tail, s.tailLabel, 4]]) {
              const field = el('div', 'np-promptfield');
              field.append(el('div', 'np-muted np-promptsublabel', label));
              const ta = doc.createElement('textarea');
              ta.className = 'np-prompt mono';
              ta.rows = rows;
              ta.spellcheck = false;
              const def = (data.promptDefaults && data.promptDefaults[key]) || '';
              ta.placeholder = def;
              ta.title = def;
              ta.addEventListener('input', touchPrompt);
              field.append(ta);
              pInputs.set(key, ta);
              box.append(field);
            }
            c.body.append(box);
          }

          const bar = el('div', 'np-promptbar');
          bar.append(
            btn(zh ? '保存' : 'Save', 'primary', () => void writePrompts(
              collectPrompts(),
              zh ? '提示词已保存，下一次生成就用新的。' : 'Saved. Next line uses it.',
            )),
            btn(zh ? '取消' : 'Cancel', '', () => {
              fillPrompts();
              note = { text: zh ? '已取消，输入框回到保存过的值。' : 'Reverted to saved values.' };
              paint();
            }),
            btn(zh ? '还原默认' : 'Defaults', 'ghost', () => void writePrompts(
              PROMPT_SECTIONS.flatMap((s) => [{ key: s.head, value: '' }, { key: s.tail, value: '' }]),
              zh ? '已恢复默认，六段都回到程序原文。' : 'All six back to defaults.',
            )),
          );
          c.body.append(bar);
          fillPrompts();   // 先备好值，避免首屏一闪是空的
          return c;
        }

        const paint = () => {
          for (const { g, card: c } of cards) {
            c.note.textContent = summary(g.id);
          }
          /* 0.1.37（用户口径）：「听歌设置」这张卡只对网易云客户端有效 ——
             选了酷狗 / MPV 之后整卡变灰、点不了、选不了，而且**自动缩小**（只留标题行）。
             判定由后端 playerSnapshot().dim.listeningCard 给，前端不自己算。
             配置值一个都不动，切回网易云客户端立刻恢复可编辑。 */
          const plDim = (data.player && data.player.dim) || {};
          const musicEntry = cards.find((x) => x.g.id === 'music');
          if (musicEntry) {
            const dimOn = plDim.listeningCard === true;
            musicEntry.card.el.classList.toggle('np-dim', dimOn);
            musicEntry.card.el.title = dimOn
              ? (zh ? '这份设置只对「网易云客户端」有效，现在选的播放器用不上它' : 'Only applies to the NetEase client')
              : '';
            if (dimOn) {
              if (!musicEntry.card.__shrunk && musicEntry.card.body) {
                musicEntry.card.__prevHidden = musicEntry.card.body.hidden;
                musicEntry.card.body.hidden = true;
                musicEntry.card.__shrunk = true;
              }
            } else if (musicEntry.card.__shrunk) {
              musicEntry.card.body.hidden = musicEntry.card.__prevHidden === true;
              musicEntry.card.__shrunk = false;
            }
          }
          if (promptCard) promptCard.note.textContent = promptNote();
          // 总闸关掉时，四个子项置灰 —— 一眼看出「现在点了也没用」。
          const gate = data.values.cardsOn === true;
          const GATED = ['showLiked', 'sayBody', 'sayBodyFirst', 'cardFeel', 'cardComment', 'cardCommentPic', 'cardsPreview'];
          for (const key of GATED) {
            const s = ctrls.get(key);
            if (s) s.sync(data.values[key], gate);
          }
          for (const [key, s] of ctrls) {
            if (GATED.includes(key)) continue;
            s.sync(data.values[key], true);
          }
          /* 0.2.52（用户口径）：接力卡里「接力落进 AI 推荐歌单」那一组，只在选「网易云客户端」时可用 ——
             它写的是网易云账号里的歌单，走客户端那条链路；换 MPV / 酷狗就是勾了也白勾。
             只灰这一组（不动整张接力卡），三个控件真禁用，鼠标和 Tab 都进不去。
             必须放在上面那圈 sync 之后，否则会被 `sync(v, true)` 又点亮。 */
          {
            const recoOn = plDim.chainPlaylistGroup === true;
            const box = subgroups.get('recoList');
            if (box) {
              box.classList.toggle('np-dim', recoOn);
              box.title = recoOn
                ? (zh
                  ? '这张歌单只有「网易云客户端」在用：MPV 放的是自己的队列，不读客户端歌单；酷狗客户端也管不了歌单。现在选的播放器上，这三项勾了也不生效。'
                  : 'Only the NetEase client uses this playlist. MPV plays its own queue and Kugou cannot touch playlists, so these three do nothing here.')
                : '';
            }
            for (const key of ['chainPlaylist', 'chainClearDaily', 'chainClearHour']) {
              const s = ctrls.get(key);
              if (s) s.sync(data.values[key], !recoOn);
            }
          }
          hint.textContent = note && note.text ? note.text : (zh ? '改一项存一项，存完立刻生效，不用重启。' : 'Each change is saved on the spot.');
          hint.classList.toggle('bad', !!(note && note.bad));
        };

        async function reload() {
          try {
            const r = await call('snapshot');
            if (!r || !r.values) throw new Error((r && r.error) || '读不到设置');
            data.values = r.values;
            data.options = r.options || {};
            data.known = r.known || {};
            data.playlistName = r.playlistName || '';
            data.chainChartNames = r.chainChartNames || '';
            data.chainChartMax = r.chainChartMax || data.chainChartMax;
            data.promptDefaults = r.promptDefaults || data.promptDefaults || {};
            data.aiPlayPromptDefault = r.aiPlayPromptDefault || data.aiPlayPromptDefault || '';
            data.texts = r.texts || data.texts || {};
            data.quiet = r.quiet || {};
            data.player = r.player || data.player || {};
            render();
            fillPrompts();   // 二次 reload（保存失败时）要把输入框拉回盘上值
            paint();
          } catch (e) {
            hint.textContent = e instanceof Error ? e.message : String(e);
            hint.classList.add('bad');
          }
        }

        async function save(key, value) {
          if (busy) return;
          busy = true;
          try {
            const r = await call('set', { key, value });
            if (r && r.ok) {
              data.values = r.values;
              data.options = r.options || data.options;
              data.playlistName = r.playlistName || '';
              data.chainChartNames = r.chainChartNames || data.chainChartNames || '';
              data.chainChartMax = r.chainChartMax || data.chainChartMax;
              note = null;
              paint();
            } else {
              note = { text: (r && r.error) || (zh ? '没保存上' : 'not saved'), bad: true };
              paint();
              await reload();   // 控件回到盘上的真实值，别显示一个没存进去的数
            }
          } catch (e) {
            note = { text: e instanceof Error ? e.message : String(e), bad: true };
            paint();
          } finally {
            busy = false;
          }
        }

        /**
         * 0.17.43（C4，用户口径）：临时的「她现在保持安静」也要有设置入口，
         * 不只面板上那个小按钮。切换走现有 `quietSet`，不新增配置键（它本来就不落盘）。
         */
        function quietRow() {
          const q = data.quiet || {};
          const row = el('div', 'np-setrow');
          const head = el('div', 'np-sethead');
          head.append(el('div', 'np-setlabel', zh ? '安静状态（临时）' : 'Quiet now'));
          const btn = ui.button(
            q.on ? (zh ? '恢复主动开口' : 'Resume speaking') : (zh ? '让她先安静' : 'Stay quiet'),
            {
              size: 'sm',
              onClick: async () => {
                btn.disabled = true;
                try { await call('quietSet', [{ on: !q.on }]); } catch { /* 下次再试 */ }
                btn.disabled = false;
                await reload();
              },
            },
          );
          head.append(btn);
          row.append(head);
          row.append(el('div', 'np-setdesc', q.on
            ? (zh ? '她这会儿不会主动开口；你下次操作、或重启她，就恢复正常。' : 'She will not speak up until you act or restart.')
            : (zh ? '安静够久时她会主动开口问要不要放歌。' : 'She may speak up when it has been quiet for a while.')));
          return row;
        }

        /**
         * 4.0.29（用户口径）：模型清单现场重扫。
         * 清单本来只在宿主启动时预热一次，刚装完模型 / 从别的机器搬过来，
         * 下拉里就看不到新装的那几个 —— 又不想为这个重启。点一下这个按钮即可：
         * 后端重跑 /api/tags + /api/show、写好缓存，回一份新快照，下拉立刻跟着变。
         */
        function modelRefreshRow() {
          const row = el('div', 'np-setrow');
          const head = el('div', 'np-sethead');
          head.append(el('div', 'np-setlabel', zh ? '本机模型清单' : 'Local model list'));
          const tip = el('p', 'np-muted np-setnote', zh
            ? '装了新模型、或这台机器刚装上 Ollama？点右边一下就能重新扫一遍，不用重启。'
            : 'Installed a new model? Rescan without restarting.');
          const btn = ui.button(zh ? '检测模型' : 'Detect models', {
            size: 'sm',
            onClick: async () => {
              btn.disabled = true;
              tip.classList.remove('bad');
              tip.textContent = zh ? '正在问本机 Ollama…' : 'Asking Ollama…';
              try {
                const r = await call('refreshModels', {});
                const ok = !!(r && r.ok && r.modelRefresh && r.modelRefresh.ok);
                if (r && r.values) {
                  data.values = r.values;
                  data.options = r.options || data.options;
                  data.known = r.known || data.known;
                  data.texts = r.texts || data.texts;
                  /* 下拉不重建卡片，只换这两个控件的选项 —— 提示词那边没存的改动不会被冲掉 */
                  for (const key of ['chatModel', 'embedModel']) {
                    const ctl = ctrls.get(key);
                    if (ctl && typeof ctl.setOptions === 'function') {
                      ctl.setOptions((data.options || {})[key]);
                    }
                  }
                  paint();
                }
                const chatN = Math.max(0, (((data.options && data.options.chatModel) || []).length - 1));
                const embedN = Math.max(0, (((data.options && data.options.embedModel) || []).length - 1));
                if (ok) {
                  tip.textContent = zh
                    ? `已刷新：可对话 ${chatN} 个、可出向量 ${embedN} 个${embedN ? '' : '（没有向量模型，AI 那几张卡会停算）'}`
                    : `Refreshed: ${chatN} chat, ${embedN} embedding`;
                } else {
                  tip.classList.add('bad');
                  tip.textContent = zh
                    ? '连不上本机 Ollama（地址填对了吗？Ollama 开着吗？）—— 下拉里还是上一次的清单'
                    : 'Cannot reach local Ollama; keeping the previous list.';
                }
              } catch (e) {
                tip.classList.add('bad');
                tip.textContent = e instanceof Error ? e.message : String(e);
              } finally {
                btn.disabled = false;
              }
            },
          });
          head.append(btn);
          row.append(head);
          row.append(tip);
          return row;
        }

        function render() {
          if (promptCard) return;   // 已经建过（reload 会再进来一次，别重复叠卡片）
          for (const g of GROUPS) {
            const c = card(g);
            /* 0.16.57：items 可以带 `group` —— 同一组的连着几项会被框进一个带标签的小方框，
               一眼能看出「这几项都是在改同一张卡」（用户要的卡② 那个框）。 */
            const boxes = new Map();
            for (const it of g.items) {
              /* 0.1.08：showIf —— 这一项在当前取值下没意义就不画（音色 / 地址跟着引擎走）。
                 判定拿 values + options，false 直接跳过，别留空行。 */
              if (typeof it.showIf === 'function' && !it.showIf(data.values, data.options || {})) continue;
              const line = row(it);
              /* 0.17.15：长文本框（前置语句）改成整行宽度 —— 标签在上、输入框和三个按钮占满一行。
                 以前它和别的开关挤在同一行右侧，只剩一百多像素宽，字都挤成一竖列。 */
              /* 0.1.02：地址类（kind:'line'）也要占整行宽度，但高度仍是单行 —— 长 URL 需要横向空间。 */
              if (it.kind === 'text' || it.kind === 'line') line.classList.add('np-setrow-wide');
              line.querySelector('.np-sethead').append(makeControl(it, line));
              if (!it.group) { c.body.append(line); continue; }
              let box = boxes.get(it.group);
              if (!box) {
                box = el('div', 'np-subgroup');
                box.append(el('div', 'np-subgroup-tag', it.groupLabel || it.group));
                boxes.set(it.group, box);
                subgroups.set(it.group, box);
                c.body.append(box);
              }
              box.append(line);
            }
            /* 0.17.43（C4）：「陪听开关」这张卡末尾追加一个临时安静开关 */
            if (g.id === 'accompany') c.body.append(quietRow());
            /* 4.0.29（用户口径）：「模型与语音」这张卡末尾追加「重新检测本机模型」——
               刚装完模型、或从别的机器搬过来，不想重启宿主的话点它一下就行。 */
            if (g.id === 'store') c.body.append(modelRefreshRow());
            cards.push({ g, card: c });
            root.append(c.el);
          }
          promptCard = buildPromptCard();
          root.append(promptCard.el);
        }

        root.prepend(hint);
        ctx.root.append(root);
        void reload();
      },
    },
    playlist: {
      /**
       * 4.0.34（用户口径 2026-12-16）：网页版「歌单」页。
       *   左栏：搜索固定在左上；搜索下面默认是空的，点歌单后在这里显示那一单的歌曲。
       *   中栏：四宫格，四家各占一格、同屏显示；点歌单不会把这里刷掉，歌单名字和卡片都留着。
       *   右栏：正在播放 / 本单概览 / 接下来。
       *
       * 这一版只挂网页（_build_web.mjs 的 TABS 里点得到）；宿主 world 的页签还没加，
       * 用户口径「先就做网页的，做好以后再弄到 world」。
       */
      mount(ctx) {
        const zh = String(ctx.language ?? 'zh').toLowerCase().startsWith('zh');
        const root = ctx.root;
        const el = (tag, cls, txt) => {
          const n = document.createElement(tag);
          if (cls) n.className = cls;
          if (txt != null) n.textContent = String(txt);
          return n;
        };
        const NAME = { netease: '网易云', kugou: '酷狗', qq: 'QQ 音乐', qishui: '汽水' };
        const COLOR = { netease: 'ne', kugou: 'kg', qq: 'qq', qishui: 'qs' };
        const ORDER = ['netease', 'kugou', 'qq', 'qishui'];
        const FB = { netease: 'mpv-netease', kugou: 'mpv-kugou', qq: 'mpv-qq', qishui: 'mpv-qishui' };

        let state = {
          kw: '',
          cols: {},
          loading: false,
          opened: null,
          tracks: null,
          searches: [],
          busy: false,
          now: null,
          nowIndex: -1,
          nowStatus: '',
          lastKey: '',
          lastPending: false,
          scrollKey: '',
        };

        const fmt = (n) => {
          const x = Number(n) || 0;
          if (x >= 100000000) return `${(x / 100000000).toFixed(1)} 亿`;
          if (x >= 10000) return `${(x / 10000).toFixed(1)} 万`;
          return String(x);
        };
        const mmss = (sec) => {
          const n = Math.max(0, Math.round(Number(sec) || 0));
          return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
        };
        const longDur = (sec) => {
          const n = Math.max(0, Math.round(Number(sec) || 0));
          if (n >= 3600) return `${(n / 3600).toFixed(1)} 小时`;
          return `${Math.max(1, Math.round(n / 60))} 分钟`;
        };
        const isWeb = !!(ctx && ctx.web);
        const coverData = new Map();
        const coverPending = new Map();
        const coverQueue = [];
        let coverBusy = false;
        const flushCovers = async () => {
          if (isWeb || coverBusy || !coverQueue.length) return;
          coverBusy = true;
          const batch = coverQueue.splice(0, 40);
          try {
            const r = await ctx.invoke('coverData', [{ urls: batch, limit: 40 }]);
            const by = (r && r.byUrl) || {};
            for (const u of batch) {
              const d = by[u];
              const imgs = coverPending.get(u) || [];
              coverPending.delete(u);
              if (!d) continue;
              coverData.set(u, d);
              for (const img of imgs) {
                if (!img.isConnected) continue;
                img.src = String(d);
                img.style.display = '';
              }
            }
          } catch { /* 取不到就继续留色块 */ }
          coverBusy = false;
          if (coverQueue.length) void flushCovers();
        };
        const applyCover = (img, url) => {
          const u = String(url || '');
          if (!u) { img.remove(); return; }
          if (isWeb) { img.src = u; return; }
          const hit = coverData.get(u);
          if (hit) { img.src = String(hit); return; }
          let list = coverPending.get(u);
          if (!list) { list = []; coverPending.set(u, list); }
          list.push(img);
          if (!coverQueue.includes(u)) coverQueue.push(u);
          void flushCovers();
        };
        const coverBox = (url, text, cls) => {
          const box = el('div', cls || 'pl-cover');
          box.textContent = String(text || '♪').slice(0, 1);
          if (url) {
            const img = el('img');
            img.loading = 'lazy';
            img.alt = '';
            applyCover(img, url);
            img.onerror = () => { img.remove(); };
            box.append(img);
          }
          return box;
        };
        const tag = (src) => el('span', `pl-src-tag ${COLOR[src] || ''}`, NAME[src] || src);
        const emptyBox = (text, bad) => el('div', 'pl-empty' + (bad ? ' bad' : ''), text);

        /* ---------- 三栏：左搜索/歌曲 · 中四宫格 · 右正在播放 ---------- */
        const wrap = el('div', 'npr pl-wrap');
        const left = el('div', 'pl-left');
        const grid = el('div', 'pl-grid');
        const side = el('div', 'pl-side');

        const toolbar = el('div', 'pl-toolbar');
        const search = el('div', 'pl-search');
        const input = el('input', 'pl-input');
        input.type = 'search';
        input.placeholder = zh ? '搜歌单，比如 周杰伦 / 睡前 / 粤语' : 'Search playlists';
        input.autocomplete = 'off';
        const btn = el('button', 'pl-btn', zh ? '搜' : 'Search');
        btn.type = 'button';
        const hist = el('div', 'pl-history');
        hist.hidden = true;
        hist.setAttribute('role', 'listbox');
        search.append(input, btn, hist);
        toolbar.append(search);

        const leftBody = el('div', 'pl-left-body');
        const view = el('div', 'pl-lv');
        leftBody.append(view);
        left.append(toolbar, leftBody);

        /* ---------- 右栏：正在播放 / 本单概览 ---------- */
        const sideHead = el('div', 'pl-side-h', zh ? '正在播放' : 'NOW PLAYING');
        const nowCard = el('div', 'pl-now-card');
        const nowTop = el('div', 'pl-now-top');
        const nowCover = el('div', 'pl-now-cover');
        const nowMeta = el('div', 'pl-now-meta');
        const nowTitle = el('p', 'pl-now-title', zh ? '还没点歌' : 'Nothing yet');
        const nowArtist = el('p', 'pl-now-artist', zh ? '点任意一首歌' : 'pick a track');
        const nowState = el('p', 'pl-now-state', zh ? '等待点歌' : 'Idle');
        nowMeta.append(nowTitle, nowArtist, nowState);
        nowTop.append(nowCover, nowMeta);
        nowCard.append(nowTop);

        const sep1 = el('div', 'pl-side-sep');
        const statsHead = el('div', 'pl-side-h', zh ? '本单概览' : 'PLAYLIST');
        const stats = el('div', 'pl-stats');
        const sideTip = el('p', 'pl-side-tip', zh
          ? '歌单一直在中间；点一首歌，左栏才换成这一单的歌曲。'
          : 'Playlists stay in the middle; click one to load tracks on the left.');
        /* 队列那一块不要了：右栏只留正在播放和本单概览 */
        side.append(sideHead, nowCard, sep1, statsHead, stats, sideTip);

        wrap.append(left, grid, side);
        ctx.root.append(wrap);

        /* 窗口变窄时右栏会消失，整体挪到左栏：搜索 → 正在播放/本单概览 → 歌曲 */
        let sideInline = false;
        const placeSide = () => {
          const narrow = wrap.clientWidth > 0 && wrap.clientWidth <= 1100;
          if (narrow === sideInline) return;
          sideInline = narrow;
          if (narrow) {
            leftBody.before(side);
            side.classList.add('inline');
            wrap.classList.add('pl-narrow');
          } else {
            wrap.append(side);
            side.classList.remove('inline');
            wrap.classList.remove('pl-narrow');
          }
        };
        placeSide();
        const sideRo = new ResizeObserver(() => {
          if (!wrap.isConnected) { sideRo.disconnect(); return; }
          placeSide();
        });
        sideRo.observe(wrap);

        const cellHead = (src, extra) => {
          const head = el('div', 'pl-cell-head');
          head.append(tag(src));
          head.append(el('span', 'pl-cell-name', NAME[src]));
          if (extra) head.append(extra);
          return head;
        };

        const cellList = (src) => {
          const col = state.cols[src] || {};
          const list = Array.isArray(col.list) ? col.list : [];
          const cell = el('div', 'pl-cell');
          cell.dataset.src = src;
          cell.append(cellHead(src, el('span', 'pl-cell-n', `${fmt(col.total || list.length)} 个`)));
          const cellBody = el('div', 'pl-cell-body');
          if (state.loading && !list.length) {
            cellBody.append(emptyBox(zh ? '正在搜这一家…' : 'Searching…'));
          } else if (!list.length) {
            cellBody.append(emptyBox(col.error || (state.kw ? (zh ? '没搜到歌单' : 'No playlists') : (zh ? '先搜关键词' : 'Search first')), !!col.error));
          } else {
            for (const p of list) {
              const card = el('button', 'pl-card');
              card.type = 'button';
              card.dataset.src = src;
              card.dataset.id = String(p.id || '');
              if (state.opened && state.opened.src === src && String(state.opened.id) === String(p.id)) card.classList.add('on');
              card.append(coverBox(p.cover, '♪', 'pl-cover pl-gcover'));
              const b = el('div', 'pl-card-body');
              b.append(el('div', 'pl-card-title', p.title));
              const meta = [p.creator, `${Number(p.count) || 0} 首`];
              if (p.playCount) meta.push(`${zh ? '播放' : 'Plays'} ${fmt(p.playCount)}`);
              b.append(el('div', 'pl-card-meta', meta.filter(Boolean).join(' · ')));
              if (p.desc) b.append(el('div', 'pl-card-desc', p.desc));
              card.append(b);
              card.addEventListener('click', () => void openPlaylist(src, p));
              cellBody.append(card);
            }
          }
          cell.append(cellBody);
          return cell;
        };

        const leftView = () => {
          const o = state.opened;
          const tr = state.tracks;
          if (!o) {
            const box = el('div', 'pl-lv-empty');
            box.append(el('div', 'pl-lv-empty-i', '♪'));
            box.append(el('p', 'pl-lv-empty-t', zh ? '点中间的歌单' : 'Pick a playlist'));
            box.append(el('p', 'pl-lv-empty-s', zh ? '这里显示那一单的歌曲' : 'Tracks will show here'));
            return box;
          }
          const pane = el('div', 'pl-lv-inner');
          const head = el('div', 'pl-lv-head');
          head.append(tag(o.src), el('h2', 'pl-lv-title', o.title || '—'));
          const close = el('button', 'pl-lv-close', '×');
          close.type = 'button';
          close.title = zh ? '清掉歌曲' : 'Clear';
          close.addEventListener('click', clearView);
          head.append(close);
          pane.append(head);

          const list = (tr && Array.isArray(tr.list)) ? tr.list : [];
          const sub = el('div', 'pl-lv-sub');
          const meta = el('span', 'pl-lv-sub-t', [o.creator, `${Number(o.count) || list.length || 0} 首`].filter(Boolean).join(' · '));
          const all = el('button', 'pl-lv-all', zh ? '▶ 全部' : '▶ All');
          all.type = 'button';
          all.addEventListener('click', () => void playAll(all));
          sub.append(meta, all);
          pane.append(sub);

          const tracks = el('div', 'pl-lv-tracks');
          if (!tr) {
            tracks.append(emptyBox(zh ? '正在取曲目…' : 'Loading tracks…'));
          } else if (tr.ok === false) {
            tracks.append(emptyBox(tr.error || (zh ? '取歌单失败' : 'Failed'), true));
          } else if (!list.length) {
            tracks.append(emptyBox(zh ? '这个歌单是空的' : 'Empty playlist'));
          } else {
            list.forEach((it, i) => {
              const row = el('button', 'pl-lvrow');
              row.type = 'button';
              row.dataset.idx = String(i);
              if (state.now && state.now.src === o.src && state.nowIndex === i) row.classList.add('on');
              row.append(el('span', 'pl-lvidx', String(i + 1)));
              const m = el('div', 'pl-lvmain');
              const line = el('div', 'pl-lvname-line');
              line.append(el('span', 'pl-lvname', it.name || it.title || '—'));
              if (it.vip) line.append(el('span', 'pl-vip', 'VIP'));
              m.append(line);
              m.append(el('div', 'pl-lvartist', it.artist || ''));
              row.append(m);
              row.append(el('span', 'pl-lvdur', mmss(it.duration)));
              row.append(el('span', 'pl-lvgo', '▶'));
              row.addEventListener('click', () => void playOne(it, i));
              tracks.append(row);
            });
          }
          pane.append(tracks);
          return pane;
        };

        const markActive = () => {
          view.querySelectorAll('.pl-lvrow').forEach((row) => {
            const same = state.now && state.opened && state.now.src === state.opened.src && Number(row.dataset.idx) === state.nowIndex;
            row.classList.toggle('on', !!same);
          });
          /* 4.0.31（用户口径）：歌单歌曲列表自动定位到正在播的那首；
             同一首不重复滚，免得每 3 秒把用户手动翻走的位置抢回来。 */
          const row = view.querySelector('.pl-lvrow.on');
          if (!row) return;
          const sk = `${state.opened ? `${state.opened.src || ''}|${state.opened.id || ''}` : ''}|${state.nowIndex}|${String((state.now && state.now.src) || '')}`;
          if (sk === state.scrollKey) return;
          state.scrollKey = sk;
          const box = row.closest('.pl-lv-tracks');
          if (!box) { row.scrollIntoView({ block: 'center' }); return; }
          const rr = row.getBoundingClientRect();
          const br = box.getBoundingClientRect();
          if (rr.top >= br.top && rr.bottom <= br.bottom) return;
          box.scrollTop += (rr.top - br.top) - Math.max(0, (box.clientHeight - rr.height) / 2);
        };

        const paintGrid = () => {
          grid.replaceChildren();
          for (const src of ORDER) grid.append(cellList(src));
        };

        const paintLeft = () => {
          state.scrollKey = '';
          view.replaceChildren(leftView());
          markActive();
        };

        const paintSide = () => {
          const o = state.opened;
          const list = (state.tracks && Array.isArray(state.tracks.list)) ? state.tracks.list : [];
          const n = state.now;
          nowCover.replaceChildren(coverBox(n && n.cover, n ? (n.name || n.title) : '♪', 'pl-cover pl-side-cover'));
          if (n) {
            nowTitle.textContent = n.name || n.title || '—';
            nowArtist.textContent = [n.artist, n.album, NAME[n.src] || ''].filter(Boolean).join(' · ');
          } else {
            nowTitle.textContent = zh ? '还没点歌' : 'Nothing yet';
            nowArtist.textContent = o ? (zh ? `《${o.title}》里挑一首` : 'Pick a track') : (zh ? '点任意一首歌' : 'Pick a track');
          }
          nowState.textContent = state.nowStatus || (zh ? '等待点歌' : 'Idle');
          nowState.className = 'pl-now-state' + (state.nowStatus && /没|失败|bad/i.test(state.nowStatus) ? ' bad' : (n ? ' ok' : ''));

          stats.replaceChildren();
          const stat = (k, v) => {
            const row = el('div', 'pl-stat');
            row.append(el('span', 'pl-stat-k', k), el('span', 'pl-stat-v', v));
            stats.append(row);
          };
          if (o && state.tracks && state.tracks.ok !== false && list.length) {
            const total = list.reduce((s, x) => s + (Number(x.duration) || 0), 0);
            const vip = list.filter((x) => x.vip).length;
            stat(zh ? '曲目' : 'Tracks', `${list.length} 首`);
            stat(zh ? '总时长' : 'Length', longDur(total));
            stat('VIP', vip ? `${vip} 首` : (zh ? '无' : 'None'));
            stat(zh ? '音源' : 'Source', NAME[o.src] || o.src || '—');
          } else {
            stat(zh ? '曲目' : 'Tracks', '—');
            stat(zh ? '总时长' : 'Length', '—');
            stat(zh ? '音源' : 'Source', o ? (NAME[o.src] || '—') : '—');
          }
        };

        const paint = () => {
          paintGrid();
          paintLeft();
          paintSide();
        };

        /* 4.0.31：AI 播了新的歌单时，页面不能只换左栏 —— 搜索词和四宫格也要跟着换。
           后端先把快照写入，再写「上次歌单」；这里只在上次变了时读一次快照。 */
        const openedKey = (x) => (x ? `${String(x.src || '')}|${String(x.id || '')}` : '');
        async function syncFromLast() {
          let last = null;
          try {
            const lr = await ctx.invoke('last', []);
            last = (lr && lr.last) || null;
          } catch { return; }
          if (!last) return;
          const key = `${openedKey(last)}|${String(last.kw || '')}`;
          if (key === state.lastKey && !state.lastPending) return;
          state.lastPending = true;
          let page = null;
          try {
            const pg = await ctx.invoke('page', []);
            page = (pg && pg.page) || null;
          } catch { page = null; }
          if (page && page.opened && openedKey(page.opened) === openedKey(last)) {
            state.kw = String(page.kw || last.kw || state.kw || '');
            if (input) input.value = state.kw;
            state.searches = Array.isArray(page.searches) ? page.searches : state.searches;
            state.cols = page.cols || {};
            state.opened = { ...page.opened };
            state.tracks = page.tracks || null;
            state.lastKey = key;
            state.lastPending = false;
            paintGrid();
            paintLeft();
            paintSide();
            return;
          }
          /* 快照还没写到位：先把左栏按上次歌单打开，下一次轮询再补搜索词和四宫格。 */
          if (last.kw) {
            state.kw = String(last.kw);
            if (input) input.value = state.kw;
          }
          if (!state.opened || openedKey(state.opened) !== openedKey(last)) {
            await openPlaylist(last.src, {
              id: last.id, title: last.title, creator: last.creator,
              cover: last.cover, count: last.count,
            });
          }
          /* 保持 pending，等快照落盘后再整页对齐；不能提前记 lastKey，否则永远补不上搜索词。 */
        }

        /* 4.0.31（用户口径）：重启/离开页面回来，右栏也要认出当前真正在放的歌。 */
        let nowBusy = false;
        async function refreshNow() {
          if (nowBusy) return;
          nowBusy = true;
          try {
            await syncFromLast();
            const r = await ctx.invoke('ctlState', []);
            const title = String((r && r.title) || '').trim();
            if (!r || !title) {
              if (state.now) {
                state.now = null;
                state.nowIndex = -1;
                state.nowStatus = '';
                paintSide();
                markActive();
              }
              return;
            }
            const list = (state.opened && state.tracks && Array.isArray(state.tracks.list)) ? state.tracks.list : [];
            const wantId = String((r && r.trackId) || '');
            const wantHash = String((r && r.trackHash) || '');
            let idx = -1;
            if (state.opened && list.length && (!r.trackSource || r.trackSource === state.opened.src)) {
              idx = list.findIndex((it) => {
                const ids = [it.id, it.songId, it.hash, it.mixSongId].map((x) => String(x || '')).filter(Boolean);
                if (wantId && ids.includes(wantId)) return true;
                if (wantHash && ids.includes(wantHash)) return true;
                return String(it.name || it.title || '') === title
                  && (!r.artist || String(it.artist || '') === String(r.artist || ''));
              });
            }
            const cur = idx >= 0 ? list[idx] : null;
            const qNow = r.queue && r.queueIndex >= 0 ? r.queue[r.queueIndex] : null;
            state.now = {
              ...(cur || {}),
              name: title,
              artist: String((r && r.artist) || (cur && cur.artist) || ''),
              src: String((r && r.trackSource) || (state.opened && state.opened.src) || ''),
              cover: (cur && cur.cover) || (qNow && qNow.cover) || '',
            };
            state.nowIndex = idx;
            const srcName = NAME[state.now.src] || '';
            state.nowStatus = [
              r.playing ? (zh ? '正在播放' : 'Playing') : (zh ? '已暂停' : 'Paused'),
              srcName,
              idx >= 0 && state.opened ? `《${state.opened.title}》` : '',
            ].filter(Boolean).join(' · ');
            paintSide();
            markActive();
          } catch {
            /* 读不到播放器状态就保持页面原样 */
          } finally {
            nowBusy = false;
          }
        }

        /* 4.0.31（用户口径）：点搜索框才展开最近 5 次搜索，不在页面上常驻占地方。 */
        const hideHistory = () => { hist.hidden = true; };
        const renderHistory = () => {
          hist.replaceChildren();
          hist.append(el('div', 'pl-history-h', zh ? '最近搜索' : 'Recent searches'));
          if (!state.searches.length) {
            hist.append(el('div', 'pl-history-empty', zh ? '还没有搜索记录' : 'No searches yet'));
            return;
          }
          for (const it of state.searches.slice(0, 5)) {
            const row = el('button', 'pl-history-row');
            row.type = 'button';
            row.append(el('span', 'pl-history-k', it.kw));
            row.addEventListener('click', () => {
              input.value = it.kw;
              hideHistory();
              void doSearch(it.kw);
            });
            hist.append(row);
          }
        };
        const showHistory = () => {
          renderHistory();
          hist.hidden = false;
        };
        input.addEventListener('focus', showHistory);
        input.addEventListener('click', showHistory);
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Escape') hideHistory();
        });
        document.addEventListener('click', (e) => {
          if (!search.contains(e.target)) hideHistory();
        });

        async function doSearch(kw, opts) {
          const key = String(kw || '').trim();
          if (!key) {
            toast(zh ? '先打一个歌单关键词' : 'Type a keyword first', 'bad');
            return;
          }
          /* 首次打开还没有搜索快照时，自动补一次「热门」；此时不要冲掉刚还原的歌单。 */
          const keepOpen = !!(opts && opts.keepOpen);
          const oldOpened = state.opened;
          const oldTracks = state.tracks;
          hideHistory();
          state.kw = key;
          state.loading = true;
          state.cols = {};
          if (!keepOpen) {
            state.opened = null;
            state.tracks = null;
          }
          paint();
          try {
            const r = await ctx.invoke('search', [{ kw: key, src: 'all', page: 1 }]);
            state.cols = (r && r.cols) || {};
            /* 4.0.31：搜索结果落快照；下次进页直接读，不再重搜。 */
            try {
              const saved = await ctx.invoke('savePage', [{
                kw: key, cols: state.cols,
                opened: keepOpen ? oldOpened : null,
                tracks: keepOpen ? oldTracks : null,
              }]);
              if (saved && saved.page && Array.isArray(saved.page.searches)) state.searches = saved.page.searches;
            } catch { /* 存不下也不影响这次结果 */ }
          } catch (e) {
            state.cols = {};
            toast(String((e && e.message) || e), 'bad');
          } finally {
            state.loading = false;
            paint();
          }
        }

        async function savePageNow(patch) {
          try {
            const saved = await ctx.invoke('savePage', [{
              kw: state.kw, cols: state.cols, opened: state.opened, tracks: state.tracks,
              ...(patch || {}),
            }]);
            if (saved && saved.page && Array.isArray(saved.page.searches)) state.searches = saved.page.searches;
          } catch { /* 快照失败不挡当前操作 */ }
        }

        async function openPlaylist(src, p, opts) {
          state.opened = { ...p, src };
          state.tracks = null;
          paintGrid();
          paintLeft();
          paintSide();
          const cached = opts && opts.tracks;
          if (cached) {
            state.tracks = cached;
          } else {
            try {
              const r = await ctx.invoke('tracks', [{ src, id: p.id }]);
              state.tracks = r || { ok: false, error: '取歌单失败' };
              if (r && r.cover && !state.opened.cover) state.opened.cover = r.cover;
              if (r && r.title && !state.opened.title) state.opened.title = r.title;
              if (r && r.total && !state.opened.count) state.opened.count = r.total;
            } catch (e) {
              state.tracks = { ok: false, error: String((e && e.message) || e) };
            }
          }
          rememberOpened();
          void savePageNow();
          paintGrid();
          paintLeft();
          paintSide();
        }

        /* 4.0.36：上次点开/播放的歌单记到后端（AI 热门歌单也写这份），下次开页先还原。 */
        function rememberOpened() {
          const o = state.opened;
          if (!o || !o.src || !o.id || !o.title) return;
          try {
            void ctx.invoke('remember', [{
              src: o.src, id: o.id, title: o.title,
              creator: o.creator, cover: o.cover, count: o.count,
              kw: state.kw,
            }]);
          } catch { /* 记不住也不影响当前操作 */ }
        }

        function clearView() {
          state.opened = null;
          state.tracks = null;
          paintGrid();
          paintLeft();
          paintSide();
        }

        async function playOne(it, idx) {
          const o = state.opened;
          if (state.busy || !o || !it) return;
          const src = o.src;
          state.busy = true;
          state.now = { ...it, src };
          state.nowIndex = Number.isInteger(idx) ? idx : -1;
          state.nowStatus = zh ? '正在发送播放…' : 'Playing…';
          markActive();
          paintSide();
          rememberOpened();
          try {
            const args = playArgsOf(it, {
              name: it.name || it.title,
              title: it.name || it.title,
              source: src,
              forceBackend: FB[src],
              direct: true,
              localFile: false,
              origin: 'db',
              cover: it.cover,
              /* 4.0.36：单首点播不清空已有播放列表，只把这首接上去再跳过去。 */
              listMode: 'keep',
            });
            const r = await ctx.invoke('play', [args]);
            state.nowStatus = r && r.ok ? (zh ? `正在播放 · ${NAME[src]}` : `Playing · ${NAME[src]}`) : (zh ? '没放成' : 'Failed');
            showPlayResult(r, (m, a2) => ctx.invoke(m, a2), zh, r && r.ok ? `MPV · ${NAME[src]}` : '', src);
          } catch (e) {
            state.nowStatus = zh ? '没放成' : 'Failed';
            toast(String((e && e.message) || e), 'bad');
          } finally {
            state.busy = false;
            paintSide();
          }
        }

        async function playAll(btnAll) {
          const o = state.opened;
          if (!o || state.busy) return;
          state.busy = true;
          if (btnAll) btnAll.disabled = true;
          const list = (state.tracks && Array.isArray(state.tracks.list)) ? state.tracks.list : [];
          const firstTrack = list[0] || null;
          if (firstTrack) {
            state.now = { ...firstTrack, src: o.src };
            state.nowIndex = 0;
            state.nowStatus = zh ? '正在起播…' : 'Starting…';
            markActive();
            paintSide();
          }
          rememberOpened();
          try {
            /* 4.0.38：不传 limit —— 歌单有多少首就加多少首。 */
            const r = await ctx.invoke('playAll', [{ src: o.src, id: o.id }]);
            /* 4.0.38：整单现在瞬间排好，不用再挂「其余排队中」。 */
            if (r && r.ok) state.nowStatus = zh ? `正在播放 · ${NAME[o.src]}` : `Playing · ${NAME[o.src]}`;
            else state.nowStatus = (r && (r.message || r.error)) || (zh ? '没放成' : 'Failed');
            toast((r && (r.message || r.error)) || (r && r.ok ? '已开始' : '没放成'), r && r.ok ? '' : 'bad');
          } catch (e) {
            state.nowStatus = zh ? '没放成' : 'Failed';
            toast(String((e && e.message) || e), 'bad');
          } finally {
            state.busy = false;
            if (btnAll) btnAll.disabled = false;
            paintSide();
          }
        }

        btn.addEventListener('click', () => void doSearch(input.value));
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void doSearch(input.value);
          }
        });

        paint();
        /* 4.0.31（用户口径）：打开页面先读快照，不自动重搜、不重拉曲目。
           页面快照里有上次搜索的四宫格和上次点开的歌单；若 AI 又播了别的歌单，
           以「上次播放的歌单」为准把它换回来。首次没有任何快照时才默认搜一次热门。 */
        void (async () => {
          let page = null;
          let last = null;
          try {
            const [pg, lr] = await Promise.all([
              ctx.invoke('page', []),
              ctx.invoke('last', []),
            ]);
            page = (pg && pg.page) || null;
            last = (lr && lr.last) || null;
          } catch { /* 读不到快照就当首次打开 */ }
          if (last) state.lastKey = `${String(last.src || '')}|${String(last.id || '')}|${String(last.kw || '')}`;
          state.lastPending = false;

          if (page) {
            state.searches = Array.isArray(page.searches) ? page.searches : [];
            if (page.kw) {
              state.kw = page.kw;
              input.value = page.kw;
            }
            state.cols = page.cols || {};
          }

          const same = (a, b) => !!a && !!b
            && String(a.src || '') === String(b.src || '')
            && String(a.id || '') === String(b.id || '');
          let opened = page && page.opened ? page.opened : null;
          let cachedTracks = null;

          /* 4.0.31（用户口径）：AI 或手动只要动过歌单，刷新后整页跟着最后一次走。
             页面快照与上次歌单对上时，搜索词、四宫格、曲目一次全换，避免只换左栏。 */
          if (last && page && page.opened && same(page.opened, last)) {
            opened = page.opened;
            cachedTracks = page.tracks || null;
            state.kw = String(page.kw || last.kw || '');
            if (input) input.value = state.kw;
            state.searches = Array.isArray(page.searches) ? page.searches : state.searches;
            state.cols = page.cols || {};
          } else if (last && !same(opened, last)) {
            opened = last;
            state.kw = String(last.kw || '');
            if (input) input.value = state.kw;
            state.cols = {};
            state.searches = [];
          } else if (page && page.tracks) {
            cachedTracks = page.tracks;
          }

          if (opened) {
            if (cachedTracks) {
              state.opened = { ...opened };
              state.tracks = cachedTracks;
              paintGrid();
              paintLeft();
              paintSide();
            } else {
              await openPlaylist(opened.src, {
                id: opened.id, title: opened.title, creator: opened.creator,
                cover: opened.cover, count: opened.count,
              });
            }
          } else {
            paint();
          }

          if (!state.kw) {
            input.value = '热门';
            void doSearch('热门', { keepOpen: true });
          }

          void refreshNow();
        })();

        if (ctx.interval) {
          ctx.interval(() => {
            if (!wrap.isConnected) return;
            void refreshNow();
          }, 3000);
        }
        /* 4.0.31（用户口径）：离开页面再回来，不等 3 秒轮询，立刻按最后一次歌单对齐。 */
        document.addEventListener('visibilitychange', () => {
          if (!document.hidden) void refreshNow();
        });
        window.addEventListener('focus', () => void refreshNow());
      },
    },
  },
};

