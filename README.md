# What should I 100% next?

Type in any public Steam profile and get a ranked list of unfinished games that would make a good 100% run: time left, challenge, your favourite tags, and how far along you already are.

Hosted on **Vercel**: the page in `public/` is static, and the small functions in `api/` call the Steam API with a key that stays on the server.

## How it works

| Route | What it does | Cache |
|---|---|---|
| `api/profile?q=` | Resolves a profile URL, custom name or SteamID64, returns the owned games | 5 min, browser |
| `api/progress?steamid=&appids=` | Your unlocked achievements, 40 games per call | 5 min, browser (6 h in localStorage) |
| `api/game?appid=&name=` | Global achievement rarity, Steam tags, HowLongToBeat times | **1 week on Vercel's CDN**, shared by every visitor |

Because the per-game data is the same for everyone and cached for a week, each game costs Steam and HLTB one lookup per week, however many people use the site.

Sources:
- **Steam Web API**: owned games, your achievements, global unlock %, store tags (`IStoreBrowseService/GetItems` + `IStoreService/GetTagList`).
- **HowLongToBeat**: "Completionist" time. HLTB has **no official API**. `api/_lib/hltb.js` copies what their site does (same approach as the `howlongtobeatpy` library). It can break when HLTB changes their site, and they may block Vercel's servers. When that happens, games show "time unknown" or a `~` estimate from your own pace.

The profile being looked up must have **My profile** and **Game details** set to Public in Steam's privacy settings.

## Deploy on Vercel

1. Get a Steam Web API key at https://steamcommunity.com/dev/apikey.
2. On https://vercel.com/new, import this GitHub repo. Framework preset: **Other**. Leave build settings empty (`vercel.json` points the output at `public/`).
3. Before deploying, open **Environment Variables** and add `STEAM_API_KEY` with your key. Only put it there, never in a file or a chat.
4. Deploy. Every push to `main` redeploys, and other branches get preview URLs.

Limits to know: Steam allows 100,000 API calls per day per key. A first visit with a 500-game library makes roughly 520 calls, and revisits within 6 hours make 0. Vercel's free Hobby plan is for non-commercial use.

## How the score works (first version, all tweakable)

- **Time left**: HLTB completionist hours, blended 60/40 between "share of achievements left" and "hours not yet played". Without HLTB, a rough guess from your own pace, shown with `~`.
- **Challenge** (0–100): log scale on the rarest *remaining* achievement's global unlock %. 100% of players → 0, 10% → 50, 1% → 100. Rarity is a proxy. A rare achievement can mean grindy or missable rather than hard.
- **Tags**: favourite tags you pick, weighted by how high they rank on the game. "Pick from my playtime" guesses them from your most-played games.
- **Already started**: share of achievements done.
- The four are combined with the weight sliders, which are saved in the browser.

## Run locally

```bash
STEAM_API_KEY=your_key npm run dev    # http://localhost:3000, no dependencies needed
# or: npx vercel dev
```
