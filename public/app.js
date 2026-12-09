// What should I 100% next? Front end. Talks to the functions in /api.
const $ = (id) => document.getElementById(id);
const WEEK = 7 * 86400e3;
const V = 4; // bump when the shape of /api/game changes, so old caches are ignored
let games = [];
let userTags = {}; // tag -> weight 0..1, from where your playtime went
let shown = 24;

// ---------- small helpers ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtH = (h) => (h < 10 ? h.toFixed(1).replace(/\.0$/, "") : Math.round(h)) + " h";
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const DIFF_WORDS = [[15, "chill"], [35, "easy"], [55, "moderate"], [75, "hard"], [101, "brutal"]];
const diffWord = (d) => DIFF_WORDS.find(([max]) => d < max)[1];

const cacheGet = (k) => {
  try { const v = JSON.parse(localStorage.getItem(k)); return v && Date.now() - v.at < WEEK ? v.data : null; } catch { return null; }
};
const cacheSet = (k, data) => {
  try { localStorage.setItem(k, JSON.stringify({ at: Date.now(), data })); }
  catch { Object.keys(localStorage).filter((x) => /^g\d*:/.test(x)).forEach((x) => localStorage.removeItem(x)); }
};

async function api(path) {
  const r = await fetch(path);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `Request failed (${r.status})`);
  return body;
}

async function pool(items, size, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) { const it = items[i++]; await fn(it); }
  }));
}

// ---------- per-game numbers ----------
// 0 (trivial) .. 100 (brutal), log scale on the rarest achievement: 100% of players -> 0, 10% -> 50, 1% -> 100.
// GUESS: rarity is a proxy; rare can mean grindy or missable rather than hard.
function difficulty(ps) {
  if (!ps.length) return null;
  const rarest = Math.max(Math.min(...ps), 0.05);
  return Math.round(clamp01((2 - Math.log10(rarest)) / 2) * 100);
}

// Hints from achievement descriptions, counted on what is still locked.
function hintSummary(flags, locked) {
  const count = (k) => locked.filter((n) => flags[n]?.includes(k)).length;
  const s = { online: count("online"), difficulty: count("difficulty"), ngplus: count("ngplus"), endings: count("ending"), grind: count("grind") };
  s.playthroughs = 1 + (s.ngplus ? 1 : 0) + Math.min(2, Math.max(0, s.endings - 1)) + (s.difficulty ? 1 : 0);
  return s;
}

// Hours left. HLTB completionist time blended 60/40 between "achievements left" and "hours not played yet".
// Without HLTB: a guess from your own pace (playtime / progress), marked "~". GUESS.
function remainingHours(g) {
  const progress = g.ach_done / g.ach_total;
  // No completionist time on HLTB but a "main + extra" one: 100% usually takes ~1.4x that. GUESS.
  const total = g.hltb?.completionist || (g.hltb?.extra ? g.hltb.extra * 1.4 : null);
  if (total) return { h: Math.max(0.5, 0.6 * total * (1 - progress) + 0.4 * Math.max(0, total - g.playtime_h)), est: !g.hltb.completionist };
  if (progress >= 0.2 && g.playtime_h > 0) return { h: Math.max(0.5, g.playtime_h / progress - g.playtime_h), est: true };
  return { h: null, est: true };
}

function applyGameData(g, unlocked, d) {
  const locked = Object.keys(d.global || {}).filter((n) => !unlocked.has(n));
  const left = locked.map((n) => d.global[n]);
  Object.assign(g, {
    tags: d.tags || [],
    hltb: d.hltb && d.hltb.found ? d.hltb : null,
    rating: d.rating, metacritic: d.metacritic, dlc: d.dlc || 0,
    diff: left.length ? difficulty(left) : 0,
    diff_all: difficulty(Object.values(d.global || {})),
    rarest_left: left.length ? Math.min(...left) : null,
    hints: hintSummary(d.hints?.flags || {}, locked),
    loaded: true,
  });
}

