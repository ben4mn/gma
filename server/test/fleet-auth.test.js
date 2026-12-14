// fleet-auth: Ben's Face ID sign-in at auth.4mn.org (lib/fleet-auth.js, routes/fleet-auth.js).
// Tokens are signed here with a throwaway key; FLEET_AUTH_PUBKEY points the client at it.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
process.env.FLEET_AUTH_PUBKEY = publicKey.export({ format: 'jwk' }).x;
const { loginAsDevice, makeDevice, makeTestApp, makeUser } = await import('./helpers/index.js');
const { SESSION_COOKIE } = await import('../src/lib/sessions.js');

const HOST = 'localhost'; // the tests' PUBLIC_URL is http://localhost:8080
const b64u = (b) => Buffer.from(b).toString('base64url');
function mint({ aud = HOST, ttl = 60, sub = 'ben', key = privateKey, iatShift = 0 } = {}) {
  const iat = Math.floor(Date.now() / 1000) + iatShift;
  const body = `fa1.${b64u(JSON.stringify({ v: 1, sub, iat, exp: iat + ttl, jti: b64u(randomBytes(16)), aud }))}`;
  return `${body}.${b64u(sign(null, Buffer.from(body), key))}`;
}
const sessionCookieOf = (res) => {
  const c = [res.headers['set-cookie']].flat().filter(Boolean).reverse().find((x) => x.startsWith(`${SESSION_COOKIE}=`));
  return c ? c.split(';')[0] : null;
};
const callback = (t, ticket, ret = '/admin') =>
  t.app.inject({ method: 'GET', url: `/__fleet-auth/callback?ticket=${encodeURIComponent(ticket)}&return=${encodeURIComponent(ret)}` });

describe('fleet-auth', () => {
  let t;
  let ben;
  before(async () => {
    t = await makeTestApp({ env: { FLEET_AUTH_USER: 'ben@example.com' } });
    makeUser(t.db, { role: 'admin', email: 'demo-admin@example.com', name: 'Demo Admin' });
    ben = makeUser(t.db, { role: 'admin', email: 'ben@example.com', name: 'Ben' });
  });
  after(() => t.cleanup());

  test('a valid ticket signs Ben in and goes to return', async () => {
    const res = await callback(t, mint(), '/admin?x=1');
    assert.equal(res.statusCode, 302);
    assert.equal(res.headers.location, '/admin?x=1');
    assert.ok(sessionCookieOf(res));
    const cookie = [res.headers['set-cookie']].flat().map((c) => c.split(';')[0]).join('; ');
    assert.match(cookie, /gma_passkey_offers=done/);
    const me = await t.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
    assert.equal(me.json().user.id, ben.id);
    assert.equal(me.json().offer_passkey, false);
  });

  test('a replayed, expired, wrong-host, wrong-sub, other-key or cookie-aud ticket is refused', async () => {
    const once = mint();
    assert.ok(sessionCookieOf(await callback(t, once)));
    for (const bad of [
      once,
      mint({ ttl: 60, iatShift: -120 }),
      mint({ aud: 'gma.4mn.org' }),
      mint({ sub: 'eve' }),
      mint({ key: generateKeyPairSync('ed25519').privateKey }),
      mint({ aud: '*.4mn.org' }),
      'junk',
    ]) {
      const res = await callback(t, bad, '/admin');
      assert.equal(res.statusCode, 302);
      assert.equal(res.headers.location, `/signin?next=${encodeURIComponent('/admin')}`);
      assert.equal(sessionCookieOf(res), null);
    }
  });

  test('the return path never leaves the site', async () => {
    for (const ret of ['//evil.example/x', 'https://evil.example/', '/\\evil.example', '/x/..//evil.example']) {
      const res = await callback(t, mint(), ret);
      assert.equal(res.statusCode, 302);
      assert.equal(res.headers.location, '/', ret);
    }
  });

  test('the fa cookie signs Ben in silently (on a *.4mn.org host)', async () => {
    const t2 = await makeTestApp({ env: { FLEET_AUTH_USER: 'ben@example.com', PUBLIC_URL: 'https://gma.4mn.org' } });
    try {
      const b = makeUser(t2.db, { role: 'admin', email: 'ben@example.com' });
      const fa = mint({ aud: '*.4mn.org', ttl: 600 });
      const me = await t2.app.inject({ method: 'GET', url: '/api/me', headers: { cookie: `fa=${fa}` } });
      assert.equal(me.statusCode, 200);
      assert.equal(me.json().user.id, b.id);
      assert.ok(sessionCookieOf(me));
      const admin = await t2.app.inject({ method: 'GET', url: '/admin', headers: { cookie: `fa=${fa}` } });
      assert.equal(admin.statusCode, 200);
      // A bad fa cookie changes nothing.
      const other = mint({ aud: '*.4mn.org', ttl: 600, key: generateKeyPairSync('ed25519').privateKey });
      const no = await t2.app.inject({ method: 'GET', url: '/api/me', headers: { cookie: `fa=${other}` } });
      assert.equal(no.statusCode, 401);
      // The frame's paths never use it.
      const frame = await t2.app.inject({ method: 'GET', url: '/api/frame/state', headers: { cookie: `fa=${fa}` } });
      assert.equal(frame.statusCode, 401);
      assert.equal(sessionCookieOf(frame), null);
    } finally {
      await t2.cleanup();
    }
  });

  test("a device session is untouched by an fa cookie, and the frame still works", async () => {
    const device = makeDevice(t.db);
    const cookie = loginAsDevice(t.app, t.db, device);
    const res = await t.app.inject({ method: 'GET', url: '/api/frame/state', headers: { cookie } });
    assert.equal(res.statusCode, 200);
  });

  test('off without FLEET_AUTH_USER, or when it names a member', async () => {
    for (const env of [{}, { FLEET_AUTH_USER: 'member@example.com' }]) {
      const t2 = await makeTestApp({ env });
      try {
        makeUser(t2.db, { role: 'member', email: 'member@example.com' });
        makeUser(t2.db, { role: 'admin' });
        const res = await callback(t2, mint());
        assert.equal(sessionCookieOf(res), null);
        assert.match(res.headers.location, /^\/signin/);
        assert.deepEqual((await t2.app.inject({ method: 'GET', url: '/api/auth/fleet' })).json().enabled, false);
      } finally {
        await t2.cleanup();
      }
    }
    assert.equal((await t.app.inject({ method: 'GET', url: '/api/auth/fleet' })).json().enabled, true);
  });

  test('signed out with no fa cookie, everything is as before', async () => {
    assert.equal((await t.app.inject({ method: 'GET', url: '/api/me' })).statusCode, 401);
    const page = await t.app.inject({ method: 'GET', url: '/admin' });
    assert.equal(page.statusCode, 302);
    assert.match(page.headers.location, /^\/signin\?next=/);
  });
});
