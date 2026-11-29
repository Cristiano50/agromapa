// Run against a configured TEST Supabase project. Never logs credentials or tokens.
// Creates two labelled test farms and retains them for inspection.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const required = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'AGRO_API_URL',
  'AGRO_TEST_A_EMAIL', 'AGRO_TEST_A_PASSWORD', 'AGRO_TEST_B_EMAIL', 'AGRO_TEST_B_PASSWORD'];
const missing = required.filter(key => !process.env[key]);
if (missing.length) {
  console.error('Configuração ausente: ' + missing.join(', ') + '. Nenhum teste remoto foi executado.');
  process.exit(2);
}
const env = process.env;
for (const key of ['SUPABASE_URL', 'AGRO_API_URL']) {
  const url = new URL(env[key]);
  assert(url.protocol === 'https:' || ['127.0.0.1', 'localhost'].includes(url.hostname), 'Use HTTPS no servidor remoto.');
}
assert.notEqual(env.AGRO_TEST_A_EMAIL.toLowerCase(), env.AGRO_TEST_B_EMAIL.toLowerCase(), 'Use duas contas distintas.');
const base = env.AGRO_API_URL.replace(/\/$/, '');
async function json(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(30000) });
  let body;
  try { body = await response.json(); } catch { body = null; }
  return { status: response.status, ok: response.ok, body };
}
async function login(account) {
  const response = await json(env.SUPABASE_URL.replace(/\/$/, '') + '/auth/v1/token?grant_type=password', {
    method: 'POST', headers: { apikey: env.SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: env[`AGRO_TEST_${account}_EMAIL`], password: env[`AGRO_TEST_${account}_PASSWORD`] })
  });
  assert(response.ok && response.body?.access_token && response.body?.user?.id, `Login ${account} falhou (HTTP ${response.status}).`);
  return response.body;
}
async function call(session, method, path, body, expected = 200) {
  const response = await json(base + path, {
    method, headers: { Authorization: 'Bearer ' + session.access_token, apikey: env.SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  assert.equal(response.status, expected, `${method} ${path.split('?')[0]}: HTTP inesperado.`);
  return response.body;
}
async function denied(session, method, path, body) {
  const response = await json(base + path, {
    method, headers: { Authorization: 'Bearer ' + session.access_token, apikey: env.SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  assert([403, 404].includes(response.status), 'A conta acessou dados de outra conta.');
}
async function pull(session, farmId, since) {
  const changes = []; let page;
  for (let count = 0; count < 100; count++) {
    page = await call(session, 'GET', `/sync?farm_id=${farmId}${since ? '&since=' + encodeURIComponent(since) : ''}`);
    assert(Array.isArray(page.changes), 'Resposta de sincronização inválida.');
    changes.push(...page.changes);
    if (!page.more) return { changes, cursor: page.cursor };
    assert.notEqual(page.cursor, since, 'Cursor não avançou.'); since = page.cursor;
  }
  throw new Error('Paginação excedeu o limite do teste.');
}
const sessions = [];
try {
  const aDesktop = await login('A'); sessions.push(aDesktop);
  const aMobile = await login('A'); sessions.push(aMobile);
  const bDesktop = await login('B'); sessions.push(bDesktop);
  const bMobile = await login('B'); sessions.push(bMobile);
  assert.equal(aDesktop.user.id, aMobile.user.id);
  assert.equal(bDesktop.user.id, bMobile.user.id);
  assert.notEqual(aDesktop.user.id, bDesktop.user.id);
  console.log('OK: duas contas autenticadas em quatro sessões independentes.');
  const farms = [randomUUID(), randomUUID()];
  for (const [i, session] of [aDesktop, bDesktop].entries()) {
    const created = await json(base + '/farms', { method: 'POST', headers: {
      Authorization: 'Bearer ' + session.access_token, apikey: env.SUPABASE_ANON_KEY, 'Content-Type': 'application/json'
    }, body: JSON.stringify({ id: farms[i], name: 'Teste de sincronização ' + farms[i], data: {}, device_id: 'verify-desktop' }) });
    assert([200, 201].includes(created.status), 'Falha ao criar propriedade de teste.');
  }
  for (const [own, foreign, desktop, mobile, other] of [
    [farms[0], farms[1], aDesktop, aMobile, bMobile], [farms[1], farms[0], bDesktop, bMobile, aMobile]
  ]) {
    const list = await call(mobile, 'GET', '/farms');
    assert(list.some(f => f.id === own)); assert(!list.some(f => f.id === foreign));
    await denied(other, 'GET', '/sync?farm_id=' + own);
    for (const table of ['agromapa_farms', 'agromapa_records', 'agromapa_members']) {
      const field = table === 'agromapa_farms' ? 'id' : 'farm_id';
      const direct = await json(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/${table}?${field}=eq.${own}&select=*`, {
        headers: { Authorization: 'Bearer ' + other.access_token, apikey: env.SUPABASE_ANON_KEY }
      });
      assert.equal(direct.status, 200, 'Falha ao verificar regras de leitura direta.');
      assert.deepEqual(direct.body, [], 'A API REST expôs dados de outra conta.');
    }
    const id = randomUUID(), data = { id, farmId: own, title: 'Registro de teste', done: false };
    const push = async (session, record, version, deleted = false) => call(session, 'POST', '/sync', {
      farm_id: own, device_id: session === desktop ? 'verify-desktop' : 'verify-mobile',
      changes: [{ table: 'tasks', id, data: record, base_version: version, deleted }]
    });
    let result = (await push(desktop, data, null)).results[0]; assert.equal(result.status, 'ok');
    const firstVersion = result.version;
    const replay = (await push(desktop, data, null)).results[0];
    assert.equal(replay.status, 'ok'); assert.equal(replay.version, firstVersion, 'Reenvio duplicou a alteração.');
    const received = await pull(mobile, own);
    assert(received.changes.some(c => c.id === id && c.data.title === data.title));
    const hidden = await json(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/agromapa_records?farm_id=eq.${own}&select=*`, {
      headers: { Authorization: 'Bearer ' + other.access_token, apikey: env.SUPABASE_ANON_KEY }
    });
    assert.equal(hidden.status, 200); assert.deepEqual(hidden.body, [], 'RLS expôs o registro recém-criado à outra conta.');
    const edit = { ...data, title: 'Alterado na sessão celular' };
    result = (await push(mobile, edit, firstVersion)).results[0]; assert.equal(result.status, 'ok');
    const editVersion = result.version;
    result = (await push(desktop, { ...data, title: 'Edição offline antiga' }, firstVersion)).results[0];
    assert.equal(result.status, 'conflict', 'Uma edição antiga sobrescreveu dados recentes.');
    const updated = await pull(desktop, own, received.cursor);
    assert(updated.changes.some(c => c.id === id && c.data.title === edit.title));
    await denied(other, 'POST', '/sync', { farm_id: own, changes: [{ table: 'tasks', id, data: edit, base_version: editVersion }] });
    result = (await push(mobile, edit, editVersion, true)).results[0]; assert.equal(result.status, 'ok');
    const removed = await pull(desktop, own, updated.cursor);
    assert(removed.changes.some(c => c.id === id && c.deleted === true), 'Exclusão não chegou à outra sessão.');
    assert.equal((await pull(desktop, own, removed.cursor)).changes.length, 0, 'Cursor repetiu alterações.');
  }
  console.log('APROVADO: isolamento de leitura/escrita, sincronização bidirecional, conflitos e exclusões para A e B.');
  console.log('Propriedades de teste preservadas: ' + farms.join(', '));
  console.log('Este teste verifica a API real; não substitui testes da interface nem de aparelhos físicos.');
} catch (error) {
  console.error('FALHOU: ' + error.message); process.exitCode = 1;
} finally {
  for (const session of sessions) {
    await fetch(env.SUPABASE_URL.replace(/\/$/, '') + '/auth/v1/logout?scope=local', {
      method: 'POST', headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + session.access_token },
      signal: AbortSignal.timeout(10000)
    }).catch(() => {});
  }
}
