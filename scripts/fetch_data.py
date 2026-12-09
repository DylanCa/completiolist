#!/usr/bin/env python3
"""Fetch a Steam library + achievement progress + time-to-100% + tags into data/library.json.

Runs in a GitHub Action (see .github/workflows/update-data.yml) so the Steam API key
stays a repository secret and never reaches the browser.

Env vars:
  STEAM_API_KEY   required. Get one at https://steamcommunity.com/dev/apikey
  STEAM_ID        required. Your SteamID64 (17 digits) or your custom profile URL name.
  MAX_NEW_HLTB    optional. Max HowLongToBeat lookups per run (default 150). Results are cached.
  CACHE_DAYS      optional. Refresh cached global %/tags/HLTB after this many days (default 30).

Sources:
  - Steam Web API: owned games, your achievements, global achievement rarity.
  - SteamSpy: community tags (top user tags with vote counts).
  - HowLongToBeat (unofficial, via the howlongtobeatpy package): completionist time.
    HLTB has no official API; this can break when they change their site. When it fails
    the game just shows "time unknown" and the site falls back to an estimate.
"""
from __future__ import annotations

import json
import math
import os
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "library.json"
API = "https://api.steampowered.com"
NOW = time.time()

session = requests.Session()
session.headers["User-Agent"] = "steam-completionist-picker/1.0"


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def get_json(url, params=None, tries=3, pause=1.0):
    for i in range(tries):
        try:
            r = session.get(url, params=params, timeout=30)
            if r.status_code == 429:
                time.sleep(10 * (i + 1))
                continue
            if r.status_code in (400, 403, 500) and "GetPlayerAchievements" in url:
                # Steam answers 400/500 for games without stats. Not an error for us.
                return r.json() if r.headers.get("content-type", "").startswith("application/json") else None
            r.raise_for_status()
            return r.json()
        except (requests.RequestException, ValueError) as e:
            log(f"  ! {url} failed ({e}), try {i + 1}/{tries}")
            time.sleep(pause * (i + 1))
    return None


def resolve_steam_id(key, sid):
    if re.fullmatch(r"\d{17}", sid):
        return sid
    data = get_json(f"{API}/ISteamUser/ResolveVanityURL/v1/", {"key": key, "vanityurl": sid})
    resp = (data or {}).get("response", {})
    if resp.get("success") != 1:
        sys.exit(f"Could not resolve STEAM_ID '{sid}' to a SteamID64.")
    return resp["steamid"]


def fresh(entry, field):
    return entry and entry.get(field) is not None and NOW - entry.get(field + "_at", 0) < CACHE_DAYS * 86400


def difficulty_from_percents(percents):
    """0 (trivial) .. 100 (brutal), from the global unlock % of achievements.
    Log scale on the rarest achievement: 100% -> 0, 10% -> 50, 1% -> 100.
    GUESS: rarity is only a proxy. Rare can mean grindy rather than hard."""
    if not percents:
        return None
    rarest = max(min(percents), 0.05)
    return round(max(0.0, min(1.0, (2 - math.log10(rarest)) / 2)) * 100)


def hltb_lookup(name, appid):
    try:
        from howlongtobeatpy import HowLongToBeat
    except ImportError:
        return None
    clean = re.sub(r"[™®©]", "", name).strip()
    try:
        results = HowLongToBeat(0.4).search(clean) or []
    except Exception as e:  # the library raises many things when HLTB changes
        log(f"  ! HLTB error for {name}: {e}")
        return None
    if not results:
        return {"found": False}
    # Prefer an exact Steam app id match, then the best name similarity.
    best = None
    for e in results:
        js = e.json_content or {}
        if str(js.get("profile_steam")) == str(appid):
            best = e
            break
    if best is None:
        best = max(results, key=lambda e: e.similarity)
        if best.similarity < 0.75:
            return {"found": False}
    def h(v):
        return round(float(v), 1) if v and float(v) > 0 else None
    return {
        "found": True,
        "id": best.game_id,
        "name": best.game_name,
        "main": h(best.main_story),
        "extra": h(best.main_extra),
        "completionist": h(best.completionist),
        "match": "steam_id" if str((best.json_content or {}).get("profile_steam")) == str(appid) else round(best.similarity, 2),
    }