// ---------- your taste ----------
// Top tags weighted by hours played (square root so one 1,500 h game doesn't drown the rest),
// plus a bonus for games you already 100%'d.
function computeUserTags() {
  const w = {};
  for (const g of games) {
    if (!g.tags?.length) continue;
    const weight = Math.sqrt(g.playtime_h) + (g.ach_total && g.ach_done === g.ach_total ? 3 : 0);
    g.tags.slice(0, 6).forEach((t, i) => (w[t] = (w[t] || 0) + weight / (1 + i * 0.3)));
  }
  const top = Object.entries(w).sort((a, b) => b[1] - a[1]).slice(0, 12);
  const max = top[0]?.[1] || 1;
  userTags = Object.fromEntries(top.map(([t, v]) => [t, v / max]));
}

// ---------- ranking ----------
// Each criterion can be switched on or off by the user. Weights are GUESSES.
const CRITERIA = [
  { id: "tags", label: "Matches my favourite tags", w: 30 },
  { id: "time", label: "Shorter to finish", w: 25 },
  { id: "quality", label: "Well rated", w: 20 },
  { id: "ease", label: "Easier achievements", w: 15 },
  { id: "progress", label: "Already started", w: 10 },
  { id: "online", label: "Avoid online achievements", w: 12, penalty: true },
  { id: "runs", label: "Avoid multiple playthroughs", w: 4, penalty: true },
  { id: "dlc", label: "Avoid games with DLC", w: 3, penalty: true },
];
const prefs = Object.assign(
  { criteria: Object.fromEntries(CRITERIA.map((c) => [c.id, true])), tags: [], filter: "all" },
  JSON.parse(localStorage.getItem("completionist-prefs-v2") || "{}"),
);
const savePrefs = () => localStorage.setItem("completionist-prefs-v2", JSON.stringify(prefs));

function score(g) {
  const rem = remainingHours(g);
  let tagSum = 0, best = 0;
  const matched = [];
  (g.tags || []).slice(0, 8).forEach((t, i) => { if (userTags[t]) { tagSum += userTags[t] / (1 + i * 0.2); matched.push(t); } });
  Object.values(userTags).slice(0, 4).forEach((v, i) => (best += v / (1 + i * 0.2)));
  const value = {
    tags: clamp01(tagSum / (best || 1)),
    time: rem.h == null ? 0.35 : 1 / (1 + Math.pow(rem.h / 20, 1.2)),
    quality: quality(g),
    ease: 1 - g.diff / 100,
    progress: g.ach_done / g.ach_total,
    online: g.hints.online ? 1 : 0,
    runs: g.hints.playthroughs - 1,
    dlc: g.dlc ? 1 : 0,
  };
  let s = 0;
  for (const c of CRITERIA) if (prefs.criteria[c.id]) s += (c.penalty ? -1 : 1) * c.w * value[c.id];
  return { total: s, rem, matched };
}

function quality(g) {
  const xs = [];
  if (g.rating?.count >= 20) xs.push(g.rating.pct / 100);
  if (g.metacritic) xs.push(g.metacritic / 100);
  return xs.length ? xs.reduce((a, b) => a + b) / xs.length : 0.6;
}

