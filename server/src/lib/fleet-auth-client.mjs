// fleet-auth client, v1. Copied from github.com/ben4mn/fleet-auth (client/fleet-auth-client.mjs);
// keep every copy in step with that file rather than editing it in place. Zero dependencies,
// node:crypto only. Contract: SPEC.md in that repo.
//
//   verifyFleetToken(token, { aud })  -> payload or null (sig, v, sub==="ben", exp, aud)
//   readFleetCookie(cookieHeader)     -> the `fa` cookie's token or null
//   ssoUrl(returnUrl)                 -> https://auth.4mn.org/sso?return=...
//   consumeTicket(ticket, host)       -> payload or null; each ticket works once (per process)
//
// Never log tokens or tickets.
import { createPublicKey, verify } from 'node:crypto';

const BAKED_PUBKEY = 'S8Y1lhqa1LoN8ifC-DxaI15m9IAU7z2vdgglwsjbR5w';
export const FLEET_AUTH_PUBKEY = (typeof process !== 'undefined' && process.env && process.env.FLEET_AUTH_PUBKEY) || BAKED_PUBKEY;
export const FLEET_AUTH_URL = 'https://auth.4mn.org';
const COOKIE_AUD = '*.4mn.org';

let keyCache = null;
function publicKey() {
  if (!keyCache || keyCache.raw !== FLEET_AUTH_PUBKEY) {
    keyCache = { raw: FLEET_AUTH_PUBKEY, key: createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: FLEET_AUTH_PUBKEY }, format: 'jwk' }) };
  }
  return keyCache.key;
}

function normHost(host) {
  return String(host || '').trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
}

/** Verify a fleet-auth token for this app's host. Returns the payload, or null if anything is off. */
export function verifyFleetToken(token, { aud } = {}) {
  if (typeof token !== 'string' || token.length > 2048) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'fa1') return null;
  let payload;
  try {
    if (!verify(null, Buffer.from(`fa1.${parts[1]}`), publicKey(), Buffer.from(parts[2], 'base64url'))) return null;
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const now = Math.floor(Date.now() / 1000);
  if (!payload || payload.v !== 1 || payload.sub !== 'ben') return null;
  if (!Number.isInteger(payload.exp) || payload.exp <= now) return null;
  if (Number.isInteger(payload.iat) && payload.iat > now + 60) return null;
  const host = normHost(aud);
  if (!host || typeof payload.aud !== 'string') return null;
  if (payload.aud !== host && !(payload.aud === COOKIE_AUD && host.endsWith('.4mn.org'))) return null;
  return payload;
}

/** The token from the `fa` cookie in a Cookie header, or null. */
export function readFleetCookie(cookieHeader) {
  if (typeof cookieHeader !== 'string') return null;
  for (const part of cookieHeader.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === 'fa') {
      const v = part.slice(i + 1).trim();
      return v.startsWith('fa1.') ? v : null;
    }
  }
  return null;
}

/** Where to send the browser to sign in. returnUrl: absolute https URL on this app. */
export function ssoUrl(returnUrl) {
  return `${FLEET_AUTH_URL}/sso?return=${encodeURIComponent(String(returnUrl))}`;
}

const seen = new Map(); // jti -> exp (unix s)

/** Verify a /__fleet-auth/callback ticket for this host and use it up. Payload or null. */
export function consumeTicket(ticket, host) {
  const payload = verifyFleetToken(ticket, { aud: host });
  if (!payload || payload.aud !== normHost(host) || typeof payload.jti !== 'string') return null;
  const now = Math.floor(Date.now() / 1000);
  for (const [jti, exp] of seen) if (exp <= now) seen.delete(jti);
  if (seen.has(payload.jti)) return null;
  seen.set(payload.jti, payload.exp);
  return payload;
}
