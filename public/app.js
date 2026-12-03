const get = id => document.getElementById(id);
const files = get('files');
const queueList = get('queue');
const reportList = get('report');
let available = [];
let supportedModules = [];
let defaultModules = {};
const selectedModules = new Map();
const moduleOf = file => selectedModules.get(file) ?? defaultModules[file] ?? 'mge';
let queue = [];
let busy = false;
let report;
let lastSnapshot = '';
const deciding = new Set();

async function api(path, options) {
  const response = await fetch(`/api/${path}`, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function button(text, label, disabled, click) {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = text;
  element.setAttribute('aria-label', label);
  element.disabled = disabled;
  element.addEventListener('click', click);
  return element;
}

function renderQueue() {
  const selected = files.value;
  files.replaceChildren(...available.filter(file => !queue.includes(file)).map(file => new Option(file, file)));
  if ([...files.options].some(option => option.value === selected)) files.value = selected;
  files.disabled = get('add').disabled = busy || !files.options.length;
  get('continue').disabled = busy;
  get('start').disabled = busy || !queue.length;
  get('empty').hidden = !!queue.length;
  queueList.replaceChildren(...queue.map((file, i) => {
    const item = document.createElement('li');
    const moduleSelect = document.createElement('select');
    moduleSelect.setAttribute('aria-label', `Módulo de ${file}`);
    moduleSelect.replaceChildren(...supportedModules.map(mod => new Option(mod, mod)));
    moduleSelect.value = moduleOf(file);
    moduleSelect.disabled = busy;
    moduleSelect.addEventListener('change', () => selectedModules.set(file, moduleSelect.value));
    const moduleLabel = document.createElement('label');
    moduleLabel.className = 'queue-module';
    moduleLabel.append('Módulo ', moduleSelect);
    item.append(file, moduleLabel,
      button('↑', `Subir ${file}`, busy || i === 0, () => move(i, i - 1)),
      button('↓', `Descer ${file}`, busy || i === queue.length - 1, () => move(i, i + 1)),
      button('Remover', `Remover ${file}`, busy, () => {
        queue.splice(i, 1);
        selectedModules.delete(file);
        renderQueue();
      }),
    );
    return item;
  }));
}

function move(from, to) {
  [queue[from], queue[to]] = [queue[to], queue[from]];
  renderQueue();
}

function renderReport(data) {
  const snapshot = JSON.stringify(data);
  if (!data || snapshot === lastSnapshot) return;
  lastSnapshot = snapshot;
  if (report?.pendingDecision?.id !== data.pendingDecision?.id) {
    get('decision-message').textContent = '';
  }
  report = data;
  const opened = new Set([...reportList.querySelectorAll('details[open]')].map(details => details.dataset.file));
  const { steps, finishedAt, pendingDecision } = report;
  const count = state => steps.filter(step => step.state === state).length;
  const stateLabel = finishedAt ? 'Fila encerrada' : pendingDecision ? 'Fila pausada' : 'Fila em execução';
  get('summary').textContent = `${stateLabel} · ${count('sucesso')} com sucesso · ${count('erro')} com erro · ${count('não executado')} não executada(s) · ${steps.length} no total`;
  get('download').hidden = !finishedAt;
  reportList.replaceChildren(...steps.map(step => {
    const item = document.createElement('li');
    const state = document.createElement('strong');
    state.textContent = step.state;
    state.dataset.state = step.state;
    item.append(`${step.file} — `, state);
    if (step.module) item.append(` · módulo ${step.module}`);
    if (step.httpStatus) item.append(` · HTTP ${step.httpStatus}`);
    if (step.durationMs !== undefined) item.append(` · ${step.durationMs} ms`);
    if (step.error) item.append(` · ${step.error}`);
    if (step.decision === 'pular') item.append(' · pulada');
    if (step.decision === 'pular automaticamente') item.append(' · pulada automaticamente');
    if (step.decision === 'encerrar') item.append(' · fila encerrada aqui');
    if ('body' in step) {
      const details = document.createElement('details');
      details.dataset.file = step.file;
      details.open = opened.has(step.file);
      const summary = document.createElement('summary');
      summary.textContent = 'Ver resposta';
      const pre = document.createElement('pre');
      pre.textContent = typeof step.body === 'string' ? step.body : JSON.stringify(step.body, null, 2);
      details.append(summary, pre);
      item.append(details);
    }
    if (pendingDecision?.file === step.file) {
      const actions = document.createElement('div');
      actions.className = 'controls decision-actions';
      actions.append(
        button('Pular requisição', `Pular requisição ${step.file}`, deciding.has(pendingDecision.id), () => void decide('pular', pendingDecision.id)),
        button('Encerrar fila', 'Encerrar fila', deciding.has(pendingDecision.id), () => void decide('encerrar', pendingDecision.id)),
      );
      item.append(actions);
    }
    return item;
  }));
}

async function poll() {
  try {
    const data = await api('execucao');
    renderReport(data);
    if (!data || data.finishedAt) {
      busy = false;
      get('message').textContent = '';
      renderQueue();
      return;
    }
    get('message').textContent = '';
  } catch {
    get('message').textContent = 'Conexão com o app interrompida. Tentando acompanhar a fila novamente…';
  }
  setTimeout(poll, 500);
}

get('add').addEventListener('click', () => {
  if (files.value && !queue.includes(files.value)) queue.push(files.value);
  renderQueue();
});

async function decide(action, id) {
  if (deciding.has(id) || report?.pendingDecision?.id !== id) return;
  deciding.add(id);
  const actionButtons = [...reportList.querySelectorAll('.decision-actions button')];
  actionButtons.forEach(button => { button.disabled = true; });
  get('decision-message').textContent = '';
  try {
    const response = await fetch('/api/execucao/decisao', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, action }),
    });
    if (!response.ok) throw new Error((await response.json()).error);
  } catch (error) {
    if (report?.pendingDecision?.id === id) {
      get('decision-message').textContent = error.message;
      actionButtons.forEach(button => { button.disabled = false; });
    }
  } finally {
    deciding.delete(id);
  }
}

get('start').addEventListener('click', async () => {
  busy = true;
  renderQueue();
  get('message').textContent = '';
  try {
    const data = await api('execucao', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        files: queue,
        modules: Object.fromEntries(queue.map(file => [file, moduleOf(file)])),
        continueOnError: get('continue').checked,
      }),
    });
    renderReport(data);
    void poll();
  } catch (error) {
    busy = false;
    renderQueue();
    get('message').textContent = error.message;
  }
});

get('download').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'relatorio-sankhya.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

async function init() {
  busy = true;
  renderQueue();
  try {
    const [catalog, current] = await Promise.all([api('arquivos'), api('execucao')]);
    available = catalog.files;
    supportedModules = catalog.modules;
    defaultModules = catalog.defaultModules;
    get('environment').textContent = `Ambiente: ${catalog.environment}`;
    renderReport(current);
    busy = !!current && !current.finishedAt;
    if (busy) {
      queue = current.steps.map(step => step.file);
      for (const step of current.steps) selectedModules.set(step.file, step.module);
      void poll();
    }
  } catch (error) {
    busy = false;
    get('message').textContent = error.message;
  }
  renderQueue();
}

void init();
