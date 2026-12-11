import { CapacitorHttp } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { readSecret, writeSecret, forgetSecret } from './secure.js';
import { ApiError, detailOf } from './api-error.js';

const EXPIRY_MARGIN_MS = 60_000;
function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function pkcePair() {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

function waitForRedirect(redirectUri) {
  return new Promise((resolve, reject) => {
    let listeners = [];
    const cleanup = () => listeners.forEach((l) => l.remove());
    Promise.all([
      App.addListener('appUrlOpen', ({ url }) => {
        if (!url.startsWith(redirectUri)) return;
        cleanup();
        Browser.close().catch(() => {});
        resolve(new URL(url));
      }),
      Browser.addListener('browserFinished', () => {
        cleanup();
        reject(new Error('Connexion annulée'));
      }),
    ]).then((handles) => { listeners = handles; });
  });
}

// invalid_grant : session révoquée ou utilisée ailleurs (le PC a fait un refresh avec le même jeton).
const GRANT_HINTS = { invalid_grant: 'session révoquée ou expirée, reconnecte-toi', invalid_client: 'identifiant d’app refusé (client ID ou secret incorrect)' };

async function postForm(url, fields, service, action) {
  let res;
  try {
    res = await CapacitorHttp.post({
      url,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      data: new URLSearchParams(fields).toString(),
    });
  } catch (error) {
    throw new ApiError({ service, action, status: 0, detail: error.message });
  }
  if (res.status !== 200) {
    const body = typeof res.data === 'string' ? (() => { try { return JSON.parse(res.data); } catch { return null; } })() : res.data;
    throw new ApiError({ service, action, status: res.status, detail: GRANT_HINTS[body?.error] ?? detailOf(res.data) });
  }
  return typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
}

export class OAuthClient {
  constructor({ name, clientId, authorizeUrl, tokenUrl, redirectUri, scopes, secretKey }) {
    Object.assign(this, { name, clientId, authorizeUrl, tokenUrl, redirectUri, scopes, secretKey });
    this.storageKey = `oauth.${name}`;
    this.session = null;
    this.refreshing = null;
  }

  // Une session importée du PC reste liée à l'app Spotify du PC, pas à celle du .env.
  async clientFields(clientId = this.session?.clientId ?? this.clientId) {
    const fields = { client_id: clientId };
    if (this.secretKey) {
      const secret = await readSecret(this.secretKey);
      if (secret) fields.client_secret = secret;
    }
    return fields;
  }

  async load() {
    this.session = await readSecret(this.storageKey);
    return Boolean(this.session?.refreshToken || this.session?.accessToken);
  }

  async login() {
    if (!this.clientId) throw new Error(`Client ID ${this.name} absent du .env`);
    const { verifier, challenge } = await pkcePair();
    const state = base64url(crypto.getRandomValues(new Uint8Array(16)));
    const url = new URL(this.authorizeUrl);
    url.search = new URLSearchParams({
      response_type: 'code', client_id: this.clientId, redirect_uri: this.redirectUri, scope: this.scopes,
      state, code_challenge: challenge, code_challenge_method: 'S256',
    }).toString();

    const redirect = waitForRedirect(this.redirectUri);
    await Browser.open({ url: url.toString(), presentationStyle: 'popover' });
    const back = await redirect;
    if (back.searchParams.get('state') !== state) throw new Error('Réponse de connexion invalide');
    const code = back.searchParams.get('code');
    if (!code) throw new Error(back.searchParams.get('error') ?? 'Connexion refusée');

    const token = await postForm(this.tokenUrl, {
      grant_type: 'authorization_code', code, redirect_uri: this.redirectUri, code_verifier: verifier, ...(await this.clientFields(this.clientId)),
    }, this.name, 'connexion');
    await this.store(token, null);
  }

  // Session reprise d'un autre appareil : vérifiée par un refresh si elle a expiré, puis gardée telle quelle.
  async importSession(session) {
    const previous = this.session;
    this.session = { ...session };
    try {
      await this.accessToken();
      await writeSecret(this.storageKey, this.session);
    } catch (error) {
      this.session = previous;
      throw new Error(`${this.name} refuse cette session (${error.message})`);
    }
  }

  async store(token, clientId = this.session?.clientId ?? null) {
    this.session = {
      accessToken: token.access_token,
      refreshToken: token.refresh_token ?? this.session?.refreshToken ?? null,
      expiresAt: Date.now() + (token.expires_in ?? 3600) * 1000,
      ...(clientId ? { clientId } : {}),
    };
    await writeSecret(this.storageKey, this.session);
  }

  async refresh() {
    if (!this.session?.refreshToken) throw new Error(`Reconnecte-toi à ${this.name}`);
    this.refreshing ??= postForm(this.tokenUrl, {
      grant_type: 'refresh_token', refresh_token: this.session.refreshToken, ...(await this.clientFields()),
    }, this.name, 'renouvellement de la session').then((token) => this.store(token)).finally(() => { this.refreshing = null; });
    await this.refreshing;
  }

  async accessToken() {
    if (!this.session) throw new Error(`Non connecté à ${this.name} : connecte-le dans les Réglages`);
    if (Date.now() > this.session.expiresAt - EXPIRY_MARGIN_MS) await this.refresh();
    return this.session.accessToken;
  }

  async logout() {
    this.session = null;
    await forgetSecret(this.storageKey);
  }
}
