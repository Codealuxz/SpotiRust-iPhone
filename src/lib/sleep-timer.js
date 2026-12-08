// Minuteur de sommeil : met la lecture en pause après un délai, ou à la fin du titre en cours.
export const SLEEP_MINUTES = [5, 10, 15, 30, 45, 60, 90];
const MS_PER_MINUTE = 60_000;
const CHECK_MS = 500;
// Marge avant la fin du titre : la pause doit tomber avant que le suivant démarre.
const TRACK_END_MARGIN_MS = 1200;

let player = null;
let endsAt = null;
let endOfTrack = false;
let timer = null;

export const durationLabel = (minutes) => (minutes < 60 ? `${minutes} min` : minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60}` : `${minutes / 60} h`);
export const sleepActive = () => Boolean(timer);

export function remainingLabel() {
  if (endOfTrack) return 'à la fin du titre';
  const minutes = Math.max(1, Math.ceil((endsAt - Date.now()) / MS_PER_MINUTE));
  return `encore ${durationLabel(minutes)}`;
}

export function stopSleep() {
  clearInterval(timer);
  timer = null;
  endsAt = null;
  endOfTrack = false;
}

function check() {
  const { audio } = player;
  const due = endOfTrack
    ? audio.duration > 0 && !audio.paused && (audio.duration - audio.currentTime) * 1000 / (audio.playbackRate || 1) <= TRACK_END_MARGIN_MS
    : Date.now() >= endsAt;
  if (!due) return;
  stopSleep();
  if (!audio.paused) audio.pause();
}

export function startSleep({ minutes = null, trackEnd = false }) {
  stopSleep();
  endOfTrack = trackEnd;
  endsAt = trackEnd ? null : Date.now() + minutes * MS_PER_MINUTE;
  timer = setInterval(check, CHECK_MS);
  return trackEnd ? 'Pause à la fin du titre' : `Pause dans ${durationLabel(minutes)}`;
}

export function initSleepTimer(target) {
  player = target;
}
