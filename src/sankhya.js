const THREE_MINUTES = 180_000;
const SANDBOX = 'https://api.sandbox.sankhya.com.br';
export const MODULES = ['mge', 'mgecom', 'mgecontab'];

export function defaultModule(serviceName, accountingModule = 'mge') {
  if (typeof serviceName !== 'string') return 'mge';
  if (/^CACSP\./i.test(serviceName)) return 'mgecom';
  if (/^LancamentoPartidasSP\./i.test(serviceName)) return accountingModule;
  return 'mge';
}

export function createSankhya(env = process.env, fetcher = fetch, now = Date.now) {
  const { SANKHYA_CLIENT_ID, SANKHYA_CLIENT_SECRET, SANKHYA_X_TOKEN } = env;
  const base = env.SANKHYA_BASE_URL || SANDBOX;
  const accountingModule = env.SANKHYA_MODULO_CONTABIL || 'mge';
  const moduleFor = serviceName => defaultModule(serviceName, accountingModule);
  let token;
  let renewAt = 0;

  function validateConfig() {
    if (![SANKHYA_CLIENT_ID, SANKHYA_CLIENT_SECRET, SANKHYA_X_TOKEN].every(Boolean)) {
      throw new Error('Preencha SANKHYA_CLIENT_ID, SANKHYA_CLIENT_SECRET e SANKHYA_X_TOKEN no .env e reinicie o app.');
    }
    if (!['https:', 'http:'].includes(new URL(base).protocol) || !MODULES.includes(accountingModule)) {
      throw new Error('Confira SANKHYA_BASE_URL e SANKHYA_MODULO_CONTABIL no .env.');
    }
  }

  async function getToken() {
    if (token && now() < renewAt) return token;
    const issuedAt = now();
    const response = await fetcher(new URL('/authenticate', base), {
      method: 'POST',
      headers: {
        'X-Token': SANKHYA_X_TOKEN,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams({
        client_id: SANKHYA_CLIENT_ID,
        client_secret: SANKHYA_CLIENT_SECRET,
        grant_type: 'client_credentials',
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Falha na autenticação Sankhya (HTTP ${response.status}).`);
    }
    const data = await response.json().catch(() => null);
    if (typeof data?.access_token !== 'string' || !data.access_token.trim()) {
      throw new Error('A autenticação não retornou um access_token válido.');
    }
    token = data.access_token;
    const ttl = Number(data.expires_in) * 1000;
    renewAt = issuedAt + (ttl > 0 ? Math.min(THREE_MINUTES, Math.max(0, ttl - 5000)) : THREE_MINUTES);
    return token;
  }

  async function execute(payload, mod = moduleFor(payload.serviceName)) {
    const { serviceName } = payload;
    if (!MODULES.includes(mod)) throw new Error('Módulo Sankhya inválido.');
    const url = new URL(`/gateway/v1/${mod}/service.sbr`, base);
    url.search = new URLSearchParams({ serviceName, outputType: 'json' });
    const requestToken = await getToken();
    const response = await fetcher(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${requestToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
    if (response.status === 401) token = undefined;
    const raw = (await response.text()).split(requestToken).join('[token oculto]');
    let body = raw;
    try { body = JSON.parse(raw); } catch { /* Preserva respostas que não são JSON. */ }
    const status = body && typeof body === 'object' ? body.status : undefined;
    const ok = response.ok && String(status) === '1';
    const error = ok ? undefined : !response.ok ? `HTTP ${response.status}`
      : status === undefined ? 'Resposta sem status Sankhya' : `Status Sankhya ${status}`;
    return { ok, httpStatus: response.status, body, error };
  }

  return { base, execute, moduleFor, validateConfig };
}
