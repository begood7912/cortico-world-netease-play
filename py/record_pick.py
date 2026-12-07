#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""快路径点播之后补记一次「点歌次数」。

addplay.py 是在播放成功后自己记账的；快路径没走它，所以由这里补上。
只记账、不动「我喜欢的音乐」（auto_fav=False，那条已经按用户要求关掉了）。

用法: python record_pick.py '{"songId":"123","name":"永夜","artist":"谭维维"}'

4.0.0（用户口径）：播放后补查发现「这条 ID 的歌名记错了」，走 mode=fix
  —— 只改已有条目的 name/artist，**不加次数、不新建条目**；找不到键就写一行
  external.log 退出。防的是「点歌那一刻按请求名记账，实际放的却是另一首」的污染。

0.17.41（用户口径）：「必须是全数字才算成功，因为来源一定是数字」。
所以这条链路只认歌曲 id：
  · 有 songId 且是数字 → 直接记；
  · 没有 songId → 在账本里按「歌名 + 歌手」找已有的数字 id 复用；
  · 还找不到 → **不记**，写一行 external.log 说清原因，然后正常退出。
以前这里会拿中文歌名当 key，而 pick_ledger.record() 里是 `str(int(sid))`，
于是抛 ValueError 被 stdio:ignore 吞掉 —— 账本静默少记一次，查都没法查。
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

try:
    import pick_ledger
except Exception as e:  # 账本模块坏了不该影响播放
    print("IMPORT_FAIL %r" % (e,))
    sys.exit(0)


def _log_external(why, name, artist, sid, ok=False):
    """快路径是 detached + stdio:ignore 起的，stdout 没人看 —— 失败必须落盘。"""
    try:
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        log_dir = os.path.join(root, "data", "log")
        os.makedirs(log_dir, exist_ok=True)
        row = {
            "at": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "endpoint": "proc",
            "action": "recordPick",
            "ok": bool(ok),
            "why": why,
            "name": name,
            "artist": artist,
            "songId": sid,
        }
        with open(os.path.join(log_dir, "external.log"), "a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
    except Exception:
        pass


def _find_key(songs, client, ids):
    """账本里按候选 id 找已有的键：先按 client 精确配，再退到裸 id 任意 client。"""
    if client:
        for sid in ids:
            k = "%s:%s" % (client, sid)
            if k in songs:
                return k
    for sid in ids:
        for k in songs:
            if str(k).split(":")[-1] == sid:
                return k
    return ""


def main():
    try:
        payload = json.loads(sys.argv[1] if len(sys.argv) > 1 else "{}")
    except Exception:
        payload = {}
    name = (payload.get("name") or "").strip()
    artist = (payload.get("artist") or "").strip()
    sid = str(payload.get("songId") or "").strip()
    client = str(payload.get("client") or "").strip()
    mode = str(payload.get("mode") or "").strip() or "record"
    if not name:
        sys.exit(0)

    # 4.0.0：纠正模式 —— 只改名字/歌手，次数不动；键找不到就记现场走人，
    # 绝不新建一条（新建就是又一次污染）。
    if mode == "fix":
        ids = [str(x).strip() for x in (payload.get("ids") or []) if str(x).strip()]
        if sid and sid not in ids:
            ids.insert(0, sid)
        try:
            led = pick_ledger._load()
        except Exception:
            led = {}
        songs = led.get("songs") or {}
        key = _find_key(songs, client, ids)
        if not key:
            _log_external("fix-no-key", name, artist, ",".join(ids))
            sys.exit(0)
        try:
            rec = songs[key]
            rec["name"] = name
            if artist:
                rec["artist"] = artist
            pick_ledger._save(led)
            try:
                pick_ledger._write_board(led)
            except Exception:
                pass
            _log_external("fix-applied", name, artist, key, ok=True)
        except Exception as e:
            _log_external("fix-fail", name, artist, key)
            print("FIX_FAIL %r" % (e,))
        sys.exit(0)

    # #40（用户口径）：账本键改「client:sid」——两家 id 都是纯数字，不分家会撞号。
    # 0.1.39（测试8）：没有 client 的老链路按网易云算，键也统一带前缀（跟账本迁移对齐）。
    if not client and sid.isdigit():
        client = "netease-client"
    # 4.0.0（用户现场）：QQ 的 songmid（000mvdhJ0oXejQ）、酷狗的 hash 都不是纯数字，
    # 以前一律 `sid.isdigit()` 才记账 —— 用户在 QQ / 酷狗听了二十遍《蜉蝣志》一条都没进账本。
    # 键还是「client:sid」，只要有 sid 就记：唯一性本来就该由各家自己的 id 保证。
    if not client and sid:
        client = "netease-client" if sid.isdigit() else "unknown"
    key = "%s:%s" % (client, sid) if (client and sid) else ""
    if not key:
        # 账本里找同名（+同歌手）的已有条目，复用它的 id，避免同一首歌被记成两条
        try:
            led = pick_ledger._load()
        except Exception:
            led = {}
        for k, rec in (led.get("songs") or {}).items():
            bare = str(k).split(":")[-1]
            if not bare.isdigit():
                continue
            if str(k).split(":")[0] not in ("", client):
                continue
            if (rec.get("name") or "").strip() != name:
                continue
            if artist and (rec.get("artist") or "").strip() and artist not in (rec.get("artist") or ""):
                continue
            key = str(k)
            break

    if not key:
        # 用户口径：不是数字就不算成功。不记、不编 id，留一行现场。
        _log_external("no-numeric-id", name, artist, sid)
        print("SKIP no-numeric-id：%s（不记账）" % name)
        sys.exit(0)

    # #40：非网易云的点歌走「client:sid」键，直接写账本（pick_ledger.record 只收纯数字 id，
    # 那条契约留给 addplay/网易云老链路，不去动它）。
    if ":" in key:
        try:
            led = pick_ledger._load()
            rec = led["songs"].get(key) or {"name": name, "artist": artist, "client": client, "count": 0}
            rec["count"] = int(rec.get("count", 0)) + 1
            rec["name"] = name or rec.get("name", "")
            rec["artist"] = artist or rec.get("artist", "")
            rec["client"] = client
            rec["last"] = time.strftime("%Y-%m-%d %H:%M")
            led["songs"][key] = rec
            pick_ledger._save(led)
            # 0.1.39（测试8）：这条链路以前只写 json，不补流水/看板；
            # 用户要求「记录库固定歌名/演唱者/客户端/ID」，两份人看的也跟着更新。
            try:
                pick_ledger._append_log(sid, name, artist, rec["count"])
                pick_ledger._write_board(led)
            except Exception:
                pass
            print("记账完成：%s（%s）" % (name, key))
        except Exception as e:
            _log_external("record-fail", name, artist, sid)
            print("RECORD_FAIL %r" % (e,))
        sys.exit(0)

    try:
        r = pick_ledger.record(None, None, [(key, name, artist)], fav_at=2, auto_fav=False)
        print(pick_ledger.summary(r) or "记账完成")
    except Exception as e:
        _log_external("record-fail", name, artist, sid)
        print("RECORD_FAIL %r" % (e,))


if __name__ == "__main__":
    main()

