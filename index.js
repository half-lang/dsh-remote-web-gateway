import { createUpstreamAuth, normalizeOrigin, passwordRecord, readBody, startGateway } from './gateway.js';

export const name = 'remote-web-gateway';
export const inject = ['webServer', 'connection', 'credentials'];

const recordKey = 'remote-web-gateway/account';
const defaults = { enabled: false, publicUrl: '', port: 18081, username: '' };

function settingsOf(input, before) {
  if (!input || typeof input !== 'object' || typeof input.enabled !== 'boolean') throw new Error('Invalid settings.');
  const port = input.port;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Choose a local port from 1024 to 65535.');
  if (typeof input.publicUrl !== 'string' || typeof input.username !== 'string' || typeof input.password !== 'string') throw new Error('Invalid settings.');
  const publicUrl = input.publicUrl.trim() ? normalizeOrigin(input.publicUrl.trim()) : '';
  const username = input.username.trim();
  if (username && !/^[a-zA-Z0-9_.-]{1,64}$/.test(username)) throw new Error('Use only letters, digits, periods, underscores, or hyphens for the username.');
  if (input.enabled && (!publicUrl || !username || (!input.password && !before.password))) throw new Error('Fill in the HTTPS origin, username and password before enabling.');
  return { enabled: input.enabled, publicUrl, port, username };
}

function stored(record) {
  if (record === undefined) return { ...defaults };
  const value = record.kind === 'grant' && record.payload;
  if (!value || value.version !== 1) throw new Error('Unsupported saved gateway settings.');
  if (value.password && (!/^[0-9a-f]{32}$/.test(value.password.salt) || !/^[0-9a-f]{64}$/.test(value.password.hash))) throw new Error('Invalid saved password verifier.');
  const fields = settingsOf({ ...value, password: '' }, value);
  return { ...fields, password: value.password };
}

function json(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(payload));
}

export async function apply(ctx) {
  let state = { ...defaults };
  let current;
  let error;
  let serial = Promise.resolve();
  let disposed = false;
  const getAuth = createUpstreamAuth(ctx.connection, () => ctx.webServer.port);

  const start = next => startGateway({ ...next, getAuth });
  const status = () => ({
    enabled: state.enabled, publicUrl: state.publicUrl, port: state.port,
    username: state.username, configured: !!state.password, running: !!current, error: error ?? '',
  });
  const stop = async () => {
    const previous = current;
    current = undefined;
    await previous?.close();
  };
  ctx.effect(() => async () => {
    disposed = true;
    await serial;
    await stop();
  });

  const initial = (async () => {
    try {
      state = stored(await ctx.credentials.readRecord(recordKey));
      if (state.enabled && !disposed) current = await start(state);
    } catch (cause) {
      error = cause.code === 'EADDRINUSE' ? 'The local port is already in use.' : 'Unable to initialize gateway. Check the saved settings.';
    }
  })();
  serial = initial;

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/remote-web-gateway/admin',
    async handler(req, res) {
      const admission = ctx.connection.admit(req);
      if ('rejection' in admission) return json(res, admission.rejection, { error: 'Sign in to the local DSH instance first.' });
      if (admission.peer.id !== ctx.connection.browserPeer.id || req.headers['x-dsh-remote-admin'] !== '1' || Object.keys(req.headers).some(key => key === 'forwarded' || key.startsWith('x-forwarded-'))) {
        return json(res, 403, { error: 'Open the settings in the local DSH instance.' });
      }
      if (req.method === 'GET') { await serial; return json(res, 200, status()); }
      if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' });
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') return json(res, 415, { error: 'Expected JSON.' });
      let input;
      try { input = JSON.parse(await readBody(req)); }
      catch { return json(res, 400, { error: 'Invalid or oversized settings.' }); }
      const save = serial.then(async () => {
        if (disposed) throw new Error('The plugin is shutting down.');
        const next = settingsOf(input, state);
        next.password = input.password ? await passwordRecord(input.password) : state.password;
        const last = state;
        const wasRunning = !!current;
        if (next.enabled && next.port === ctx.webServer.port) throw new Error('Choose a different port from the DSH Web listener.');
        await stop();
        try {
          if (next.enabled) current = await start(next);
          const payload = { version: 1, ...next };
          if (!payload.password) delete payload.password;
          await ctx.credentials.modifyRecord(recordKey, async () => ({ kind: 'grant', payload }));
          state = next;
          error = undefined;
        } catch (cause) {
          await stop();
          if (wasRunning) {
            try { current = await start(last); }
            catch { error = 'Could not restart the previous gateway.'; }
          }
          throw new Error(cause.code === 'EADDRINUSE' ? 'The local port is already in use.' : 'Unable to apply or save gateway settings.');
        }
        return status();
      });
      serial = save.catch(() => {});
      try { return json(res, 200, await save); }
      catch (cause) { return json(res, 400, { error: cause.message }); }
    },
  }));
}
