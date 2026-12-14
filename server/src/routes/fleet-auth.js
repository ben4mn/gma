// fleet-auth (Ben's Face ID sign-in at auth.4mn.org; lib/fleet-auth.js).
//
//   GET /__fleet-auth/callback?ticket=&return=  → 302 to `return` (a path on this
//       site, else /) with Ben's session, or to /signin when the ticket is bad
//   GET /api/auth/fleet                          → {enabled, sso_base}: whether
//       /signin shows Ben's "Sign in with Face ID" button

import { FLEET_CALLBACK_PATH, fleetEnabled, fleetTicketSignIn } from '../lib/fleet-auth.js';
import { FLEET_AUTH_URL } from '../lib/fleet-auth-client.mjs';
import { perIp } from '../lib/rate-limits.js';
import { safeNextPath } from './pages.js';

export default async function fleetAuthRoutes(app, { config, db }) {
  app.get(FLEET_CALLBACK_PATH, { config: perIp(30, '1 minute') }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const { ticket, return: back } = request.query ?? {};
    const next = safeNextPath(typeof back === 'string' ? back : '/', config.publicOrigin);
    if (!fleetTicketSignIn(request, reply, ticket)) {
      request.log.warn('fleet-auth callback refused a ticket');
      return reply.redirect(`/signin?next=${encodeURIComponent(next)}`, 302);
    }
    return reply.redirect(next, 302);
  });

  app.get('/api/auth/fleet', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    return { enabled: fleetEnabled(db, config), sso_base: `${FLEET_AUTH_URL}/sso` };
  });
}
