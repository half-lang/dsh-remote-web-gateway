import { createServer, request } from 'node:http';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';

const derive = promisify(scrypt);
const cookieName = '__Host-dsh_remote';
const sessionSeconds = 12 * 3600;
const adminPath = '/remote-web-gateway/admin';
const loginPath = '/remote-web-gateway/login';
const logoutPath = '/remote-web-gateway/logout';
const omitted = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

export async function passwordRecord(password) {
  if (typeof password !== 'string' || password.length < 14 || Buffer.byteLength(password) > 256) throw new Error('Password must be at least 14 characters and at most 256 bytes.');
  const salt = randomBytes(16).toString('hex');
  return { salt, hash: (await derive(password, salt, 32)).toString('hex') };
}

export async function readBody(req, limit = 8192) {
  const parts = [];
  let size = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    size += part.length;
    if (size > limit) { req.resume(); throw new Error('Request body is too large.'); }
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
}

export function normalizeOrigin(input) {
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Enter the public HTTPS origin, with no path, query, or credentials.');
  }
  return url.origin;
}

export function createUpstreamAuth(connection, getPort, { now = Date.now, refreshMs = 10 * 60_000 } = {}) {
  let cached;
  let pending;
  return async function getAuth(signal, rejected) {
    const port = getPort();
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('DSH Web listener is unavailable.');
    if (cached === rejected) cached = undefined;
    if (cached?.port === port && cached.until > now()) return cached;
    if (pending?.port === port) return pending.promise;
    const origin = `http://127.0.0.1:${port}`;
    const work = { port, promise: undefined };
    work.promise = (async () => {
      const url = new URL(connection.authenticatedUrl(`${origin}/`));
      if (url.origin !== origin || url.pathname !== '/') throw new Error('Unexpected DSH authentication origin.');
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
      const matches = res.headers.getSetCookie().map(value => value.split(';', 1)[0]).filter(value => /^dsh-auth-[\w-]+=[\w.-]+$/.test(value));
      await res.body?.cancel();
      if (res.status !== 303 || matches.length !== 1) throw new Error('DSH authentication exchange failed.');
      const auth = { port, origin, cookie: matches[0], until: now() + refreshMs };
      if (pending === work) cached = auth;
      return auth;
    })().finally(() => { if (pending === work) pending = undefined; });
    pending = work;
    signal?.throwIfAborted();
    return work.promise;
  };
}

function cleanHeaders(headers, extra = []) {
  const drop = new Set([...omitted, ...String(headers.connection ?? '').toLowerCase().split(',').map(s => s.trim()), ...extra]);
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !drop.has(name)));
}

function upstreamHeaders(req, auth) {
  const headers = cleanHeaders(req.headers, ['cookie', 'authorization', 'forwarded', 'x-dsh-remote-admin', 'referer']);
  for (const key of Object.keys(headers)) if (key.startsWith('x-forwarded-')) delete headers[key];
  headers.host = new URL(auth.origin).host;
  headers.cookie = auth.cookie;
  if (headers.origin !== undefined) headers.origin = auth.origin;
  return headers;
}

function text(res, status, body = '') {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' });
  res.end(body);
}