// ---------- loading ----------
let loadToken = 0;
async function loadProfile(q, refresh = false) {
  const token = ++loadToken;
  const btn = document.querySelector("#profileForm button");
  btn.disabled = true;
  $("error").hidden = true;
  $("loading").hidden = false;
  step("profile", "Looking up your profile…", 0.03);
  try {
    const p = await api(`api/profile?q=${encodeURIComponent(q)}`);
    if (token !== loadToken) return;
    localStorage.setItem("completionist-last-profile", q);
    history.replaceState(null, "", `?u=${encodeURIComponent(q)}`);
    games = p.games;

    // 1. Your achievement progress (cached a week; "Reload everything now" forces it).
    const pk = `p${V}:${p.steamid}`;
    let progress = refresh ? null : cacheGet(pk);
    if (!progress) {
      progress = {};
      const ids = games.map((g) => g.appid);
      const batches = [];
      for (let i = 0; i < ids.length; i += 40) batches.push(ids.slice(i, i + 40));
      let n = 0;
      step("ach", `Reading achievements for ${ids.length} games…`, 0.05);
      await pool(batches, 3, async (b) => {
        Object.assign(progress, await api(`api/progress?steamid=${p.steamid}&appids=${b.join(",")}`));
        n += b.length; step("ach", `Reading achievements ${n} / ${ids.length}`, 0.05 + (n / ids.length) * 0.25);
      });
      cacheSet(pk, progress);
    }
    if (token !== loadToken) return;
    const unlocked = {};
    for (const g of games) {
      const pr = progress[g.appid];
      g.ach_total = pr ? pr.total : 0;
      g.ach_done = pr ? pr.unlocked.length : 0;
      unlocked[g.appid] = new Set(pr ? pr.unlocked : []);
    }

    // 2. Game details: rarity, hints, tags, ratings, HLTB (cached a week here and on the server).
    const todo = games.filter((g) => g.ach_total > 0)
      .sort((a, b) => (a.ach_done === a.ach_total) - (b.ach_done === b.ach_total) || b.playtime_h - a.playtime_h);
    let n = 0;
    await pool(todo, 6, async (g) => {
      if (token !== loadToken) return;
      const ck = `g${V}:${g.appid}`;
      let d = refresh ? null : cacheGet(ck);
      if (!d) {
        d = await api(`api/game?v=${V}&appid=${g.appid}&name=${encodeURIComponent(g.name)}`).catch(() => null);
        if (d && !d.hltb?.error) cacheSet(ck, d);
      }
      if (d) applyGameData(g, unlocked[g.appid], d);
      n++; step("games", `Looking up ${n} / ${todo.length} games`, 0.3 + (n / todo.length) * 0.7);
    });
    if (token !== loadToken) return;
    computeUserTags();
    shown = 24;
    document.body.classList.remove("is-landing");
    $("loading").hidden = true;
    render(p);
  } catch (e) {
    if (token !== loadToken) return;
    $("loading").hidden = true;
    $("error").textContent = e.message;
    $("error").hidden = false;
  } finally {
    if (token === loadToken) btn.disabled = false;
  }
}

function step(name, text, f) {
  const order = ["profile", "ach", "games"];
  document.querySelectorAll(".step").forEach((el) => {
    const i = order.indexOf(el.dataset.step), cur = order.indexOf(name);
    el.classList.toggle("done", i < cur);
    el.classList.toggle("active", i === cur);
  });
  $("loadText").textContent = text;
  document.querySelector(".progress span").style.width = `${Math.round(f * 100)}%`;
}

// ---------- rendering ----------
let lastProfile = null;
let rankedAll = [];

