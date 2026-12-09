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

// Steam names often carry edition suffixes HLTB doesn't use ("GOTY Edition", "(Classic, 2005)").
const EDITION = /\s*[-:–(]?\s*\b(game of the year|goty|definitive|complete|enhanced|ultimate|gold|deluxe|anniversary|collector'?s|premium|digital|standard|special|legendary|royal|director'?s cut)\b( edition| pack| version| box)?\)?\s*$/i;
export function cleanName(name) {
  // Drop every bracketed part: "(Legacy)", "(DLC)", "(Classic, 2005)", "[Beta]".
  let n = name.replace(/[™®©]/g, "").replace(/\s*[([][^)\]]*[)\]]\s*/g, " ").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 3; i++) { const m = n.replace(EDITION, "").replace(/\s+edition$/i, "").trim(); if (m === n || !m) break; n = m; }
  return n.replace(/\s*[-:–]\s*$/, "").replace(/[:\s-]+the$/i, "").trim();
}

function pick(results, names, appid) {
  const bySteam = results.find((g) => String(g.profile_steam) === String(appid));
  if (bySteam) return { g: bySteam, match: "steam_id" };
  let best = null;
  for (const g of results) {
    for (const n of names) {
      let s = Math.max(similarity(n, g.game_name), similarity(n, g.game_alias));
      const a = norm(n), b = norm(g.game_name);
      // "Batman Arkham Asylum" vs "Batman Arkham Asylum GOTY Edition": a prefix match counts.
      if (b.length > 3 && (a.startsWith(b) || b.startsWith(a)) && Math.min(a.length, b.length) / Math.max(a.length, b.length) > 0.6) s = Math.max(s, 0.8);
      if (!best || s > best.s) best = { g, s };
    }
  }
  return best && best.s >= 0.75 ? { g: best.g, match: Math.round(best.s * 100) / 100 } : null;
}

// Names to try, best first: cleaned, the part before " + " (bundles like "Game + DLC"), then raw.
export function candidates(name) {
  const raw = name.replace(/[™®©]/g, "").trim();
  const clean = cleanName(raw);
  const plus = clean.split(/\s+[+&]\s+/)[0];
  const list = [clean, plus.length >= 4 ? plus : null, raw];
  return [...new Set(list.filter(Boolean))];
}

export async function hltbLookup(name, appid) {
  const names = candidates(name);
  let hit = null;
  for (const n of names.slice(0, 3)) { // at most 3 searches per game
    hit = pick(await search(n), names, appid);
    if (hit) break;
  }
  if (!hit) return { found: false, searched: names[0] };
  const best = hit.g;
  return {
    found: true, id: best.game_id, name: best.game_name, match: hit.match,
    main: hours(best.comp_main), extra: hours(best.comp_plus), completionist: hours(best.comp_100),
  };
}

export const _test = { similarity, reset: () => { session = null; } };
