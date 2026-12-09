// GET /api/game?appid=620&name=Portal%202
// Everything about a game that is the same for every visitor: achievement rarity and hints,
// Steam tags, Steam rating, Metacritic, DLC count and HowLongToBeat times.
// Cached on Vercel's CDN for a week, so each game is only looked up once a week for everyone.
import { handler, json, steam, getJson, appIds } from "./_lib/steam.js";
import { hltbLookup } from "./_lib/hltb.js";
import { achievementHints } from "./_lib/hints.js";

const GENERIC = new Set(["Singleplayer", "Multiplayer", "Great Soundtrack", "Controller", "Steam Achievements", "Full controller support", "Family Friendly", "Classic", "Masterpiece", "Addictive", "Replay Value", "Beautiful", "Moddable"]);
let tagNames = null; // tagid -> name, kept while the function instance is warm

async function getTagNames() {
  if (tagNames) return tagNames;
  const r = await steam("/IStoreService/GetTagList/v1/", { language: "english" });
  tagNames = Object.fromEntries((r?.response?.tags || []).map((t) => [t.tagid, t.name]));
  return tagNames;
}

async function storeItem(appid) {
  const input = {
    ids: [{ appid: Number(appid) }],
    context: { language: "english", country_code: "US", steam_realm: 1 },
    data_request: { include_tag_count: 20, include_reviews: true },
  };
  const [names, r] = await Promise.all([
    getTagNames(),
    steam("/IStoreBrowseService/GetItems/v1/", { input_json: JSON.stringify(input) }, { allowErrors: true }),
  ]);
  const item = r?.response?.store_items?.[0];
  const list = item?.tags?.length
    ? [...item.tags].sort((a, b) => (b.weight || 0) - (a.weight || 0)).map((t) => t.tagid)
    : item?.tagids || [];
  const rv = item?.reviews?.summary_filtered || item?.reviews?.summary_unfiltered;
  return {
    // Drop tags that describe nearly every game and say nothing about taste.
    tags: list.map((id) => names[id]).filter((t) => t && !GENERIC.has(t)).slice(0, 12),
    rating: rv?.review_count ? { pct: rv.percent_positive, count: rv.review_count, label: rv.review_score_label } : null,
  };
}

async function globalPercents(appid) {
  const r = await steam("/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/", { gameid: appid }, { allowErrors: true });
  const list = r?.achievementpercentages?.achievements || [];
  return Object.fromEntries(list.map((a) => [a.name, Math.round(parseFloat(a.percent) * 100) / 100]));
}

async function schema(appid) {
  const r = await steam("/ISteamUserStats/GetSchemaForGame/v2/", { appid, l: "english" }, { allowErrors: true });
  return r?.game?.availableGameStats?.achievements || [];
}

// Metacritic score and DLC count from the store page data.
async function storeDetails(appid) {
  const r = await getJson(`https://store.steampowered.com/api/appdetails?appids=${appid}&l=english&cc=us`, { allowErrors: true });
  const d = r?.[appid]?.success ? r[appid].data : null;
  if (!d) return {};
  return { metacritic: d.metacritic?.score ?? null, dlc: (d.dlc || []).length, type: d.type };
}

// Steam user rating: % positive over all reviews.
async function rating(appid) {
  const r = await getJson(`https://store.steampowered.com/appreviews/${appid}?json=1&language=all&purchase_type=all&num_per_page=0&cursor=*`, { allowErrors: true });
  const s = r?.query_summary;
  if (!s?.total_reviews) return null;
  return { pct: Math.round((s.total_positive / s.total_reviews) * 100), count: s.total_reviews, label: s.review_score_desc };
}

const safe = (p, fallback) => p.catch(() => fallback);

export const GET = handler(async (params) => {
  const [appid] = appIds(params, 1);
  const name = (params.get("name") || "").slice(0, 200);
  const [global, ach, item, store, hltb] = await Promise.all([
    safe(globalPercents(appid), {}),
    safe(schema(appid), []),
    safe(storeItem(appid), {}),
    safe(storeDetails(appid), {}),
    name ? hltbLookup(name, appid).catch((e) => ({ error: String(e.message || e) })) : null,
  ]);
  // Rating from the store item; fall back to the public reviews endpoint.
  const steamRating = item.rating || await safe(rating(appid), null);
  // Don't cache a failed HLTB lookup for a week; retry after an hour.
  const ok = !hltb || !hltb.error;
  return json({
    appid: Number(appid),
    global,
    hints: achievementHints(ach),
    tags: item.tags || [],
    rating: steamRating,
    metacritic: store.metacritic ?? null,
    dlc: store.dlc ?? 0,
    hltb,
  }, { maxAge: 3600, sMaxAge: ok ? 604800 : 3600 });
});
