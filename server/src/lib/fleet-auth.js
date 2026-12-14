// fleet-auth: Ben's one Face ID sign-in at https://auth.4mn.org, shared by all
// his apps (github.com/ben4mn/fleet-auth, SPEC.md). Two ways in, both ending in
// an ordinary `user` session for the admin named by FLEET_AUTH_USER (an email):
//
// - GET /__fleet-auth/callback?ticket=&return=  (routes/fleet-auth.js): auth.4mn.org
//   sends Ben here with a 60-second, single-use ticket for this host.
// - The `fa` cookie (Domain=.4mn.org): a signed-in browser carries it to every
//   *.4mn.org app, so a request with no session but a valid `fa` cookie gets a
//   session silently (guards.js authenticate). Never on the frame's own paths:
//   Grandma's frame keeps its device session and nothing else.
//
// Off when FLEET_AUTH_USER is empty, or names nobody who is an active admin.
// Never log tokens or tickets.

import { consumeTicket, readFleetCookie, ssoUrl, verifyFleetToken } from './fleet-auth-client.mjs';
import { markDeviceHasPasskey } from './login.js';
import { createSession, destroySession, readSessionToken, setSessionCookie } from './sessions.js';
import { immediate } from './tx.js';

export const FLEET_CALLBACK_PATH = '/__fleet-auth/callback';
export { ssoUrl };

// This app's own host (the tokens' audience).
export function fleetHost(config) {
  return new URL(config.publicUrl).hostname;
}

// Ben's row, or null when fleet-auth is off or the row isn't an active admin.
export function fleetUser(db, config) {
  if (!config.fleetAuthUser) return null;
  return (
    db
      .prepare("SELECT * FROM users WHERE email = ? AND role = 'admin' AND status = 'active'")
      .get(config.fleetAuthUser) ?? null
  );
}

export function fleetEnabled(db, config) {
  return Boolean(fleetUser(db, config));
}

// Paths where the `fa` cookie is never used: the frame's pairing link and API.
function isFramePath(url) {
  const p = String(url || '').split('?')[0];
  return p === '/grandma' || p.startsWith('/grandma/') || p.startsWith('/api/frame/');
}

// Starts Ben's session (what signIn in lib/login.js does for a passkey
// sign-in) and returns the new session's token, or null.
export function startFleetSession(request, reply, user) {
  const { db } = request.server;
  const session = immediate(db, () => {
    destroySession(db, readSessionToken(request));
    return createSession(db, { kind: 'user', userId: user.id, userAgent: request.headers['user-agent'] });
  });
  setSessionCookie(reply, session.token);
  markDeviceHasPasskey(reply); // signed in with a passkey: don't offer to make another
  reply.header('cache-control', 'no-store');
  return session.token;
}

// The silent path: a request with no live session but a valid `fa` cookie.
// Returns the new session's token, or null.
export function fleetCookieSession(request, reply) {
  const { db, config } = request.server;
  if (!config.fleetAuthUser || isFramePath(request.url)) return null;
  const token = readFleetCookie(request.headers.cookie);
  if (!token || !verifyFleetToken(token, { aud: fleetHost(config) })) return null;
  const user = fleetUser(db, config);
  if (!user) return null;
  return startFleetSession(request, reply, user);
}

// The callback: a valid ticket for this host signs Ben in. Returns the user or null.
export function fleetTicketSignIn(request, reply, ticket) {
  const { db, config } = request.server;
  const user = fleetUser(db, config);
  if (!user) return null;
  if (!consumeTicket(typeof ticket === 'string' ? ticket : '', fleetHost(config))) return null;
  startFleetSession(request, reply, user);
  return user;
}
