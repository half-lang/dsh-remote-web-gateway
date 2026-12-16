import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { apply } from './index.js';

test('fresh admin setup is authenticated, opt-in, and preserves settings on bind failure', { timeout: 15000 }, async t => {
  const effects = [];
  const owner = { id: 'desktop', principal: { kind: 'owner' } };
  let record;
  let handler;
  const application = createServer((req, res) => { void handler(req, res, req.headers.cookie === 'mock-owner=1' ? owner : undefined); });
  const occupied = createServer();
  await Promise.all([once(application.listen(0, '127.0.0.1'), 'listening'), once(occupied.listen(0, '127.0.0.1'), 'listening')]);
  t.after(async () => {
    await Promise.all(effects.map(dispose => dispose?.()));
    application.close();
    occupied.close();
  });
  await apply({
    effect(callback) { effects.push(callback()); },
    webServer: { port: application.address().port, register(route) { assert.equal(route.auth, 'required'); handler = route.handler; return () => {}; } },
    connection: {
      authentication: { register() {} },
    },
    credentials: {
      async readRecord() { return record; },
      async modifyRecord(key, change) { record = await change(record); },
    },
  });
  const url = `http://127.0.0.1:${application.address().port}/remote-web-gateway/admin`;
  const headers = { cookie: 'mock-owner=1', 'x-dsh-remote-admin': '1', 'content-type': 'application/json' };
  const save = body => fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  assert.equal((await fetch(url, { headers: { 'x-dsh-remote-admin': '1' } })).status, 401);
  assert.equal((await fetch(url, { headers: { ...headers, 'x-forwarded-proto': 'https' } })).status, 403);
  const initial = await (await fetch(url, { headers })).json();
  assert.equal(initial.enabled, false);
  assert.equal(initial.running, false);
  assert.equal(initial.configured, false);
  const draft = { enabled: true, port: occupied.address().port, publicUrl: 'https://dsh.example.test/', username: 'owner', password: 'test-remote-password-required' };
  const refused = await save(draft);
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /already in use/);
  assert.equal(record, undefined);
  const saved = await save({ ...draft, enabled: false });
  assert.equal(saved.status, 200);
  const output = await saved.json();
  assert.equal(output.configured, true);
  assert.equal(output.publicUrl, 'https://dsh.example.test');
  assert.equal('password' in output, false);
  assert.equal(record.kind, 'grant');
  assert.equal(record.payload.password.hash.length, 64);
  assert.equal(JSON.stringify(record).includes(draft.password), false);
  const verifier = record.payload.password;
  assert.equal((await save({ ...draft, enabled: false, password: '', username: 'other' })).status, 200);
  assert.deepEqual(record.payload.password, verifier);
});