def main():
    key = os.environ.get("STEAM_API_KEY")
    sid = os.environ.get("STEAM_ID")
    if not key or not sid:
        sys.exit("Set STEAM_API_KEY and STEAM_ID (as GitHub repository secrets).")
    max_hltb = int(os.environ.get("MAX_NEW_HLTB", "150"))

    old = {}
    if OUT.exists():
        try:
            old = {str(g["appid"]): g for g in json.loads(OUT.read_text())["games"]}
        except Exception:
            old = {}

    steamid = resolve_steam_id(key, sid)
    owned = get_json(f"{API}/IPlayerService/GetOwnedGames/v1/", {
        "key": key, "steamid": steamid, "include_appinfo": 1, "include_played_free_games": 1,
    })
    games = (owned or {}).get("response", {}).get("games")
    if not games:
        sys.exit("No games returned. Is your Steam profile AND 'Game details' set to Public?")
    log(f"{len(games)} owned games")

    out_games, hltb_done = [], 0
    for idx, g in enumerate(sorted(games, key=lambda x: -x.get("playtime_forever", 0))):
        appid = str(g["appid"])
        prev = old.get(appid, {})
        entry = {
            "appid": g["appid"],
            "name": g.get("name", f"App {appid}"),
            "playtime_h": round(g.get("playtime_forever", 0) / 60, 1),
            "last_played": g.get("rtime_last_played") or None,
        }
        log(f"[{idx + 1}/{len(games)}] {entry['name']}")

        # Your own achievement progress (always refreshed).
        pa = get_json(f"{API}/ISteamUserStats/GetPlayerAchievements/v1/", {
            "key": key, "steamid": steamid, "appid": appid, "l": "english",
        })
        achs = ((pa or {}).get("playerstats") or {}).get("achievements") or []
        unlocked = {a["apiname"] for a in achs if a.get("achieved")}
        entry["ach_total"] = len(achs)
        entry["ach_done"] = len(unlocked)

        # Global rarity (cached).
        if achs and fresh(prev, "global"):
            glob = prev["global"]
        elif achs:
            gp = get_json(f"{API}/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/", {"gameid": appid})
            glob = {a["name"]: round(float(a["percent"]), 2)
                    for a in ((gp or {}).get("achievementpercentages") or {}).get("achievements", [])}
        else:
            glob = {}
        if achs:
            entry["global"], entry["global_at"] = glob, prev.get("global_at") if fresh(prev, "global") else NOW
            all_p = list(glob.values())
            left_p = [p for n, p in glob.items() if n not in unlocked]
            entry["difficulty"] = difficulty_from_percents(all_p)
            entry["difficulty_left"] = difficulty_from_percents(left_p) if left_p else 0
            entry["rarest_pct"] = min(all_p) if all_p else None
            entry["rarest_left_pct"] = min(left_p) if left_p else None
            entry["median_pct"] = sorted(all_p)[len(all_p) // 2] if all_p else None

        # Tags from SteamSpy (cached, 1 req/sec limit).
        if fresh(prev, "tags"):
            entry["tags"], entry["tags_at"] = prev["tags"], prev["tags_at"]
        else:
            sp = get_json("https://steamspy.com/api.php", {"request": "appdetails", "appid": appid})
            tags = (sp or {}).get("tags") or {}
            if isinstance(tags, dict):
                entry["tags"] = [t for t, _ in sorted(tags.items(), key=lambda kv: -kv[1])][:12]
            else:
                entry["tags"] = []
            entry["tags_at"] = NOW
            time.sleep(1.05)

        # Time to 100% from HowLongToBeat (cached; only for games with achievements).
        if fresh(prev, "hltb"):
            entry["hltb"], entry["hltb_at"] = prev["hltb"], prev["hltb_at"]
        elif achs and entry["ach_done"] < entry["ach_total"] and hltb_done < max_hltb:
            res = hltb_lookup(entry["name"], appid)
            hltb_done += 1
            if res is not None:
                entry["hltb"], entry["hltb_at"] = res, NOW
            elif prev.get("hltb"):
                entry["hltb"], entry["hltb_at"] = prev["hltb"], prev.get("hltb_at", 0)
            time.sleep(1.5)
        elif prev.get("hltb"):
            entry["hltb"], entry["hltb_at"] = prev["hltb"], prev.get("hltb_at", 0)

        out_games.append(entry)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "games": out_games,
    }, ensure_ascii=False, separators=(",", ":")))
    done = sum(1 for g in out_games if g["ach_total"] and g["ach_done"] == g["ach_total"])
    log(f"Wrote {OUT} with {len(out_games)} games, {done} at 100%. HLTB lookups this run: {hltb_done}")


CACHE_DAYS = float(os.environ.get("CACHE_DAYS", "30"))

if __name__ == "__main__":
    main()
