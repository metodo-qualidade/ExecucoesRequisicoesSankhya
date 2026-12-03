import express from 'express';
import { readdir, readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSankhya } from './sankhya.js';

const queueDir = fileURLToPath(new URL('../Fila Requisições/', import.meta.url));

async function availableFiles() {
  return (await readdir(queueDir, { withFileTypes: true }))
    .filter(entry => entry.isFile() && /\.json$/i.test(entry.name))
    .map(entry => entry.name)
    .sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }));
}

export function createApp(sankhya = createSankhya()) {
  const app = express();
  let report = null;
  let starting = false;

  app.disable('x-powered-by');
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json());
  app.use(express.static(fileURLToPath(new URL('../public/', import.meta.url))));

  app.get('/api/arquivos', async (_req, res) => {
    res.json({ files: await availableFiles(), environment: new URL(sankhya.base).host });
  });
  app.get('/api/execucao', (_req, res) => res.json(report));

  app.post('/api/execucao', async (req, res) => {
    if (starting || (report && !report.finishedAt)) {
      return res.status(409).json({ error: 'Já existe uma fila em execução.' });
    }
    const { files, continueOnError } = req.body ?? {};
    if (!Array.isArray(files) || !files.length || new Set(files).size !== files.length) {
      return res.status(400).json({ error: 'Selecione pelo menos um arquivo, sem repetições.' });
    }
    starting = true;
    try {
      const allowed = new Set(await availableFiles());
      if (!files.every(file => allowed.has(file))) {
        return res.status(400).json({ error: 'Selecione apenas arquivos JSON da pasta da fila.' });
      }
      sankhya.validateConfig();
      const payloads = [];
      for (const file of files) {
        try {
          const payload = JSON.parse((await readFile(join(queueDir, file), 'utf8')).replace(/^\uFEFF/, ''));
          if (typeof payload?.serviceName !== 'string' || !payload.serviceName.trim() ||
              !payload.requestBody || typeof payload.requestBody !== 'object' || Array.isArray(payload.requestBody)) {
            throw new Error();
          }
          payloads.push(payload);
        } catch {
          return res.status(400).json({ error: `Confira o JSON e os campos serviceName e requestBody em ${file}.` });
        }
      }
      report = {
        environment: new URL(sankhya.base).host,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        steps: files.map((file, i) => ({ file, service: payloads[i].serviceName, state: 'pendente' })),
      };
      res.status(202).json(report);
      void runQueue(report, payloads, continueOnError === true, sankhya);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    } finally {
      starting = false;
    }
  });
  app.use((error, _req, res, _next) => {
    const invalidJson = error.type === 'entity.parse.failed';
    res.status(invalidJson ? 400 : 500).json({
      error: invalidJson ? 'Corpo da requisição inválido.' : 'Não foi possível acessar os dados da fila.',
    });
  });
  return app;
}

async function runQueue(report, payloads, continueOnError, sankhya) {
  for (const [i, step] of report.steps.entries()) {
    step.state = 'executando';
    const start = performance.now();
    try {
      const { ok, ...result } = await sankhya.execute(payloads[i]);
      Object.assign(step, result, { state: ok ? 'sucesso' : 'erro' });
    } catch (error) {
      step.state = 'erro';
      step.error = error.name === 'TimeoutError' ? 'Tempo limite excedido.' : error.message;
    }
    step.durationMs = Math.round(performance.now() - start);
    if (step.state === 'erro' && !continueOnError) {
      for (const next of report.steps.slice(i + 1)) next.state = 'não executado';
      break;
    }
  }
  report.finishedAt = new Date().toISOString();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.PORT || 3000);
  createApp().listen(port, '127.0.0.1', () => console.log(`Fila Sankhya em http://127.0.0.1:${port}`));
}
