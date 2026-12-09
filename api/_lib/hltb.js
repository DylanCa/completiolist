// HowLongToBeat lookup. HLTB has NO official API: this copies what their own website does
// (same approach as the howlongtobeatpy library, Dec 2026). It will break when they change
// their site, and they may block requests from cloud servers. Every caller treats a failure
// as "time unknown".
const BASE = "https://howlongtobeat.com/";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const HEADERS = { "User-Agent": UA, referer: BASE };

let session = null; // { searchPath, auth, at } kept while the function instance is warm

async function text(url) {
  const r = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`HLTB ${r.status} on ${url}`);
  return r.text();
}

// The search endpoint path is hidden in one of the Next.js chunks; find the fetch(... POST ...) call.
async function findSearchPath() {
  const html = await text(BASE);
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]*\/_next\/static\/chunks\/[^"]+)"/g)].map((m) => m[1]);
  const re = /fetch\s*\(\s*["'`]\/api\/([a-zA-Z0-9_/]+)[^"'`]*["'`]\s*,\s*{[^}]*method:\s*["'`]POST["'`][^}]*}/is;
  for (const src of scripts) {
    const js = await text(new URL(src, BASE)).catch(() => "");
    const m = js.match(re);
    if (m) return `api/${m[1].replace(/\/+$/, "")}`;
  }
  return "api/s";
}

async function getAuth(searchPath) {
  const r = await fetch(`${BASE}${searchPath}/init?t=${Date.now()}`, { headers: HEADERS, signal: AbortSignal.timeout(10000) });
  if (!r.ok) return null;
  const data = await r.json();
  const auth = { token: data.token };
  for (const [k, v] of Object.entries(data)) {
    if (/key/i.test(k)) auth.key = v;
    else if (/val/i.test(k)) auth.val = v;
  }
  return auth;
}

async function getSession(force) {
  if (!force && session && Date.now() - session.at < 10 * 60 * 1000) return session;
  const searchPath = await findSearchPath();
  session = { searchPath, auth: await getAuth(searchPath), at: Date.now() };
  return session;
}

async function search(name, force = false) {
  const s = await getSession(force);
  const headers = { ...HEADERS, "content-type": "application/json", accept: "*/*", origin: BASE };
  const body = {
    searchType: "games", searchTerms: name.split(/\s+/), searchPage: 1, size: 20,
    searchOptions: {
      games: { userId: 0, platform: "", sortCategory: "popular", rangeCategory: "main", rangeTime: { min: 0, max: 0 },
        gameplay: { perspective: "", flow: "", genre: "", difficulty: "" }, rangeYear: { max: "", min: "" }, modifier: "hide_dlc" },
      users: { sortCategory: "postcount" }, lists: { sortCategory: "follows" }, filter: "", sort: 0, randomizer: 0,
    },
    useCache: true,
  };
  if (s.auth) {
    headers["x-auth-token"] = String(s.auth.token);
    if (s.auth.key) { headers["x-hp-key"] = String(s.auth.key); headers["x-hp-val"] = String(s.auth.val); body[s.auth.key] = s.auth.val; }
  }
  const r = await fetch(BASE + s.searchPath, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  if ((r.status === 401 || r.status === 403 || r.status === 404) && !force) return search(name, true);
  if (!r.ok) throw new Error(`HLTB search failed (${r.status})`);
  return (await r.json())?.data || [];
}

const norm = (s) => String(s || "").toLowerCase().replace(/[™®©:'’\-–—.,!?]/g, " ").replace(/\s+/g, " ").trim();
function similarity(a, b) {
  a = norm(a); b = norm(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const grams = (s) => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
  const A = grams(a), B = grams(b);
  let hit = 0;
  for (const [g, n] of A) hit += Math.min(n, B.get(g) || 0);
  return (2 * hit) / (a.length - 1 + b.length - 1);
}

const hours = (sec) => (sec > 0 ? Math.round(sec / 360) / 10 : null);

export async function hltbLookup(name, appid) {
  const clean = name.replace(/[™®©]/g, "").trim();
  const results = await search(clean);
  if (!results.length) return { found: false };
  let best = results.find((g) => String(g.profile_steam) === String(appid));
  let match = "steam_id";
  if (!best) {
    best = results
      .map((g) => ({ g, s: Math.max(similarity(clean, g.game_name), similarity(clean, g.game_alias)) }))
      .sort((x, y) => y.s - x.s)[0];
    if (best.s < 0.75) return { found: false };
    match = Math.round(best.s * 100) / 100;
    best = best.g;
  }
  return {
    found: true, id: best.game_id, name: best.game_name, match,
    main: hours(best.comp_main), extra: hours(best.comp_plus), completionist: hours(best.comp_100),
  };
}

export const _test = { similarity, reset: () => { session = null; } };
