// What should I 100% next? Front end. Talks to the functions in /api.
const $ = (id) => document.getElementById(id);
const WEEK = 7 * 86400e3;
const V = 3; // bump when the shape of /api/game changes, so old caches are ignored
let games = [];
let userTags = {}; // tag -> weight 0..1, from where your playtime went
let shown = 30;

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
  const total = g.hltb?.completionist;
  if (total) return { h: Math.max(0.5, 0.6 * total * (1 - progress) + 0.4 * Math.max(0, total - g.playtime_h)), est: false };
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

// ---------- the score ----------
// GUESS weights, all in one place: tags 30, time 25, quality 20, ease 15, progress 10, minus penalties.
function score(g) {
  const rem = remainingHours(g);
  let tagSum = 0, best = 0;
  const matched = [];
  (g.tags || []).slice(0, 8).forEach((t, i) => { if (userTags[t]) { tagSum += userTags[t] / (1 + i * 0.2); matched.push(t); } });
  Object.values(userTags).slice(0, 4).forEach((v, i) => (best += v / (1 + i * 0.2)));
  const parts = {
    tags: clamp01(tagSum / (best || 1)),
    time: rem.h == null ? 0.35 : 1 / (1 + Math.pow(rem.h / 20, 1.2)),
    quality: quality(g),
    ease: 1 - g.diff / 100,
    progress: g.ach_done / g.ach_total,
  };
  let s = 30 * parts.tags + 25 * parts.time + 20 * parts.quality + 15 * parts.ease + 10 * parts.progress;
  const warnings = [];
  if (g.hints.online) { s -= 12; warnings.push(`${g.hints.online} online achievement${g.hints.online > 1 ? "s" : ""} left`); }
  if (g.hints.playthroughs > 1) { s -= 4 * (g.hints.playthroughs - 1); }
  if (g.dlc) { s -= 3; }
  return { total: Math.max(0, Math.round(s)), rem, matched, warnings };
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
  $("meta").className = "muted";
  $("meta").textContent = "Looking up profile…";
  setLoad(0.02);
  try {
    const p = await api(`api/profile?q=${encodeURIComponent(q)}`);
    if (token !== loadToken) return;
    localStorage.setItem("completionist-last-profile", q);
    history.replaceState(null, "", `?u=${encodeURIComponent(q)}`);
    games = p.games;
    const status = (t) => { $("meta").textContent = `${p.name}: ${t}`; };

    // 1. Your achievement progress (cached a week; "Reload everything now" forces it).
    const pk = `p${V}:${p.steamid}`;
    let progress = refresh ? null : cacheGet(pk);
    if (!progress) {
      progress = {};
      const ids = games.map((g) => g.appid);
      const batches = [];
      for (let i = 0; i < ids.length; i += 40) batches.push(ids.slice(i, i + 40));
      let n = 0;
      await pool(batches, 3, async (b) => {
        Object.assign(progress, await api(`api/progress?steamid=${p.steamid}&appids=${b.join(",")}`));
        n += b.length; setLoad(0.05 + (n / ids.length) * 0.25); status(`reading your achievements ${n}/${ids.length}`);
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
      n++; setLoad(0.3 + (n / todo.length) * 0.7); status(`looking up game details ${n}/${todo.length}`);
    });
    if (token !== loadToken) return;
    $("meta").textContent = "";
    setLoad(null);
    computeUserTags();
    shown = 30;
    render(p);
  } catch (e) {
    if (token !== loadToken) return;
    $("meta").className = "error";
    $("meta").textContent = e.message;
    setLoad(null);
  } finally {
    if (token === loadToken) btn.disabled = false;
  }
}

function setLoad(f) {
  $("loadbar").hidden = f == null;
  if (f != null) $("loadbar").firstElementChild.style.width = `${Math.round(f * 100)}%`;
}

// ---------- rendering ----------
let lastProfile = null;
function render(p = lastProfile) {
  lastProfile = p;
  $("results").hidden = false;
  $("refresh").hidden = false;
  const withAch = games.filter((g) => g.ach_total > 0);
  const done = withAch.filter((g) => g.ach_done === g.ach_total);
  const ranked = withAch.filter((g) => g.ach_done < g.ach_total && g.loaded)
    .map((g) => ({ g, s: score(g) }))
    .sort((a, b) => b.s.total - a.s.total);
  const noHltb = ranked.filter(({ g }) => !g.hltb).length;
  const avgPct = withAch.length ? Math.round(withAch.reduce((a, g) => a + g.ach_done / g.ach_total, 0) / withAch.length * 100) : 0;

  $("summary").innerHTML = `
    <div class="who">${p.avatar ? `<img src="${esc(p.avatar)}" alt="">` : ""}<strong>${esc(p.name)}</strong></div>
    <div class="stats">
      <div><b>${games.length}</b><span>games</span></div>
      <div><b>${withAch.length}</b><span>with achievements</span></div>
      <div><b>${done.length}</b><span>at 100%</span></div>
      <div><b>${avgPct}%</b><span>average completion</span></div>
    </div>
    <div><span class="muted">Your favourite tags (from playtime):</span>
      <div class="chips">${Object.keys(userTags).map((t) => `<span class="chip on">${esc(t)}</span>`).join("")}</div></div>
    ${noHltb ? `<div class="muted small">${noHltb} game${noHltb > 1 ? "s have" : " has"} no HowLongToBeat time, so their time left is estimated from your pace (marked ~) or unknown.</div>` : ""}`;

  $("list").innerHTML = ranked.slice(0, shown).map(({ g, s }, i) => card(g, s, i + 1)).join("") ||
    `<li class="muted">No unfinished games with achievements found.</li>`;
  $("more").hidden = ranked.length <= shown;

  $("doneSummary").textContent = `Completed games (${done.length})`;
  $("done").innerHTML = done.sort((a, b) => a.name.localeCompare(b.name))
    .map((g) => `<li>${esc(g.name)} <span class="muted">${g.ach_total} achievements</span></li>`).join("");
}

function card(g, s, rank) {
  const pct = Math.round((g.ach_done / g.ach_total) * 100);
  const time = s.rem.h == null ? "time unknown" : `${s.rem.est ? "~" : ""}${fmtH(s.rem.h)} left`;
  const facts = [
    `<span>${g.ach_done}/${g.ach_total} achievements</span>`,
    `<span>${time}${g.hltb?.completionist ? ` <span class="muted">(100% in ${fmtH(g.hltb.completionist)})</span>` : ""}</span>`,
    `<span class="diff d-${diffWord(g.diff)}" title="${g.rarest_left != null ? `Rarest achievement left: ${g.rarest_left}% of players` : ""}">${diffWord(g.diff)}</span>`,
    g.hints.playthroughs > 1 ? `<span title="Guessed from achievements about difficulty modes, endings or New Game+">~${g.hints.playthroughs} playthroughs</span>` : "",
    g.dlc ? `<span title="The game has DLC. Some achievements may need it.">${g.dlc} DLC</span>` : "",
    g.rating ? `<span title="${esc(g.rating.label || "")} (${g.rating.count.toLocaleString()} reviews)">👍 ${g.rating.pct}%</span>` : "",
    g.metacritic ? `<span>Metacritic ${g.metacritic}</span>` : "",
    ...s.warnings.map((w) => `<span class="warn">⚠ ${esc(w)}</span>`),
  ].filter(Boolean).join("");
  const img = `https://cdn.cloudflare.steamstatic.com/steam/apps/${g.appid}/capsule_184x69.jpg`;
  return `<li class="card">
    <div class="rank">${rank}</div>
    <img src="${img}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">
    <div class="body">
      <div class="title"><a href="https://store.steampowered.com/app/${g.appid}" target="_blank" rel="noopener">${esc(g.name)}</a>
        <span class="score" title="Match score out of 100">${s.total}</span></div>
      <div class="bar"><span style="width:${pct}%"></span></div>
      <div class="facts">${facts}</div>
      <div class="chips small">${(g.tags || []).slice(0, 6).map((t) =>
        `<span class="chip ${s.matched.includes(t) ? "on" : ""}">${esc(t)}</span>`).join("")}</div>
    </div>
  </li>`;
}

// ---------- start ----------
$("profileForm").addEventListener("submit", (e) => { e.preventDefault(); loadProfile($("profile").value); });
$("refresh").addEventListener("click", () => loadProfile($("profile").value, true));
$("more").addEventListener("click", () => { shown += 30; render(); });
{
  const start = new URLSearchParams(location.search).get("u") || localStorage.getItem("completionist-last-profile");
  if (start) { $("profile").value = start; loadProfile(start); }
}
