// What should I 100% next? Static front end. Reads data/library.json built by the GitHub Action.
const $ = (id) => document.getElementById(id);
const STORE = "completionist-prefs-v1";
const DEFAULTS = { hours: 30, diff: 40, wTime: 6, wDiff: 5, wTags: 6, wProg: 3, onlyKnown: false, hideUnplayed: false, tags: [] };
let prefs = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORE) || "{}") };
let games = [];
let shown = 25;

const DIFF_WORDS = [[15, "chill"], [35, "easy"], [55, "moderate"], [75, "hard"], [101, "brutal"]];
const diffWord = (d) => DIFF_WORDS.find(([max]) => d < max)[1];

async function load() {
  for (const url of ["data/library.json", "data/sample.json"]) {
    try {
      const r = await fetch(url, { cache: "no-cache" });
      if (!r.ok) continue;
      const data = await r.json();
      const sample = url.includes("sample");
      $("meta").textContent = sample
        ? "Showing SAMPLE data. Run the GitHub Action to load your own library."
        : `Library updated ${new Date(data.generated_at).toLocaleString()}`;
      return data.games;
    } catch (_) { /* try next */ }
  }
  $("meta").textContent = "No data found. Run the GitHub Action first (see README).";
  return [];
}

// Hours still needed to 100%. Uses HowLongToBeat completionist time when we have it,
// otherwise a rough guess from your own pace (playtime / progress). GUESS, marked "~".
function remainingHours(g) {
  const progress = g.ach_total ? g.ach_done / g.ach_total : 0;
  const total = g.hltb && g.hltb.completionist;
  if (total) {
    // GUESS: blend "what's left by achievements" and "what's left by hours played".
    const byProgress = total * (1 - progress);
    const byTime = Math.max(0, total - g.playtime_h);
    return { h: Math.max(0.5, 0.6 * byProgress + 0.4 * byTime), est: false, total };
  }
  if (progress >= 0.2 && g.playtime_h > 0) {
    const t = g.playtime_h / progress;
    return { h: Math.max(0.5, t - g.playtime_h), est: true, total: t };
  }
  return { h: null, est: true, total: null };
}

function score(g) {
  const rem = remainingHours(g);
  const progress = g.ach_total ? g.ach_done / g.ach_total : 0;
  const diff = g.difficulty_left ?? g.difficulty ?? 50;

  // Time: 1 when it fits your budget, then falls off as it gets longer.
  const time = rem.h == null ? 0.3 : 1 / (1 + Math.pow(Math.max(0, rem.h - prefs.hours * 0.3) / prefs.hours, 2));
  // Challenge: closeness to the level you asked for.
  const chal = 1 - Math.abs(diff - prefs.diff) / 100;
  // Tags: favourite tags weighted by how high they rank in the game's tag list.
  let tags = 0, matched = [];
  if (prefs.tags.length) {
    (g.tags || []).forEach((t, i) => {
      if (prefs.tags.includes(t)) { tags += 1 / (1 + i * 0.25); matched.push(t); }
    });
    tags = Math.min(1, tags / Math.min(3, prefs.tags.length));
  }
  const prog = progress;

  const w = { t: +prefs.wTime, d: +prefs.wDiff, g: prefs.tags.length ? +prefs.wTags : 0, p: +prefs.wProg };
  const sum = w.t + w.d + w.g + w.p || 1;
  const total = (w.t * time + w.d * chal + w.g * tags + w.p * prog) / sum;
  return { total, rem, diff, matched, parts: { time, chal, tags, prog } };
}

function render() {
  localStorage.setItem(STORE, JSON.stringify(prefs));
  $("hoursOut").textContent = prefs.hours;
  $("diffOut").textContent = diffWord(prefs.diff);
  const q = $("search").value.trim().toLowerCase();

  const withAch = games.filter((g) => g.ach_total > 0);
  const done = withAch.filter((g) => g.ach_done === g.ach_total);
  let todo = withAch.filter((g) => g.ach_done < g.ach_total)
    .filter((g) => !prefs.hideUnplayed || g.playtime_h > 0)
    .filter((g) => !q || g.name.toLowerCase().includes(q))
    .map((g) => ({ g, s: score(g) }))
    .filter(({ s }) => !prefs.onlyKnown || (s.rem.h != null && !s.rem.est));
  todo.sort((a, b) => b.s.total - a.s.total);

  $("list").innerHTML = todo.slice(0, shown).map(({ g, s }) => card(g, s)).join("") ||
    `<li class="muted">Nothing matches. Loosen the filters.</li>`;
  $("more").hidden = todo.length <= shown;

  $("doneSummary").textContent = `Completed games (${done.length} at 100%)`;
  $("done").innerHTML = done.sort((a, b) => a.name.localeCompare(b.name))
    .map((g) => `<li>${esc(g.name)} <span class="muted">${g.ach_total} achievements</span></li>`).join("");

  renderTags(withAch);
}

