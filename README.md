# What should I 100% next?

Type in any public Steam profile and get a ranked list of unfinished games that would make a good 100% run: time left, challenge, your favourite tags, and how far along you already are.

Hosted on **Vercel**: the page in `public/` is static, and the small functions in `api/` call the Steam API with a key that stays on the server.

## How it works

| Route | What it does | Cache |
|---|---|---|
| `api/profile?q=` | Resolves a profile URL, custom name or SteamID64, returns the owned games | 5 min, browser |
| `api/progress?steamid=&appids=` | Your unlocked achievements, 40 games per call | 1 week in localStorage |
| `api/game?appid=&name=` | Achievement rarity and hints, Steam tags, Steam rating, Metacritic, DLC count, HowLongToBeat times | **1 week on Vercel's CDN**, shared by every visitor |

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

Limits to know: Steam allows 100,000 API calls per day per key. A first visit with a 500-game library makes roughly 520 calls, and revisits within a week make 0. Vercel's free Hobby plan is for non-commercial use.

## How the ranking works (weights are guesses)

Enter a profile. The site reads your games and achievements, finds your 100% games, works out your favourite tags from where your playtime went, then ranks every unfinished game with achievements. Each criterion can be switched off with a checkbox, and the list can be filtered by tag:

| Criterion | Weight | How |
|---|---|---|
| Matches my favourite tags | 30 | Overlap between the game's top tags and your most played tags |
| Shorter to finish | 25 | HLTB completionist time minus your progress. Without it: HLTB "main + extras" × 1.4, or your own pace (`~`) |
| Well rated | 20 | Average of Steam rating % and Metacritic |
| Easier achievements | 15 | Log scale on the rarest *remaining* achievement's unlock % |
| Already started | 10 | Share of achievements done |
| Avoid online / multiple playthroughs / DLC | −12 / −4 per run / −3 | Penalties |

The profile card also shows your completionist profile: how many games you've 100%'d, how long you usually play them, their typical HLTB length and difficulty, and the tags you finish most.

Online achievements, playthroughs (difficulty modes, endings, New Game+) and grind are guessed from achievement descriptions (`api/_lib/hints.js`), so treat them as hints. Steam doesn't say which achievements need DLC, so the site only shows how many DLC the game has.

Your achievements and all game details are cached in your browser for a week. "Reload everything now" at the bottom forces a refresh.

## Run locally

```bash
STEAM_API_KEY=your_key npm run dev    # http://localhost:3000, no dependencies needed
# or: npx vercel dev
```
