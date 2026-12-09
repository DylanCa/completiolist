// GET /api/game?appid=620&name=Portal%202
// Data that is the same for everyone: global achievement rarity, Steam tags, HowLongToBeat times.
// Cached on Vercel's CDN for a week, so each game is only looked up once for all visitors.
import { handler, json, steam, appIds } from "./_lib/steam.js";
import { hltbLookup } from "./_lib/hltb.js";

const GENERIC = new Set(["Singleplayer", "Multiplayer", "Great Soundtrack", "Controller", "Steam Achievements", "Full controller support", "Family Friendly", "Classic", "Masterpiece", "Addictive", "Replay Value", "Beautiful", "Moddable"]);
let tagNames = null; // tagid -> name, kept while the function instance is warm

async function getTagNames() {
  if (tagNames) return tagNames;
  const r = await steam("/IStoreService/GetTagList/v1/", { language: "english" });
  tagNames = Object.fromEntries((r?.response?.tags || []).map((t) => [t.tagid, t.name]));
  return tagNames;
}

async function tags(appid) {
  const input = {
    ids: [{ appid: Number(appid) }],
    context: { language: "english", country_code: "US", steam_realm: 1 },
    data_request: { include_tag_count: 20 },
  };
  const [names, r] = await Promise.all([
    getTagNames(),
    steam("/IStoreBrowseService/GetItems/v1/", { input_json: JSON.stringify(input) }, { allowErrors: true }),
  ]);
  const item = r?.response?.store_items?.[0];
  const list = item?.tags?.length
    ? [...item.tags].sort((a, b) => (b.weight || 0) - (a.weight || 0)).map((t) => t.tagid)
    : item?.tagids || [];
  // Drop tags that describe nearly every game and say nothing about taste.
  return list.map((id) => names[id]).filter((t) => t && !GENERIC.has(t)).slice(0, 12);
}

async function globalPercents(appid) {
  const r = await steam("/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/", { gameid: appid }, { allowErrors: true });
  const list = r?.achievementpercentages?.achievements || [];
  return Object.fromEntries(list.map((a) => [a.name, Math.round(parseFloat(a.percent) * 100) / 100]));
}

export const GET = handler(async (params) => {
  const [appid] = appIds(params, 1);
  const name = (params.get("name") || "").slice(0, 200);
  const [global, tagList, hltb] = await Promise.all([
    globalPercents(appid).catch(() => ({})),
    tags(appid).catch(() => []),
    name ? hltbLookup(name, appid).catch((e) => ({ error: String(e.message || e) })) : null,
  ]);
  // Don't cache a failed HLTB lookup for a week; retry after an hour.
  const ok = !hltb || !hltb.error;
  return json({ appid: Number(appid), global, tags: tagList, hltb }, { maxAge: 3600, sMaxAge: ok ? 604800 : 3600 });
});
