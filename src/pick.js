/**
 * 4.0.38（用户口径 2026-12-22「挑版本是陪听的能力，技能只做透传」）：
 * 把「选哪一条」的判断从技能侧搬回陪听本体。
 *
 * 输入是四源各自的搜索结果（跟 `searchAll` 的 cols 同构，或扁平数组），
 * 输出是排好序的候选队列 + 选中那条 + 一句人话（给 AI 念）。
 *
 * 判断口径（与听歌技能此前实测通过的规则一致）：
 *   ① 打分只管「像不像这首歌」（歌名/歌手/时长），不掺版本；
 *   ② 没点版本 → 默认版按**跨源共识**：# 某一档时长（±15 秒窗）被来源数×条数投票最多，
 *      成员取 ±8 秒内的那些（张宇《雨一直下》290/295 是同一版），且只认无修饰、国语/无语言标签的；
 *   ③ 点了版本（国语版/粤语版/DJ版/Live版…）→ 必须对味，对不上就直说「没有这个版本」并列出实际有的；
 *   ④ 点名歌手而四源都没这个人 → 直说不糊过去；
 *   ⑤ 超过 360 秒只轻减 3 分（加长版/整轨/串烧不当第一选择，但不硬排除）。
 */

const SRC = { kugou: '酷狗', netease: '网易云', qq: 'QQ', qishui: '汽水' };

export const LANG_TAGS = [
  ['国语', /国语|國語|普通话|普通話/],
  ['粤语', /粤语|粵語|广东话|廣東話/],
  ['闽南语', /闽南语|閩南語|台语|臺語/],
  ['英语', /英语|英語|english/i],
  ['日语', /日语|日語|japanese|日本語/i],
  ['韩语', /韩语|韓語|korean|한국어/i],
];
export const FORM_TAGS = [
  ['DJ', /dj|舞曲/i],
  ['Live', /live|现场|現場|演唱会|演唱會/i],
  ['Remix', /remix|混音|改编|改編/i],
  ['伴奏', /伴奏|干音|和声伴奏/],
  ['钢琴', /钢琴|鋼琴|piano/i],
  ['翻唱', /翻唱|cover|翻自/i],
  ['烟嗓', /烟嗓|煙嗓/],
  ['广场舞', /广场舞|廣場舞/],
  ['抖音', /抖音|热歌|熱歌/],
  ['片段', /片段|剪辑|剪輯|加速|慢速|倍速|试听|試聽/],
  ['合唱', /合唱|对唱|對唱/],
];
const WANT_LANG = [
  ['国语', /国语版|國語版|国语|國語|普通话|普通話/],
  ['粤语', /粤语版|粵語版|粤语|粵語|广东话|廣東話/],
  ['闽南语', /闽南语版|閩南語版|闽南语|閩南語|台语|臺語/],
  ['英语', /英语版|英語版|英文版/],
  ['日语', /日语版|日語版|日文版/],
  ['韩语', /韩语版|韓語版|韩文版/],
];
const WANT_FORM = [
  ['DJ', /dj版|DJ版|dj|舞曲版/],
  ['Live', /live版|Live版|现场版|現場版|演唱会版|演唱會版/],
  ['Remix', /remix版|Remix版|混音版|改编版/],
  ['伴奏', /伴奏版|伴奏/],
  ['钢琴', /钢琴版|鋼琴版/],
  ['翻唱', /翻唱版|翻唱/],
  ['烟嗓', /烟嗓版|煙嗓版|烟嗓|煙嗓/],
  ['广场舞', /广场舞版/],
  ['抖音', /抖音版/],
  ['合唱', /合唱版/],
  ['片段', /片段版|剪辑版|加速版|慢速版/],
];
const MARK_WORD_RE = /([（(][^)）]{0,24}[)）]|国语版|國語版|国语|國語|普通话|普通話|粤语版|粵語版|粤语|粵語|广东话|廣東話|闽南语版|闽南语|台语|臺語|英语版|英語版|日语版|日語版|韩语版|韓語版|dj版|DJ版|dj|舞曲版|live版|Live版|现场版|現場版|演唱会版|演唱會版|remix版|Remix版|混音版|改编版|伴奏版|伴奏|钢琴版|鋼琴版|翻唱版|翻唱|烟嗓版|煙嗓版|烟嗓|煙嗓|广场舞版|抖音版|合唱版|片段版|剪辑版|加速版|慢速版)/gi;

