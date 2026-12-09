// GET /api/progress?steamid=...&appids=1,2,3 (max 40)
// Your unlocked achievements per game. null = the game has no achievements.
import { handler, json, steam, steamId, appIds } from "./_lib/steam.js";

export const GET = handler(async (params) => {
  const steamid = steamId(params);
  const ids = appIds(params, 40);
  const out = {};
  await Promise.all(ids.map(async (appid) => {
    const r = await steam("/ISteamUserStats/GetPlayerAchievements/v1/", { steamid, appid }, { allowErrors: true })
      .catch(() => null);
    const achs = r?.playerstats?.achievements;
    out[appid] = achs?.length
      ? { total: achs.length, unlocked: achs.filter((a) => a.achieved).map((a) => a.apiname) }
      : null;
  }));
  return json(out, { maxAge: 300 });
});