function loginPage(res, status = 200) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'", 'referrer-policy': 'no-referrer' });
  res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DSH 远程登录</title><style>:root{color-scheme:light dark}body{font:16px system-ui;max-width:24rem;margin:10vh auto;padding:1rem}form,label{display:grid;gap:.5rem}form{gap:1rem}input,button{box-sizing:border-box;font:inherit;padding:.7em}</style><h1>DSH 远程登录</h1>${status === 401 ? '<p role="alert">账号或密码不正确。</p>' : ''}<form method="post" action="${loginPath}"><label>账号<input name="username" autocomplete="username" required maxlength="64"></label><label>密码<input name="password" type="password" autocomplete="current-password" required maxlength="256"></label><button>登录</button></form></html>`);
}

function routeOf(req, external) {
  if (typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) return;
  const target = new URL(req.url, external);
  if (target.origin !== external) return;
  return target;
}

export async function startGateway({ port, publicUrl, username, password, getAuth }) {
  const external = normalizeOrigin(publicUrl);
  const authority = new URL(external).host;
  const sessions = new Map();
  const sockets = new Set();
  let failures = 0;
  let windowEnds = 0;
  let checking = false;

  function hasPublicAuthority(req) {
    return req.headers.host?.toLowerCase() === authority && req.headers['x-forwarded-proto'] === 'https';
  }

  function allowed(req, requireOrigin = false) {
    return hasPublicAuthority(req) && req.headers['sec-fetch-site'] !== 'cross-site'
      && (req.headers.origin === external || (!requireOrigin && req.headers.origin === undefined));
  }

  function sessionFor(req) {
    const values = String(req.headers.cookie ?? '').split(';').map(x => x.trim()).filter(x => x.startsWith(`${cookieName}=`));
    if (values.length !== 1) return;
    const key = values[0].slice(cookieName.length + 1);
    const entry = sessions.get(key);
    if (entry && entry.expires > Date.now()) return [key, entry];
    sessions.delete(key);
  }

  function revoke(key) {
    const entry = sessions.get(key);
    if (!entry) return;
    sessions.delete(key);
    clearTimeout(entry.timer);
    for (const close of entry.closers) close();
  }

  async function dispatch(req, res) {
    const target = routeOf(req, external);
    if (!target) return text(res, 400);
    const path = target.pathname;
    if (!allowed(req)) {
      const loginNavigation = hasPublicAuthority(req) && req.method === 'GET' &&
        req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document' &&
        req.headers.origin === undefined && !target.searchParams.has('token') && (path === '/' || path === loginPath);
      return loginNavigation ? loginPage(res) : text(res, 403, 'Check the configured HTTPS origin and tunnel headers.');
    }
    if (path === adminPath || path === '/connect' || target.searchParams.has('token')) return text(res, 403);
    if (path === loginPath && req.method === 'POST') {
      if (!allowed(req, true) || req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return text(res, 403);
      if (Date.now() >= windowEnds) { windowEnds = Date.now() + 60_000; failures = 0; }
      if (checking || failures >= 5) return text(res, 429, 'Please wait and retry.');
      checking = true;
      try {
        const form = new URLSearchParams(await readBody(req));
        const candidate = form.get('password') ?? '';
        const actual = Buffer.byteLength(candidate) <= 256 ? await derive(candidate, password.salt, 32) : Buffer.alloc(0);
        const expected = Buffer.from(password.hash, 'hex');
        if (form.get('username') !== username || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
          failures++;
          return loginPage(res, 401);
        }
        failures = 0;
        const previous = sessionFor(req);
        if (previous) revoke(previous[0]);
        if (sessions.size >= 32) revoke(sessions.keys().next().value);
        const id = randomBytes(32).toString('base64url');
        const timer = setTimeout(() => revoke(id), sessionSeconds * 1000);
        timer.unref();
        sessions.set(id, { expires: Date.now() + sessionSeconds * 1000, timer, closers: new Set() });
        res.writeHead(303, { location: '/', 'cache-control': 'no-store', 'set-cookie': `${cookieName}=${id}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${sessionSeconds}` });
        return res.end();
      } finally { checking = false; }
    }
    const session = sessionFor(req);
    if (path === logoutPath && req.method === 'POST') {
      if (!allowed(req, true)) return text(res, 403);
      if (session) revoke(session[0]);
      res.writeHead(303, { location: loginPath, 'cache-control': 'no-store', 'set-cookie': `${cookieName}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0` });
      return res.end();
    }
    if (path === logoutPath && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'" });
      return res.end(`<!doctype html><meta charset="utf-8"><title>DSH remote logout</title><form method="post" action="${logoutPath}"><button>退出远程登录 / Sign out</button></form>`);
    }
    if (path === loginPath && req.method === 'GET') return loginPage(res);
    if (!session) {
      if (req.method === 'GET' && path === '/') return loginPage(res);
      return text(res, 401);
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !allowed(req, true)) return text(res, 403);
    const abort = new AbortController();
    const cancel = () => abort.abort();
    res.once('close', cancel);
    session[1].closers.add(cancel);
    const send = (auth, body) => new Promise((resolve, reject) => {
      const outgoing = request({ hostname: '127.0.0.1', port: auth.port, path: target.pathname + target.search, method: req.method, headers: upstreamHeaders(req, auth), signal: abort.signal }, resolve);
      outgoing.once('error', reject);
      if (body) { req.once('error', err => outgoing.destroy(err)); req.pipe(outgoing); }
      else outgoing.end();
    });
    try {
      let auth = await getAuth(abort.signal);
      let upstream = await send(auth, true);
      if (upstream.statusCode === 401 && ['GET', 'HEAD'].includes(req.method) && !req.headers['content-length'] && !req.headers['transfer-encoding']) {
        upstream.resume();
        auth = await getAuth(abort.signal, auth);
        upstream = await send(auth, false);
      }
      const headers = cleanHeaders(upstream.headers, ['set-cookie', 'www-authenticate']);
      headers['cache-control'] = 'no-store';
      res.writeHead(upstream.statusCode, headers);
      await pipeline(upstream, res, { signal: abort.signal });
    } finally {
      res.off('close', cancel);
      session[1].closers.delete(cancel);
    }
  }

  const server = createServer({ headersTimeout: 10_000, requestTimeout: 30_000 }, (req, res) => {
    void dispatch(req, res).catch(() => text(res, 502, 'DSH is temporarily unavailable.'));
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (req, socket, head) => {
    const deny = code => socket.end(`HTTP/1.1 ${code}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.on('error', () => socket.destroy());
    const target = routeOf(req, external);
    if (!allowed(req, true) || target?.pathname !== '/api/remote.mux' || target.searchParams.has('token') || req.headers.upgrade?.toLowerCase() !== 'websocket') return deny('403 Forbidden');
    const session = sessionFor(req);
    if (!session) return deny('401 Unauthorized');
    const abort = new AbortController();
    const close = () => { abort.abort(); socket.destroy(); };
    session[1].closers.add(close);
    socket.once('close', () => { abort.abort(); session[1].closers.delete(close); });
    void getAuth(abort.signal).then(auth => {
      abort.signal.throwIfAborted();
      const headers = { ...upstreamHeaders(req, auth), connection: 'Upgrade', upgrade: 'websocket' };
      const outgoing = request({ hostname: '127.0.0.1', port: auth.port, path: target.pathname + target.search, method: 'GET', headers, signal: abort.signal });
      outgoing.setTimeout(10_000, () => outgoing.destroy(new Error('Upgrade timed out')));
      outgoing.once('error', () => { if (!socket.destroyed) deny('502 Bad Gateway'); });
      outgoing.once('response', response => {
        response.resume();
        if (response.statusCode === 401 && !abort.signal.aborted) void getAuth(abort.signal, auth).catch(() => {});
        deny('502 Bad Gateway');
      });
      outgoing.once('upgrade', (response, upstream, upstreamHead) => {
        if (socket.destroyed) { upstream.destroy(); return; }
        upstream.setTimeout(0);
        upstream.on('error', close);
        upstream.once('close', close);
        socket.once('close', () => upstream.destroy());
        const lines = ['HTTP/1.1 101 Switching Protocols'];
        for (const [name, value] of Object.entries(cleanHeaders(response.headers, ['set-cookie']))) lines.push(`${name}: ${value}`);
        socket.write([...lines, 'Connection: Upgrade', 'Upgrade: websocket', '', ''].join('\r\n'));
        if (upstreamHead.length) socket.write(upstreamHead);
        if (head.length) upstream.write(head);
        socket.pipe(upstream).pipe(socket);
      });
      outgoing.end();
    }).catch(() => { if (!socket.destroyed) deny('502 Bad Gateway'); });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  return { port: server.address().port, close: () => new Promise(resolve => {
    for (const id of sessions.keys()) revoke(id);
    server.close(resolve);
    for (const socket of sockets) socket.destroy();
  }) };
}
