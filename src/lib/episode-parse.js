// Pure episode-title parsing for scripts/fetch-episodes.js (no network, no browser) so it is unit-tested in node.

// The episode number: an explicit "(Episode N)" marker wins; otherwise an old-style "N. Title" / "N: Title" prefix.
// A title that merely STARTS with a number ("5 Things…", "2026 STR Predictions…") is not an episode number.
export function parseEpNumber(title) {
  const t = String(title || "");
  const marker = t.match(/\(Episode\s+(\d+)\)/i);
  if (marker) return parseInt(marker[1], 10);
  const prefix = t.match(/^(\d+)[.:]\s/);
  return prefix ? parseInt(prefix[1], 10) : null;
}

// The title without its episode marker (the "N. " prefix or the "(Episode N)" suffix).
export function cleanTitle(title) {
  return String(title || "")
    .replace(/^(\d+)[.:]\s*/, "")
    .replace(/\s*\(Episode\s+\d+\)\s*$/i, "")
    .trim();
}
