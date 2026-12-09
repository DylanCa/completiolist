// GET /api/profile?q=<profile URL | custom URL name | SteamID64>
// Resolves the profile and returns the owned games list.
import { handler, json, steam, HttpError } from "./_lib/steam.js";

async function resolve(q) {
  q = q.trim();
  const m = q.match(/steamcommunity\.com\/(id|profiles)\/([^/?#]+)/i);
  if (m && m[1].toLowerCase() === "profiles") q = m[2];
  else if (m) q = m[2];
  if (/^\d{17}$/.test(q)) return q;
  if (!/^[\w-]{2,64}$/.test(q)) throw new HttpError(400, "That doesn't look like a Steam profile name, URL or ID.");
  const r = await steam("/ISteamUser/ResolveVanityURL/v1/", { vanityurl: q });
  if (r?.response?.success !== 1) throw new HttpError(404, `No Steam profile found for "${q}".`);
  return r.response.steamid;
}

export const GET = handler(async (params) => {
  const steamid = await resolve(params.get("q") || "");
  const [summary, owned] = await Promise.all([
    steam("/ISteamUser/GetPlayerSummaries/v2/", { steamids: steamid }),
    steam("/IPlayerService/GetOwnedGames/v1/", { steamid, include_appinfo: 1, include_played_free_games: 1 }),
  ]);
  const p = summary?.response?.players?.[0] || {};
  const games = owned?.response?.games;
  if (!games) {
    throw new HttpError(403, "This profile's game details are private. In Steam: Edit Profile → Privacy Settings → set My profile and Game details to Public.");
  }
  return json({
    steamid,
    name: p.personaname || steamid,
    avatar: p.avatarmedium || null,
    games: games.map((g) => ({
      appid: g.appid,
      name: g.name || `App ${g.appid}`,
      playtime_h: Math.round((g.playtime_forever || 0) / 6) / 10,
      last_played: g.rtime_last_played || null,
    })),
  }, { maxAge: 300 });
});