const str = (v) => (v === undefined || v === null ? '' : String(v));
export const norm = (s) => str(s).toLowerCase()
  .replace(/（/g, '(').replace(/）/g, ')')
  .replace(/[\s《》「」"'·:：,，.。!！?？-]/g, '')
  .trim();

/** 从用户原话里挑出版本诉求，并把版本词从歌名里剥掉（"雨一直下 国语版" → 歌名"雨一直下"）。 */
export function parseWant(text) {
  const raw = str(text);
  const lang = (WANT_LANG.find(([, re]) => re.test(raw)) || [''])[0];
  const form = (WANT_FORM.find(([, re]) => re.test(raw)) || [''])[0];
  const clean = raw.replace(MARK_WORD_RE, ' ').replace(/\s+/g, ' ').trim();
  return { lang, form, clean: clean || raw.trim() };
}

export function tagsOf(x) {
  const text = `${str(x && x.lang)} ${str(x && x.name)} ${str(x && x.album)}`;
  const lang = (LANG_TAGS.find(([, re]) => re.test(text)) || [''])[0];
  const forms = FORM_TAGS.filter(([, re]) => re.test(text)).map(([n]) => n);
  return { lang, forms };
}

export function tagLabel(x) {
  const t = tagsOf(x);
  return [t.lang, ...t.forms].filter(Boolean);
}

export function nameCore(name) {
  return norm(str(name).replace(MARK_WORD_RE, ' '));
}

/** 把四个来源的搜索结果摊平成一个带 src 的数组。 */
function flatten(cols) {
  if (Array.isArray(cols)) return cols.map((x) => ({ ...x }));
  const out = [];
  for (const [src, col] of Object.entries(cols || {})) {
    const list = (col && col.list) || [];
    for (const x of list) out.push({ ...x, src: x.src || src });
  }
  return out;
}

function scoreOne(x, q, ar) {
  const t = nameCore(x.name);
  const a = norm(x.artist);
  let s = 0;
  if (t === q) s += 100;
  else if (t.includes(q) || (q.length >= 2 && q.includes(t))) s += 55;
  if (ar) {
    if (a === ar) s += 40;
    else if (a.includes(ar)) s += 18;
    else s -= 20;
  }
  if (x.vip) s -= 2;
  if ((Number(x.duration) || 0) > 360) s -= 3;
  return s;
}

function label(x) {
  const t = tagLabel(x);
  return `${x.name} / ${x.artist}${t.length ? `［${t.join('·')}］` : ''}（${SRC[x.src] || x.src}，${x.duration || '?'}秒）`;
}

/**
 * 四源候选 → 选一条。
 * @param {object|array} cols  searchAll 的 cols，或扁平候选数组
 * @param {object} want { name, artist, lang, form, text }（text 给了就按原话解析）
 * @returns {{ok:boolean, pick?:object, queue?:array, error?:string, message?:string, variants?:array, hasArtist?:boolean}}
 */
/**
 * 4.0.38：在一批候选里找「最像原唱的那一档」。
 * 先按「同名同歌手」分组，看这一组在几个源出现、差几秒算同一档；跨源出现最多的那组当原唱
 * （张宇《雨一直下》290/295 四家都有 = 41 分；一堆翻唱各在一家、240 秒档再密也只有 2 源 = 21 分）。
 * 找不到跨源重复时（冷门歌只在一家），退回按时长档投票。
 */
function consensusCore(list) {
  let bestKey = '';
  let bestShot = -1;
  let bestDur = 0;
  for (const { x } of list) {
    const d = Number(x.duration) || 0;
    if (!d) continue;
    const k = `${nameCore(x.name)}|${norm(x.artist)}`;
    const same = list.filter(({ x: y }) => `${nameCore(y.name)}|${norm(y.artist)}` === k
      && Math.abs((Number(y.duration) || 0) - d) <= 8);
    const srcs = new Set(same.map(({ x: y }) => y.src)).size;
    const v = srcs * 10 + same.length;
    if (v > bestShot || (v === bestShot && d > bestDur)) { bestShot = v; bestKey = k; bestDur = d; }
  }
  if (bestKey) {
    const same = list.filter(({ x }) => `${nameCore(x.name)}|${norm(x.artist)}` === bestKey
      && Math.abs((Number(x.duration) || 0) - bestDur) <= 8);
    if (same.length) return same;
  }
  /* 兜底：按 ±15 秒窗的「来源数 × 条数」投票 */
  let center = 0;
  let vote = -1;
  for (const { x } of list) {
    const d = Number(x.duration) || 0;
    if (!d) continue;
    const win = list.filter(({ x: y }) => Math.abs((Number(y.duration) || 0) - d) <= 15);
    const srcs = new Set(win.map(({ x: y }) => y.src)).size;
    const v = srcs * 4 + win.length * 2;
    if (v > vote || (v === vote && d > center)) { vote = v; center = d; }
  }
  return center ? list.filter(({ x }) => Math.abs((Number(x.duration) || 0) - center) <= 8) : [];
}

export function pickSongs(cols, want = {}) {
  const parsed = want.text ? parseWant(want.text) : { lang: want.lang || '', form: want.form || '', clean: '' };
  const kw = str(want.name || want.q || parsed.clean);
  const artist = str(want.artist);
  const wLang = parsed.lang || '';
  const wForm = parsed.form || '';
  const all = flatten(cols);
  if (!all.length) return { ok: false, error: `四个源都没搜到《${kw}》`, variants: [] };

  const q = nameCore(kw);
  const ar = norm(artist);
  let scored = all.map((x) => ({ x, s: scoreOne(x, q, ar) })).sort((a, b) => b.s - a.s);

  /* 没点版本 → 默认版 = 跨源共识的那一档 */
  const wantWord = [wLang, wForm].filter(Boolean).join('');
  const hasArtist = ar ? all.some((x) => {
    const a = norm(x.artist);
    return a && (a.includes(ar) || ar.includes(a));
  }) : true;

  if (!wantWord) {
    const top = scored.length ? scored[0].s : 0;
    const band = scored.filter(({ s }) => s >= top - 6);
    const plain = band.filter(({ x }) => {
      const t = tagsOf(x);
      return t.forms.length === 0 && (!t.lang || t.lang === '国语');
    });
    const core = consensusCore(plain);
    if (core.length) scored = [...core, ...scored.filter((it) => !core.includes(it))];
  }

  /* 点了版本 → 只留对味的；对不上直说，并列出现有的 */
  let fallback = [];
  if (wantWord) {
    const langRe = (WANT_LANG.find(([n]) => n === wLang) || [])[1];
    const formRe = (WANT_FORM.find(([n]) => n === wForm) || [])[1];
    scored = scored.filter(({ x }) => {
      const t = tagsOf(x);
      const txt = str(x.name);
      if (wLang) {
        /* 「国语」是默认语言：没标语言的候选也是国语，不能因为标签缺失把原唱筛掉
           （张宇《雨一直下》在网易云/QQ/汽水都不带语言标签，只认标签会只剩酷狗一条）。 */
        const ok = t.lang === wLang || (wLang === '国语' && !t.lang) || (langRe && langRe.test(txt));
        if (!ok) return false;
      }
      if (wForm) {
        const ok = t.forms.includes(wForm) || (formRe && formRe.test(txt));
        if (!ok) return false;
      }
      return true;
    });
    if (wLang && !wForm) {
      /* 只说语言时不只要「无修饰」，还要在无修饰里按原唱共识取一档（否则《雨一直下 国语版》
         会落到某个翻唱，因为原唱常常是 VIP、被 -2 分压到后面）。 */
      const plain = scored.filter(({ x }) => tagsOf(x).forms.length === 0);
      if (plain.length) {
        const core = consensusCore(plain);
        scored = core.length ? [...core, ...scored.filter((it) => !core.includes(it))] : plain;
      }
    }
    if (ar) {
      const same = scored.filter(({ x }) => norm(x.artist).includes(ar));
      if (same.length) scored = same;
    }
    scored = scored.filter(({ s }) => s >= 50);
    if (!scored.length) {
      const keyed = new Map();
      for (const x of all) {
        const lab = tagLabel(x);
        const d = Number(x.duration) || 0;
        const key = `${lab.join('·')}|${d ? Math.round(d / 8) : x.id}`;
        if (!keyed.has(key)) keyed.set(key, x);
      }
      const variants = [...keyed.values()].slice(0, 8);
      return {
        ok: false,
        error: `这首歌没有${wantWord}的版本`,
        variants,
        message: `《${kw}》没有${wantWord}的版本。现有的：${variants.map(label).join('；') || '无'}`,
        hasArtist,
      };
    }
    const durs = scored.slice(0, 1).map(({ x }) => Number(x.duration) || 0).filter((n) => n > 0);
    const seen = new Set(scored.map(({ x }) => `${x.src}|${x.id || x.hash || x.name}`));
    fallback = all.filter((x) => {
      if (nameCore(x.name) !== q) return false;
      if (ar && !norm(x.artist).includes(ar)) return false;
      const d = Number(x.duration) || 0;
      if (!d || !durs.some((t) => Math.abs(t - d) <= 6)) return false;
      return !seen.has(`${x.src}|${x.id || x.hash || x.name}`);
    }).slice(0, 3).map((x) => ({ x, s: 45 }));
  }

  /* 点名了歌手，但四源没有这个人 → 直说 */
  if (!hasArtist) {
    const near = scored.slice(0, 6).map(({ x }) => `${x.name} / ${x.artist}（${SRC[x.src] || x.src}，${x.duration || '?'}秒）`);
    return {
      ok: false,
      hasArtist: false,
      error: `四个源里都没有「${artist}」唱的《${kw}》`,
      message: `四个源里都没有「${artist}」唱的《${kw}》。搜到的其他版本：${near.join('；') || '无'}`,
    };
  }

  const best = scored[0];
  if (!best || best.s < 50) {
    const near = scored.slice(0, 6).map(({ x }) => label(x));
    return { ok: false, hasArtist, error: `没找到足够匹配的《${kw}》`, message: `没找到足够匹配的《${kw}》。接近的：${near.join('；') || '无'}` };
  }

  const queue = [...scored, ...fallback].map(({ x }) => ({
    ...x,
    pickScore: scoreOne(x, q, ar),
    tags: tagLabel(x),
  }));
  const pick = queue[0];
  return {
    ok: true,
    hasArtist,
    pick,
    queue,
    source: SRC[pick.src] || pick.src,
    message: `《${pick.name}》 / ${pick.artist}（${SRC[pick.src] || pick.src}${pick.tags.length ? `·${pick.tags.join('·')}` : ''}${pick.duration ? `·${pick.duration}秒` : ''}）`,
  };
}
