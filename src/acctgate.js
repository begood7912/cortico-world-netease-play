/**
 * 4.0.29（用户口径）：「放歌前先做一个总的判断 —— 一是登录没登录，二是会员在不在。
 * 有些免费歌也要识别，不能一刀切成『没会员就不放』。」
 *
 * 三家平台判断一次，后面的取链都从这里过：
 *   login=true  + vip=true   → 正常档位（320/无损随便试）
 *   login=true  + vip=false  → 只走 128k 档：免费歌照样整首，VIP 歌本来就只给试听，别先白等 320
 *   login=false              → 一个会员接口都不打，直接走匿名免费链（outer / 128k）
 *   unknown                  → 按老样子（有登录就逐档试），不误杀
 *
 * 只读本地缓存（netease-vip.json / kugou-vip.json / QQ 会员缓存），不发任何请求，
 * 所以放在播放入口、每次取链前调用都不会拖慢。
 */
import { neteaseVipCached } from './neteasepanel.js';
import { kugouToken, kugouUserid, kugouVipCached } from './kugoupanel.js';
import { qqLoggedIn, qqVipLive } from './qqpanel.js';

const str = (v) => (v === undefined || v === null ? '' : String(v));
const day = () => new Date().toISOString().slice(0, 10);

/**
 * @returns {{login:boolean|null, vip:boolean|null, endDate:string, src:string}}
 *   null = 还不知道（缓存没建 / 没登录细节），调用方按老逻辑走。
 */
export function accountOf(src, cfg = {}, opts = {}) {
  const s = str(src).toLowerCase();
  const c = cfg || {};
  const out = { login: null, vip: null, endDate: '', src: s };
  try {
    if (s === 'netease') {
      /* 登录：调用方手里已经拿到 MUSIC_U 就直接算登录；没传就按「不知道」，别误判成未登录 */
      if (opts.cookie !== undefined) out.login = Boolean(str(opts.cookie));
      const v = neteaseVipCached();
      if (v) {
        const end = str(v.expireAt).slice(0, 10);
        out.endDate = end;
        out.vip = v.vip === true ? true : (end ? end >= day() : false);
      }
      return out;
    }
    if (s === 'kugou') {
      out.login = Boolean(str(kugouUserid(c)) && str(kugouToken(c)));
      const v = kugouVipCached(kugouUserid(c));
      if (v) {
        /* 缓存里到期日字段叫 endDate（endAt 是同日的时间串），别写成 vipEndTime 那种不存在的键，
           否则永远取到空串 → 会员被当没会员 → 全被压到 128k。 */
        const end = str(v.endDate || v.vipEndTime || v.musicEndDate).slice(0, 10);
        out.endDate = end;
        /* 酷狗会员到期日是「最后一天」口径：当天仍算有效 */
        out.vip = (v.expired !== true) && (end ? end >= day() : false);
      }
      return out;
    }
    if (s === 'qq') {
      out.login = qqLoggedIn(c);
      const v = qqVipLive(c);
      if (v && v.known) {
        out.vip = Boolean(v.live);
        out.endDate = str(v.endDate);
      }
      return out;
    }
  } catch { /* 读缓存失败一律按 unknown 走 */ }
  return out;
}

/** 只该走免费档？明确知道「没会员」才算，未知不算。 */
export function freeTier(acct) {
  return Boolean(acct && acct.vip === false);
}

/** 明确没登录？未知不算。 */
export function loggedOut(acct) {
  return Boolean(acct && acct.login === false);
}

/** 日志/提示用的一句话。 */
export function accountNote(acct) {
  if (!acct) return '';
  if (loggedOut(acct)) return '未登录';
  if (acct.vip === true) return acct.endDate ? `会员（到 ${acct.endDate}）` : '会员';
  if (acct.vip === false) return acct.endDate ? `没会员（${acct.endDate} 已到期）` : '没会员';
  return '登录/会员未知';
}
