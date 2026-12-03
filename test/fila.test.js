import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../src/server.js';
import { createSankhya } from '../src/sankhya.js';

const env = {
  SANKHYA_CLIENT_ID: 'test-id',
  SANKHYA_CLIENT_SECRET: 'test-secret',
  SANKHYA_X_TOKEN: 'test-x-token',
};
const dataset = { serviceName: 'DatasetSP.save', requestBody: {} };
const note = { serviceName: 'CACSP.incluirNota', requestBody: {} };

test('autentica no sandbox, envia Bearer e renova ao atingir 3 minutos', async () => {
  let now = 0;
  let logins = 0;
  const client = createSankhya(env, async (url, options) => {
    assert.equal(url.host, 'api.sandbox.sankhya.com.br');
    assert.equal(options.method, 'POST');
    if (url.pathname === '/authenticate') {
      assert.equal(options.headers['X-Token'], env.SANKHYA_X_TOKEN);
      assert.deepEqual(Object.fromEntries(options.body), {
        client_id: env.SANKHYA_CLIENT_ID, client_secret: env.SANKHYA_CLIENT_SECRET, grant_type: 'client_credentials',
      });
      return Response.json({ access_token: `fake-${++logins}`, expires_in: 300 });
    }
    const payload = JSON.parse(options.body);
    assert.equal(url.searchParams.get('serviceName'), payload.serviceName);
    assert.equal(url.searchParams.get('outputType'), 'json');
    assert.equal(url.pathname, `/gateway/v1/${payload.serviceName.startsWith('CACSP') ? 'mgecom' : 'mge'}/service.sbr`);
    assert.equal(options.headers.Authorization, `Bearer fake-${logins}`);
    return Response.json({ status: '1' });
  }, () => now);
  assert.equal((await client.execute(dataset)).ok, true);
  now = 179_999;
  assert.equal((await client.execute(note)).ok, true);
  assert.equal(logins, 1);
  now = 180_000;
  await client.execute(dataset);
  assert.equal(logins, 2);
});

test('respeita validade menor, distingue erro do gateway e não repete o POST em 401', async () => {
  let now = 0;
  let logins = 0;
  let requests = 0;
  const client = createSankhya(env, async url => {
    if (url.pathname === '/authenticate') {
      return Response.json({ access_token: `fake-${++logins}`, expires_in: 45 });
    }
    if (++requests === 1) return Response.json({ status: '0', statusMessage: 'Erro' });
    return new Response(`Bearer fake-${logins}`, { status: 401 });
  }, () => now);
  assert.equal((await client.execute(dataset)).ok, false);
  now = 41_000;
  const result = await client.execute(dataset);
  assert.equal(result.httpStatus, 401);
  assert.equal(result.body, 'Bearer [token oculto]');
  assert.equal(requests, 2);
  assert.equal(logins, 2);
  await client.execute(dataset);
  assert.equal(logins, 3);
});

test('Express lista os JSONs, executa em ordem e atualiza o relatório enquanto roda', async t => {
  let unblock;
  const gate = new Promise(resolve => { unblock = resolve; });
  const executed = [];
  const mock = {
    base: 'http://127.0.0.1',
    validateConfig() {},
    async execute(payload) {
      executed.push(payload.serviceName);
      if (payload.serviceName === note.serviceName) {
        await gate;
        return { ok: true, httpStatus: 201, body: { status: '1' } };
      }
      return { ok: false, httpStatus: 200, body: { status: '0' }, error: 'Status Sankhya 0' };
    },
  };
  const server = createApp(mock).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { unblock(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await fetch(base);
  assert.match(await page.text(), /Iniciar fila/);
  const { files } = await fetch(`${base}/api/arquivos`).then(res => res.json());
  const start = (selection, continueOnError = false) => fetch(`${base}/api/execucao`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ files: selection, continueOnError }),
  });
  const report = () => fetch(`${base}/api/execucao`).then(res => res.json());
  async function finish() {
    for (let i = 0; i < 100; i++) {
      const snapshot = await report();
      if (snapshot.finishedAt) return snapshot;
      await sleep(10);
    }
    assert.fail('Fila não terminou');
  }
  const selection = [files.find(file => file.startsWith('07-')), files.find(file => file.endsWith('-lote.json')), files.find(file => file.endsWith('-partida.json'))];
  assert.equal((await start(['../package.json'])).status, 400);
  assert.equal((await start(selection)).status, 202);
  assert.deepEqual((await report()).steps.map(step => step.state), ['executando', 'pendente', 'pendente']);
  assert.equal((await start(selection)).status, 409);
  unblock();
  const first = await finish();
  assert.deepEqual(first.steps.map(step => step.state), ['sucesso', 'erro', 'não executado']);
  assert.deepEqual(executed, [note.serviceName, dataset.serviceName]);
  assert.equal((await start(selection, true)).status, 202);
  assert.deepEqual((await finish()).steps.map(step => step.state), ['sucesso', 'erro', 'erro']);
});
