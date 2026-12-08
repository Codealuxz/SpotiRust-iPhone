import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pickMatch, searchQuery } from '../src/lib/match.js';

const API = 'https://sb-music.com/api/v1';
const SAMPLE_SIZE = Number(process.argv[2] ?? 30);
const PAUSE_MS = 800;
const LIKED_INDEX = join(homedir(), 'Library/Application Support/SpotiRust/liked-index.json');
const OUT_DIR = new URL('./out/', import.meta.url);

function loadEnv() {
  try {
    for (const line of readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, token, init = {}) {
  for (;;) {
    const res = await fetch(API + path, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } });
    if (res.status !== 429) return res;
    const wait = Number(res.headers.get('retry-after') ?? 10);
    console.log(`  429, pause ${wait}s`);
    await sleep(wait * 1000);
  }
}

async function clientToken() {
  const { SBM_CLIENT_ID: id, SBM_CLIENT_SECRET: secret } = process.env;
  if (!id || !secret) throw new Error('SBM_TOKEN ou SBM_CLIENT_ID + SBM_CLIENT_SECRET requis dans .env');
  const res = await fetch('https://sb-music.com/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`client_credentials ${res.status} ${body.error}`);
  return body.access_token;
}

async function main() {
  loadEnv();
  const token = process.env.SBM_TOKEN || (await clientToken());
  const all = JSON.parse(readFileSync(LIKED_INDEX, 'utf8')).tracks.filter((t) => !t.is_local);
  const step = Math.max(1, Math.floor(all.length / SAMPLE_SIZE));
  const sample = all.filter((_, i) => i % step === 0).slice(0, SAMPLE_SIZE);

  const rows = [];
  for (const t of sample) {
    const track = { name: t.name, artists: t.artists.map((a) => a.name), durationMs: t.duration_ms };
    const q = searchQuery(track);
    const res = await api(`/search?q=${encodeURIComponent(q)}&limit=10`, token);
    const body = await res.json();
    if (!res.ok) throw new Error(`search ${res.status} ${JSON.stringify(body)}`);
    const match = pickMatch(track, body.tracks ?? []);
    rows.push({
      spotify: `${t.artists.map((a) => a.name).join(', ')} — ${t.name}`,
      durationS: Math.round(t.duration_ms / 1000),
      results: body.tracks?.length ?? 0,
      match: match && { id: match.id, title: match.title, artist: match.artist, duration: match.duration },
    });
    console.log(match ? 'OK ' : '-- ', rows.at(-1).spotify, match ? `→ ${match.artist} — ${match.title} (${match.duration}s)` : '');
    await sleep(PAUSE_MS);
  }

  const ok = rows.filter((r) => r.match).length;
  console.log(`\nCorrespondance : ${ok}/${rows.length} (${Math.round((ok / rows.length) * 100)} %)`);

  const first = rows.find((r) => r.match);
  let stream = null;
  if (first) {
    const head = await api(`/streams/${first.match.id}`, token, { headers: { Range: 'bytes=0-1023' } });
    const headInfo = Object.fromEntries([...head.headers].filter(([k]) => /content|range|cache|access-control|ratelimit/i.test(k)));
    await head.arrayBuffer();
    const full = await api(`/streams/${first.match.id}`, token);
    const bytes = Buffer.from(await full.arrayBuffer());
    mkdirSync(OUT_DIR, { recursive: true });
    writeFileSync(new URL('sample.ogg', OUT_DIR), bytes);
    stream = { rangeStatus: head.status, rangeHeaders: headInfo, fullStatus: full.status, fullType: full.headers.get('content-type'), bytes: bytes.length, magic: bytes.subarray(0, 4).toString('latin1'), opusHead: bytes.includes(Buffer.from('OpusHead')) };
    console.log('Stream :', stream);
  }
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(new URL('match-report.json', OUT_DIR), JSON.stringify({ rate: ok / rows.length, rows, stream }, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
