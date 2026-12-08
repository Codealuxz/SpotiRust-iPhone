export const DURATION_TOLERANCE_S = 3;
const MIN_TITLE_OVERLAP = 0.6;

export function normalize(text) {
  return text
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\s[-–]\s.*(remaster|version|edit|mix|live|mono|stereo).*$/i, '')
    .replace(/[([].*?(feat|ft\.|with|remaster|version|edit).*?[)\]]/gi, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(text) {
  return new Set(normalize(text).split(' ').filter(Boolean));
}

function overlap(a, b) {
  const ta = tokens(a), tb = tokens(b);
  if (!ta.size || !tb.size) return 0;
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  return common / Math.min(ta.size, tb.size);
}

export function searchQuery({ name, artists }) {
  return `${normalize(name)} ${artists[0] ?? ''}`.trim();
}

// track : { name, artists: string[], durationMs }
export function pickMatch(track, candidates) {
  const target = track.durationMs / 1000;
  const artists = track.artists.join(' ');
  return candidates
    .filter((c) => Math.abs(c.duration - target) <= DURATION_TOLERANCE_S && overlap(track.name, c.title) >= MIN_TITLE_OVERLAP)
    .map((c) => ({ c, score: overlap(track.name, c.title) * 2 + overlap(artists, `${c.artist} ${c.title}`) - Math.abs(c.duration - target) / 10 }))
    .sort((a, b) => b.score - a.score)[0]?.c ?? null;
}

// Sans filtre : les plus proches d'abord, pour proposer un choix quand rien ne passe pickMatch.
export function rankCandidates(track, candidates) {
  const target = track.durationMs / 1000;
  const artists = track.artists.join(' ');
  return candidates
    .map((c) => ({ c, score: overlap(track.name, c.title) * 2 + overlap(artists, `${c.artist} ${c.title}`) - Math.abs(c.duration - target) / 30 }))
    .sort((a, b) => b.score - a.score)
    .map(({ c }) => c);
}
