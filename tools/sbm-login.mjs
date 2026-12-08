import { createServer } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';

const ENV_FILE = new URL('../.env', import.meta.url);
const REDIRECT_URI = process.env.SBM_REDIRECT_URI || 'http://127.0.0.1:8890/callback';
const SCOPES = 'streaming user-read-profile';

const env = Object.fromEntries(
  readFileSync(ENV_FILE, 'utf8').split('\n').map((l) => l.match(/^\s*([A-Z_]+)\s*=\s*(.*)$/)).filter(Boolean).map((m) => [m[1], m[2]]),
);
if (!env.SBM_CLIENT_ID) throw new Error('SBM_CLIENT_ID absent du .env');

const base64url = (buf) => buf.toString('base64url');
const verifier = base64url(randomBytes(48));
const challenge = base64url(createHash('sha256').update(verifier).digest());
const state = base64url(randomBytes(16));

const authorize = new URL('https://sb-music.com/oauth/authorize');
authorize.search = new URLSearchParams({
  response_type: 'code', client_id: env.SBM_CLIENT_ID, redirect_uri: REDIRECT_URI, scope: SCOPES,
  state, code_challenge: challenge, code_challenge_method: 'S256',
}).toString();

const redirect = new URL(REDIRECT_URI);
const server = createServer(async (req, res) => {
  const url = new URL(req.url, redirect.origin);
  if (url.pathname !== redirect.pathname) return res.writeHead(404).end();
  try {
    if (url.searchParams.get('state') !== state) throw new Error('state invalide');
    const code = url.searchParams.get('code');
    if (!code) throw new Error(url.searchParams.get('error') || 'code absent');
    const response = await fetch('https://sb-music.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI, client_id: env.SBM_CLIENT_ID, code_verifier: verifier, ...(env.SBM_CLIENT_SECRET && { client_secret: env.SBM_CLIENT_SECRET }) }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(`token ${response.status} ${body.error}`);
    const lines = readFileSync(ENV_FILE, 'utf8').split('\n').filter((l) => !/^SBM_TOKEN=|^SBM_REFRESH_TOKEN=/.test(l) && l.trim());
    lines.push(`SBM_TOKEN=${body.access_token}`, `SBM_REFRESH_TOKEN=${body.refresh_token ?? ''}`);
    writeFileSync(ENV_FILE, lines.join('\n') + '\n', { mode: 0o600 });
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Connexion SB\'Music réussie, tu peux fermer cet onglet.');
    console.log(`Jeton enregistré dans .env (scope : ${body.scope})`);
  } catch (error) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end(`Échec : ${error.message}`);
    console.error(error.message);
  }
  server.close();
});

server.listen(Number(redirect.port), redirect.hostname, () => {
  console.log('Ouverture de la page de connexion SB\'Music…');
  execFile('open', [authorize.toString()]);
});
