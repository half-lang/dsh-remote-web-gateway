import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { createUpstreamAuth, passwordRecord, startGateway } from './gateway.js';

const origin = 'https://remote.example.test:4443';
const edge = { host: 'remote.example.test:4443', 'x-forwarded-proto': 'https' };
const password = 'local-test-password-12345';

function call(port, path, options = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method: options.method, headers: { ...edge, ...options.headers } }, async res => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() });
      } catch (error) { reject(error); }
    });
    req.on('error', reject);
    req.end(options.body);
  });
}

function upgrade(port, headers) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path: '/api/remote.mux', headers: {
      ...edge, connection: 'Upgrade', upgrade: 'websocket', origin, ...headers,
    } });
    req.once('upgrade', (res, socket) => resolve({ status: res.statusCode, socket }));
    req.once('response', res => { res.resume(); resolve({ status: res.statusCode }); });
    req.once('error', reject);
    req.end();
  });
}

test('gateway login, provider admission, upgrade and revocation', { timeout: 15000 }, async t => {
  let provider;
  const peers = [];
  let upstreamHeaders;
  const upstream = createServer(async (req, res) => {
    upstreamHeaders = req.headers;
    for await (const _ of req) { /* consume request body */ }
    if (!provider.authenticate(req)) return res.writeHead(401).end();
    res.writeHead(200, { 'set-cookie': 'dsh-auth-fake=never-forward' }).end('DSH');
  });
  upstream.on('upgrade', (req, socket) => {
    assert.equal(provider.authenticate(req), peers[0]);
    assert.equal(req.headers.origin, `http://127.0.0.1:${upstream.address().port}`);
    socket.on('end', () => socket.destroy());
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
  });
  await once(upstream.listen(0, '127.0.0.1'), 'listening');
  t.after(() => { upstream.close(); upstream.closeAllConnections(); });
  const openSession = createUpstreamAuth({
    authentication: { register(p) { provider = p; } },
    createPeer({principal}) {
      const ac = new AbortController();
      const peer = { principal, signal: ac.signal, dispose: async () => ac.abort() };
      peers.push(peer);
      return peer;
    },
  }, () => upstream.address().port);
  const gateway = await startGateway({port: 0, publicUrl: origin, username: 'owner', password: await passwordRecord(password), openSession});
  t.after(() => gateway.close());
  const loginPath = '/remote-web-gateway/login';
  const auth = (user, pass, headers = {}) => call(gateway.port, loginPath, {
    method: 'POST', body: new URLSearchParams({username: user, password: pass}).toString(),
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded', ...headers },
  });
  const loginPage = await call(gateway.port, '/');
  assert.match(loginPage.body, /<form/);
  assert.equal(loginPage.headers['referrer-policy'], 'same-origin');
  const externalNavigation = {'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document'};
  assert.match((await call(gateway.port, '/', {headers: externalNavigation})).body, /<form/);
  assert.equal((await call(gateway.port, '/api/x', {headers: externalNavigation})).status, 403);
  assert.equal((await call(gateway.port, '/api/x')).status, 401);
  assert.equal((await call(gateway.port, '/', {headers: {host: 'wrong.test'}})).status, 403);
  assert.equal((await call(gateway.port, '/', {headers: {'x-forwarded-proto': 'http'}})).status, 403);
  assert.equal((await auth('owner', password, {origin: 'https://wrong.test'})).status, 403);
  assert.equal((await auth('owner', password, {origin: 'null'})).status, 403);
  assert.equal((await auth('owner', 'wrong')).status, 401);
  const login = await auth('owner', password);
  assert.equal(login.status, 303);
  assert.match(login.headers['set-cookie'][0], /HttpOnly; Secure; SameSite=Strict/);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const headers = { cookie };
  const initial = await call(gateway.port, '/', {headers});
  assert.equal(initial.body, 'DSH');
  assert.equal(initial.headers['set-cookie'], undefined);
  assert.equal(peers.length, 1);
  assert.equal(upstreamHeaders.cookie, undefined);
  assert.equal(provider.authenticate({headers: new Headers(upstreamHeaders)}), peers[0]);
  assert.equal(provider.authenticate({headers: {...upstreamHeaders,host:'wrong.test'}}), undefined);
  assert.equal((await call(gateway.port, '/remote-web-gateway/admin', {headers})).status, 403);
  assert.equal((await call(gateway.port, '/?token=fake', {headers})).status, 403);
  assert.equal((await call(gateway.port, '/connect', {headers})).status, 403);
  assert.equal((await call(gateway.port, '/api/x', {method: 'POST', headers})).status, 403);
  assert.equal((await call(gateway.port, '/api/x', {method: 'POST', headers: {...headers, origin}, body: 'test'})).status, 200);
  assert.equal(upstreamHeaders.origin, `http://127.0.0.1:${upstream.address().port}`);
  const first = upstreamHeaders;
  assert.equal((await call(gateway.port, '/', {headers})).status, 200);
  assert.equal(peers.length, 1);
  assert.equal((await upgrade(gateway.port, {cookie, origin: 'https://wrong.test'})).status, 403);
  assert.equal((await upgrade(gateway.port, {})).status, 401);
  const session = await upgrade(gateway.port, headers);
  assert.equal(session.status, 101);
  session.socket.resume();
  const closed = once(session.socket, 'close');
  assert.equal((await call(gateway.port, '/remote-web-gateway/logout', {method: 'POST', headers: {...headers, origin}})).status, 303);
  await closed;
  assert.equal(peers[0].signal.aborted, true);
  assert.equal(provider.authenticate({headers:first}), undefined);
  assert.equal((await call(gateway.port, '/api/x', {headers})).status, 401);
});
