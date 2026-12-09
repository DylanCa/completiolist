// Reads achievement names and descriptions to flag what makes a 100% harder.
// GUESS: keyword matching. It misses things (hidden achievements have no description)
// and sometimes flags the wrong one. The front end shows these as hints, not facts.
const RULES = {
  online: /\b(online|multiplayer|ranked|matchmaking|pvp|versus mode|in a match|public match|lobby)\b/i,
  difficulty: /\b(on|in|at) (the )?(hard|harder|hardest|insane|nightmare|hardcore|legendary|veteran|expert|brutal|realistic|impossible|master|extreme|highest)\b|\b(hard|insane|nightmare|hardcore|legendary|veteran|expert|brutal|realistic|impossible) (difficulty|mode)\b|\bhighest difficulty\b|\bwithout dying\b|\bpermadeath\b/i,
  ngplus: /(\bnew game\s*\+|\bnew game plus\b|\bng\s*\+|\bsecond playthrough\b|\banother playthrough\b|\b\d+(st|nd|rd|th) playthrough\b)/i,
  ending: /\bending\b/i,
  grind: /\b(\d{1,3}(,\d{3})+|\d{4,})\b/,
  missable: /\bmissable\b/i,
  coop: /\b(co-?op|cooperative|with a friend|split-?screen)\b/i,
};

export function achievementHints(achievements) {
  const flags = {}; // apiname -> list of flags
  for (const a of achievements) {
    const text = `${a.displayName || ""} ${a.description || ""}`;
    const f = Object.keys(RULES).filter((k) => RULES[k].test(text));
    if (f.length) flags[a.name] = f;
  }
  return { flags, hidden: achievements.filter((a) => a.hidden && !a.description).length };
}
