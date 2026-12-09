# What should I 100% next?

A static GitHub Pages site that ranks your unfinished Steam games by how good a 100% run they'd be for you right now: time left, challenge, your favourite tags, and how far along you already are.

![preview](preview.png)

## How it works

A browser page can't call the Steam Web API itself (no CORS, and the API key would be public), and HowLongToBeat / SteamSpy aren't browser-friendly either. So the work is split in two:

1. **A GitHub Action** (`.github/workflows/update-data.yml`) runs daily, or when you press "Run workflow". It runs `scripts/fetch_data.py`, which uses your API key from a repo secret and writes `data/library.json`. It commits that file (so lookups are cached between runs) and deploys the site.
2. **The site** (`index.html`, `app.js`, `style.css`, no build step) reads `data/library.json` and does all the ranking in your browser. Sliders and tag choices are saved in localStorage.

Tradeoff: the list is only as fresh as the last Action run (daily by default). Unlocking an achievement won't show until the next run, or until you trigger it manually.

| Data | Source | Notes |
|---|---|---|
| Owned games, playtime | Steam `GetOwnedGames` | Your profile **and** "Game details" must be public |
| Your achievements, completed games | Steam `GetPlayerAchievements` | "Completed" = every achievement unlocked |
| Achievement rarity → challenge | Steam `GetGlobalAchievementPercentagesForApp` | Cached 30 days |
| Tags | SteamSpy `appdetails` (community tags) | Cached 30 days, 1 request/sec |
| Time to 100% | HowLongToBeat "Completionist", via `howlongtobeatpy` | Unofficial, can break. Cached 30 days, 150 new lookups per run |

## Setup (about 5 minutes)

1. Create a **public** GitHub repo (free GitHub Pages needs public) and push this folder to `main`.
2. Get a Steam Web API key at https://steamcommunity.com/dev/apikey.
3. In the repo: **Settings → Secrets and variables → Actions → New repository secret**:
   - `STEAM_API_KEY`: your key. Only put it here, never in a file or a chat.
   - `STEAM_ID`: your SteamID64 (17 digits) or your custom profile URL name.
4. **Settings → Pages → Source: GitHub Actions.**
5. On Steam: Profile → Edit Profile → Privacy Settings → set **My profile** and **Game details** to Public.
6. **Actions → "Update Steam data and deploy" → Run workflow.** The first run can take a while with a big library (about 3 s per game for tags and HLTB). Later runs reuse the cache.

Until the first run finishes, the site shows `data/sample.json` and says so at the top.

Heads-up: since the repo is public, `data/library.json` is public too. It holds the same things your public Steam profile shows.

## How the score works (first version, all tweakable)

- **Time left**: HLTB completionist hours, blended 60/40 between "share of achievements left" and "hours not yet played". Without HLTB, a rough guess from your own pace, shown with `~`. Games with an unknown time get a neutral time score.
- **Challenge** (0–100): log scale on the rarest *remaining* achievement's global unlock %. 100% of players → 0, 10% → 50, 1% → 100. Labels: chill, easy, moderate, hard, brutal. Rarity is a proxy. A rare achievement can mean grindy or missable rather than hard.
- **Tags**: favourite tags you pick, weighted by how high they rank on the game. "Pick from my playtime" guesses them from the top tags of the games you played most.
- **Already started**: share of achievements done.
- The four are combined with the weight sliders. Games with no achievements are skipped. 100% games appear under "Completed games".

## Run locally

```bash
python -m http.server     # then open http://localhost:8000
STEAM_API_KEY=... STEAM_ID=... python scripts/fetch_data.py   # optional, to refresh data locally
```
