import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../src/server.js';
import { createSankhya, defaultModule } from '../src/sankhya.js';

const env = {
  SANKHYA_CLIENT_ID: 'test-id',
  SANKHYA_CLIENT_SECRET: 'test-secret',
  SANKHYA_X_TOKEN: 'test-x-token',
};
const dataset = { serviceName: 'DatasetSP.save', requestBody: {} };
const note = { serviceName: 'CACSP.incluirNota', requestBody: {} };

test('a seleção por requisição muda apenas a URL daquele POST', async () => {
  const accounting = { serviceName: 'LancamentoPartidasSP.salvarPartidaDobrada', requestBody: {} };
  const routes = [];
  const client = createSankhya(env, async (url, options) => {
    if (url.pathname === '/authenticate') return Response.json({ access_token: 'test-token' });
    routes.push(url.pathname);
    assert.deepEqual(JSON.parse(options.body), accounting);
    return Response.json({ status: '1' });
  });
  await client.execute(accounting);
  await client.execute(accounting, 'mgecom');
  await client.execute(accounting, 'mgecontab');
  await client.execute(accounting);
  await assert.rejects(() => client.execute(accounting, 'outro'), /Módulo Sankhya inválido/);
  assert.deepEqual(routes, [
    '/gateway/v1/mge/service.sbr',
    '/gateway/v1/mgecom/service.sbr',
    '/gateway/v1/mgecontab/service.sbr',
    '/gateway/v1/mge/service.sbr',
  ]);
});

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

test('Express pausa a fila no erro, aceita pular ou encerrar e mantém o relatório', async t => {
  let unblock;
  const gate = new Promise(resolve => { unblock = resolve; });
  const executed = [];
  const sentModules = [];
  const mock = {
    base: 'http://127.0.0.1',
    moduleFor: defaultModule,
    validateConfig() {},
    async execute(payload, mod) {
      executed.push(payload.serviceName);
      sentModules.push(mod);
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
  const { files, modules, defaultModules } = await fetch(`${base}/api/arquivos`).then(res => res.json());
  const start = (selection, continueOnError = false, chosenModules = {}) => fetch(`${base}/api/execucao`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ files: selection, continueOnError, modules: chosenModules }),
  });
  const report = () => fetch(`${base}/api/execucao`).then(res => res.json());
  const decide = (id, action) => fetch(`${base}/api/execucao/decisao`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, action }),
  });
  async function waitFor(predicate) {
    for (let i = 0; i < 100; i++) {
      const snapshot = await report();
      if (predicate(snapshot)) return snapshot;
      await sleep(10);
    }
    assert.fail('A fila não chegou ao estado esperado');
  }
  const selection = [files.find(file => file.startsWith('07-')), files.find(file => file.endsWith('-lote.json')), files.find(file => file.endsWith('-partida.json'))];
  assert.deepEqual(modules, ['mge', 'mgecom', 'mgecontab']);
  assert.deepEqual(selection.map(file => defaultModules[file]), ['mgecom', 'mge', 'mge']);
  assert.equal((await start(['../package.json'])).status, 400);
  assert.equal((await start(selection, false, { [selection[2]]: 'outro' })).status, 400);
  assert.equal((await start(selection, false, { [selection[2]]: 'mgecontab' })).status, 202);
  assert.deepEqual((await report()).steps.map(step => step.state), ['executando', 'pendente', 'pendente']);
  assert.equal((await start(selection)).status, 409);
  unblock();
  const paused = await waitFor(snapshot => snapshot.pendingDecision);
  assert.deepEqual(paused.steps.map(step => step.state), ['sucesso', 'erro', 'pendente']);
  assert.deepEqual(paused.steps[1].body, { status: '0' });
  assert.deepEqual(executed, [note.serviceName, dataset.serviceName]);
  assert.equal((await start(selection)).status, 409);
  const { id } = paused.pendingDecision;
  assert.equal((await decide('id-incorreto', 'pular')).status, 409);
  assert.equal((await decide(id, 'pular')).status, 204);
  const lastFailure = await waitFor(snapshot => snapshot.pendingDecision?.id && snapshot.pendingDecision.id !== id);
  assert.deepEqual(lastFailure.steps.map(step => step.state), ['sucesso', 'erro', 'erro']);
  assert.equal(lastFailure.steps[1].decision, 'pular');
  assert.equal(lastFailure.steps[2].decision, undefined);
  assert.equal(lastFailure.pendingDecision.file, selection[2]);
  assert.equal(lastFailure.finishedAt, null);
  assert.equal((await decide(id, 'pular')).status, 409);
  assert.equal((await decide(lastFailure.pendingDecision.id, 'pular')).status, 204);
  const skipped = await waitFor(snapshot => snapshot.finishedAt);
  assert.deepEqual(skipped.steps.map(step => step.state), ['sucesso', 'erro', 'erro']);
  assert.equal(skipped.steps[1].decision, 'pular');
  assert.equal(skipped.steps[2].decision, 'pular');
  assert.deepEqual(skipped.steps.map(step => step.module), ['mgecom', 'mge', 'mgecontab']);
  assert.deepEqual(sentModules, ['mgecom', 'mge', 'mgecontab']);
  assert.equal(executed.filter(service => service === dataset.serviceName).length, 1);
  assert.equal((await decide(id, 'pular')).status, 409);

  assert.equal((await start(selection)).status, 202);
  const pausedAgain = await waitFor(snapshot => snapshot.pendingDecision);
  assert.equal((await decide(pausedAgain.pendingDecision.id, 'encerrar')).status, 204);
  const stopped = await waitFor(snapshot => snapshot.finishedAt);
  assert.deepEqual(stopped.steps.map(step => step.state), ['sucesso', 'erro', 'não executado']);
  assert.equal(stopped.steps[1].decision, 'encerrar');

  assert.equal((await start(selection, true)).status, 202);
  const automatic = await waitFor(snapshot => snapshot.finishedAt);
  assert.deepEqual(automatic.steps.map(step => step.state), ['sucesso', 'erro', 'erro']);
  assert.equal(automatic.steps[1].decision, 'pular automaticamente');
});
