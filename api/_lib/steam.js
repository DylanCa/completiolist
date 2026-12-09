// Shared helpers for the Vercel functions. Files under api/_lib are not exposed as routes.
const API = "https://api.steampowered.com";

export function key() {
  const k = process.env.STEAM_API_KEY;
  if (!k) throw new HttpError(500, "STEAM_API_KEY is not set on the server.");
  return k;
}

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// JSON response. maxAge = browser cache, sMaxAge = Vercel CDN cache (shared by all visitors).
export function json(data, { status = 200, maxAge = 0, sMaxAge = 0 } = {}) {
  const cache = sMaxAge
    ? `public, max-age=${maxAge}, s-maxage=${sMaxAge}, stale-while-revalidate=${sMaxAge}`
    : maxAge ? `private, max-age=${maxAge}` : "no-store";
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": cache },
  });
}

// Wrap a handler so thrown HttpErrors become JSON errors.
export function handler(fn) {
  return async (request) => {
    try {
      return await fn(new URL(request.url).searchParams, request);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 502;
      if (!(e instanceof HttpError)) console.error(e);
      return json({ error: e.message || "Upstream error" }, { status });
    }
  };
}

export async function getJson(url, { allowErrors = false, init } = {}) {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) });
  if (r.status === 429) throw new HttpError(429, "Steam is rate limiting us. Try again in a minute.");
  if (!r.ok && !allowErrors) throw new HttpError(502, `Upstream ${r.status} for ${new URL(url).pathname}`);
  try { return await r.json(); } catch { return null; }
}

export function steam(path, params = {}, opts) {
  const u = new URL(API + path);
  for (const [k, v] of Object.entries({ key: key(), ...params })) u.searchParams.set(k, v);
  return getJson(u, opts);
}

export function steamId(params) {
  const id = params.get("steamid") || "";
  if (!/^\d{17}$/.test(id)) throw new HttpError(400, "steamid must be a 17-digit SteamID64.");
  return id;
}

export function appIds(params, max) {
  const ids = (params.get("appids") || params.get("appid") || "").split(",").filter((x) => /^\d{1,10}$/.test(x));
  if (!ids.length) throw new HttpError(400, "appid(s) missing.");
  if (ids.length > max) throw new HttpError(400, `At most ${max} appids per request.`);
  return ids;
}