const FILTERS = {
  all: () => true,
  started: ({ g }) => g.ach_done > 0,
  short: ({ s }) => s.rem.h != null && s.rem.h < 10,
  solo: ({ g }) => !g.hints.online,
};
const median = (xs) => { if (!xs.length) return null; const a = [...xs].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

function render(p = lastProfile) {
  lastProfile = p;
  $("results").hidden = false;
  $("refresh").hidden = false;
  const withAch = games.filter((g) => g.ach_total > 0);
  const done = withAch.filter((g) => g.ach_done === g.ach_total);
  const totalAch = withAch.reduce((a, g) => a + g.ach_done, 0);
  const avgPct = withAch.length ? Math.round(avg(withAch.map((g) => g.ach_done / g.ach_total)) * 100) : 0;
  const totalH = games.reduce((a, g) => a + g.playtime_h, 0);
  const profileUrl = `https://steamcommunity.com/profiles/${p.steamid}`;

  // Typical profile, from the games you already 100%'d.
  const doneLoaded = done.filter((g) => g.loaded);
  const doneH = avg(done.map((g) => g.playtime_h));
  const doneLen = median(doneLoaded.map((g) => g.hltb?.completionist).filter(Boolean));
  const doneDiff = avg(doneLoaded.map((g) => g.diff_all).filter((x) => x != null));
  const doneTags = {};
  doneLoaded.forEach((g) => (g.tags || []).slice(0, 5).forEach((t) => (doneTags[t] = (doneTags[t] || 0) + 1)));
  const topDoneTags = Object.entries(doneTags).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const hardest = doneLoaded.filter((g) => g.diff_all != null).sort((a, b) => b.diff_all - a.diff_all)[0];
  const playedTags = Object.keys(userTags).slice(0, 8);

  $("profileCard").innerHTML = `
    <div class="me">
      ${p.avatar ? `<img src="${esc(p.avatar)}" alt="">` : ""}
      <div><h2>${esc(p.name)}</h2><a href="${profileUrl}" target="_blank" rel="noopener">Steam profile ↗</a></div>
    </div>
    <div class="kpis">
      ${kpi(games.length, "games owned")}
      ${kpi(Math.round(totalH).toLocaleString() + " h", "played in total")}
      ${kpi(avgPct + "%", "avg. completion")}
      ${kpi(totalAch.toLocaleString(), "achievements")}
    </div>
    <div class="typical">
      <h3>Your completionist profile</h3>
      ${done.length ? `<div class="facts-grid">
        ${fact(done.length, "games at 100%")}
        ${fact(doneH != null ? fmtH(doneH) : "–", "avg. played per 100% game")}
        ${fact(doneLen != null ? fmtH(doneLen) : "–", "typical length to 100% (HLTB)")}
        ${fact(doneDiff != null ? Math.max(1, Math.round(doneDiff / 10)) + "/10" : "–", "typical difficulty you finish")}
        ${hardest ? fact(esc(hardest.name), "hardest 100% (by rarity)") : ""}
      </div>` : `<p class="muted">No 100% games yet. Your first one is below.</p>`}
      <div class="taste"><span>Most played tags</span>${playedTags.map((t) => `<span class="chip on">${esc(t)}</span>`).join("")}</div>
      ${topDoneTags.length ? `<div class="taste"><span>Tags you finish most</span>${topDoneTags.map(([t, n]) => `<span class="chip">${esc(t)} <i>${n}</i></span>`).join("")}</div>` : ""}
    </div>`;

  // Criteria checkboxes and tag filter
  $("criteria").innerHTML = CRITERIA.map((c) =>
    `<label class="check"><input type="checkbox" data-crit="${c.id}" ${prefs.criteria[c.id] ? "checked" : ""}><span>${c.label}</span></label>`).join("");
  const tagCount = {};
  withAch.filter((g) => g.ach_done < g.ach_total).forEach((g) => (g.tags || []).slice(0, 6).forEach((t) => (tagCount[t] = (tagCount[t] || 0) + 1)));
  const tagList = Object.keys(tagCount).sort((a, b) => tagCount[b] - tagCount[a]).slice(0, 30);
  prefs.tags = prefs.tags.filter((t) => tagCount[t]);
  $("tagFilter").innerHTML = tagList.map((t) =>
    `<button class="chip pick ${prefs.tags.includes(t) ? "on" : ""}" data-tag="${esc(t)}">${esc(t)} <i>${tagCount[t]}</i></button>`).join("");
  document.querySelectorAll(".seg button").forEach((b) => b.classList.toggle("on", b.dataset.filter === prefs.filter));

  rank();

  $("doneTitle").textContent = `Completed · ${done.length}`;
  $("done").innerHTML = done.sort((a, b) => a.name.localeCompare(b.name)).map((g) =>
    `<li title="${esc(g.name)}"><img src="${capsule(g.appid)}" alt="" loading="lazy" data-fallback="https://cdn.cloudflare.steamstatic.com/steam/apps/${g.appid}/capsule_231x87.jpg" onerror="imgFallback(this)"><span>${esc(g.name)}</span></li>`).join("") ||
    `<li class="muted">None yet. Time to start!</li>`;
}

function rank() {
  rankedAll = games.filter((g) => g.ach_total > 0 && g.ach_done < g.ach_total && g.loaded)
    .map((g) => ({ g, s: score(g) }))
    .sort((a, b) => b.s.total - a.s.total)
    .map((x, i) => ({ ...x, rank: i + 1 }));
  renderList();
}

function renderList() {
  const byTag = ({ g }) => !prefs.tags.length || prefs.tags.some((t) => (g.tags || []).includes(t));
  const list = rankedAll.filter(FILTERS[prefs.filter]).filter(byTag);
  $("count").textContent = `${list.length} game${list.length === 1 ? "" : "s"}`;
  $("list").innerHTML = list.slice(0, shown).map(card).join("") ||
    `<li class="muted">Nothing matches these filters.</li>`;
  $("more").hidden = list.length <= shown;
}

const kpi = (v, label) => `<div class="kpi"><b>${v}</b><span>${label}</span></div>`;
const fact = (v, label) => `<div class="fact"><b>${v}</b><span>${label}</span></div>`;
const capsule = (id) => `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${id}/capsule_231x87.jpg`;
const header = (id) => `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${id}/header.jpg`;

// A coloured stat tile. level: good | ok | warn | bad | none
const tile = (value, label, level, title = "") =>
  `<div class="tile t-${level}"${title ? ` title="${esc(title)}"` : ""}><b>${value}</b><span>${label}</span></div>`;
const scale = (v, [a, b, c]) => (v <= a ? "good" : v <= b ? "ok" : v <= c ? "warn" : "bad");
const scaleUp = (v, [a, b, c]) => (v >= a ? "good" : v >= b ? "ok" : v >= c ? "warn" : "bad");

function card({ g, s, rank }) {
  const pct = Math.round((g.ach_done / g.ach_total) * 100);
  const d10 = Math.max(1, Math.round(g.diff / 10));
  const h = s.rem.h;
  const full = g.hltb?.completionist;
  const hltbUrl = g.hltb?.id ? `https://howlongtobeat.com/game/${g.hltb.id}` : `https://howlongtobeat.com/?q=${encodeURIComponent(g.name)}`;
  const timeTitle = full ? `HowLongToBeat says ${fmtH(full)} to 100%. This is what's left for you.`
    : g.hltb?.extra ? `No 100% time on HowLongToBeat; estimated from "main + extras" (${fmtH(g.hltb.extra)}) × 1.4`
    : h != null ? "Not on HowLongToBeat; estimated from your own pace" : "Not found on HowLongToBeat";
  const tiles = [
    tile(full ? Math.round(full) : g.hltb?.extra ? "~" + Math.round(g.hltb.extra * 1.4) : "?", "H to 100%", full || g.hltb?.extra ? scale(full || g.hltb.extra * 1.4, [15, 40, 90]) : "none", timeTitle),
    tile(h == null ? "?" : (s.rem.est ? "~" : "") + Math.round(h), "Hours left", h == null ? "none" : scale(h, [10, 30, 80]), timeTitle),
    tile(d10, "Difficulty", scale(d10, [3, 5, 7]), g.rarest_left != null ? `Rarest achievement left: ${g.rarest_left}% of players` : ""),
    tile(g.hints.playthroughs, "Runs", scale(g.hints.playthroughs, [1, 2, 3]), "Estimated playthroughs, guessed from achievements about difficulty modes, endings and New Game+"),
    tile(g.hints.online ? g.hints.online : "No", "Online", g.hints.online ? "bad" : "good", "Online or multiplayer achievements still locked (guessed from descriptions)"),
    tile(g.dlc ? g.dlc : "No", "DLC", g.dlc ? "ok" : "good", "DLC released for this game. Steam doesn't say which achievements need it."),
    tile(g.rating ? g.rating.pct + "%" : "–", "Steam", g.rating ? scaleUp(g.rating.pct, [85, 70, 50]) : "none", g.rating ? `${g.rating.label} · ${g.rating.count.toLocaleString()} reviews` : "No reviews"),
    tile(g.metacritic || "–", "Metacritic", g.metacritic ? scaleUp(g.metacritic, [80, 70, 50]) : "none"),
  ].join("");
  const steamAch = `https://steamcommunity.com/profiles/${lastProfile.steamid}/stats/${g.appid}/achievements`;
  return `<li class="game">
    <div class="cover">
      <img src="${header(g.appid)}" alt="" loading="lazy" data-fallback="https://cdn.cloudflare.steamstatic.com/steam/apps/${g.appid}/header.jpg" onerror="imgFallback(this)">
      <span class="rank">#${rank}</span>
    </div>
    <div class="game-body">
      <div class="game-title"><h3><a href="https://store.steampowered.com/app/${g.appid}" target="_blank" rel="noopener">${esc(g.name)}</a></h3>
        <span class="pct">${g.ach_done}/${g.ach_total} · ${pct}%</span></div>
      <div class="bar"><span style="width:${pct}%"></span></div>
      <div class="tiles">${tiles}</div>
      <div class="meta"><span><b>${fmtH(g.playtime_h)}</b> played</span>${g.hints.grind ? `<span>${g.hints.grind} grindy achievement${g.hints.grind > 1 ? "s" : ""} left</span>` : ""}</div>
      <div class="tags">${(g.tags || []).slice(0, 5).map((t) => `<span class="chip ${s.matched.includes(t) ? "on" : ""}">${esc(t)}</span>`).join("")}</div>
      <div class="links">
        <a href="${steamAch}" target="_blank" rel="noopener">Achievements ↗</a>
        <a href="${hltbUrl}" target="_blank" rel="noopener">${g.hltb?.id ? "HowLongToBeat ↗" : "Search HLTB ↗"}</a>
        <a href="https://steamhunters.com/apps/${g.appid}/achievements" target="_blank" rel="noopener">Guide ↗</a>
      </div>
    </div>
  </li>`;
}

// Try the old image CDN once, then hide the image.
function imgFallback(img) {
  if (img.dataset.fallback) { img.src = img.dataset.fallback; delete img.dataset.fallback; }
  else img.style.visibility = "hidden";
}

// ---------- start ----------
$("profileForm").addEventListener("submit", (e) => { e.preventDefault(); loadProfile($("profile").value); });
$("refresh").addEventListener("click", () => loadProfile($("profile").value, true));
$("more").addEventListener("click", () => { shown += 24; renderList(); });
document.querySelector(".seg").addEventListener("click", (e) => {
  const f = e.target.dataset?.filter;
  if (!f) return;
  prefs.filter = f; shown = 24; savePrefs();
  document.querySelectorAll(".seg button").forEach((b) => b.classList.toggle("on", b === e.target));
  renderList();
});
$("criteria").addEventListener("change", (e) => {
  const id = e.target.dataset?.crit;
  if (!id) return;
  prefs.criteria[id] = e.target.checked; savePrefs(); shown = 24; rank();
});
$("tagFilter").addEventListener("click", (e) => {
  const t = e.target.closest("[data-tag]")?.dataset.tag;
  if (!t) return;
  prefs.tags = prefs.tags.includes(t) ? prefs.tags.filter((x) => x !== t) : [...prefs.tags, t];
  e.target.closest("[data-tag]").classList.toggle("on");
  savePrefs(); shown = 24; renderList();
});
$("clearTags").addEventListener("click", () => {
  prefs.tags = []; savePrefs();
  document.querySelectorAll("#tagFilter .chip").forEach((c) => c.classList.remove("on"));
  renderList();
});
{
  const start = new URLSearchParams(location.search).get("u") || localStorage.getItem("completionist-last-profile");
  if (start) { $("profile").value = start; loadProfile(start); }
}