function card(g, s) {
  const pct = Math.round((g.ach_done / g.ach_total) * 100);
  const time = s.rem.h == null ? "time unknown" : `${s.rem.est ? "~" : ""}${fmtH(s.rem.h)} left`;
  const totalTxt = g.hltb?.completionist ? `HLTB 100%: ${fmtH(g.hltb.completionist)}` : (g.hltb?.found === false ? "not on HLTB" : "");
  const rare = g.rarest_left_pct != null ? `rarest left: ${g.rarest_left_pct}% of players` : "";
  const img = `https://cdn.cloudflare.steamstatic.com/steam/apps/${g.appid}/capsule_184x69.jpg`;
  return `<li class="card">
    <img src="${img}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">
    <div class="body">
      <div class="title"><a href="https://store.steampowered.com/app/${g.appid}" target="_blank" rel="noopener">${esc(g.name)}</a>
        <span class="score" title="match score">${Math.round(s.total * 100)}</span></div>
      <div class="bar"><span style="width:${pct}%"></span></div>
      <div class="facts">
        <span>${g.ach_done}/${g.ach_total} (${pct}%)</span>
        <span>${time}</span>
        <span class="diff d-${diffWord(s.diff)}">${diffWord(s.diff)}</span>
        <span class="muted">${g.playtime_h} h played</span>
        ${totalTxt ? `<span class="muted">${totalTxt}</span>` : ""}
        ${rare ? `<span class="muted">${rare}</span>` : ""}
      </div>
      <div class="chips small">${(g.tags || []).slice(0, 6).map((t) =>
        `<span class="chip ${s.matched.includes(t) ? "on" : ""}">${esc(t)}</span>`).join("")}</div>
    </div>
  </li>`;
}

function renderTags(withAch) {
  const counts = {};
  withAch.forEach((g) => (g.tags || []).slice(0, 8).forEach((t) => (counts[t] = (counts[t] || 0) + 1)));
  const all = Object.keys(counts).sort((a, b) => counts[b] - counts[a]).slice(0, 40);
  prefs.tags.forEach((t) => { if (!all.includes(t)) all.unshift(t); });
  $("tags").innerHTML = all.map((t) =>
    `<button class="chip ${prefs.tags.includes(t) ? "on" : ""}" data-tag="${esc(t)}">${esc(t)}</button>`).join("");
}

// Favourite tags guessed from where your playtime went (top 3 tags of each game, weighted by hours).
function autoTags() {
  const w = {};
  games.forEach((g) => (g.tags || []).slice(0, 3).forEach((t, i) => (w[t] = (w[t] || 0) + Math.sqrt(g.playtime_h) / (1 + i))));
  prefs.tags = Object.keys(w).sort((a, b) => w[b] - w[a]).slice(0, 6);
  render();
}

const fmtH = (h) => (h < 10 ? h.toFixed(1).replace(/\.0$/, "") : Math.round(h)) + " h";
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function bind() {
  for (const k of ["hours", "diff", "wTime", "wDiff", "wTags", "wProg"]) {
    $(k).value = prefs[k];
    $(k).addEventListener("input", (e) => { prefs[k] = +e.target.value; shown = 25; render(); });
  }
  for (const k of ["onlyKnown", "hideUnplayed"]) {
    $(k).checked = prefs[k];
    $(k).addEventListener("change", (e) => { prefs[k] = e.target.checked; render(); });
  }
  $("search").addEventListener("input", render);
  $("tags").addEventListener("click", (e) => {
    const t = e.target.dataset?.tag;
    if (!t) return;
    prefs.tags = prefs.tags.includes(t) ? prefs.tags.filter((x) => x !== t) : [...prefs.tags, t];
    render();
  });
  $("autoTags").addEventListener("click", autoTags);
  $("clearTags").addEventListener("click", () => { prefs.tags = []; render(); });
  $("more").addEventListener("click", () => { shown += 25; render(); });
}

(async () => {
  bind();
  games = await load();
  if (!prefs.tags.length && games.length) autoTags(); else render();
})();
