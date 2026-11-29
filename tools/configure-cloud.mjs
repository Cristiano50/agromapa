// Writes only PUBLIC browser configuration, never an administrative credential.
import { writeFileSync } from 'node:fs';
const [projectUrl, publicKey] = process.argv.slice(2);
if (!projectUrl || !publicKey) {
  console.error('Uso: node tools/configure-cloud.mjs https://PROJETO.supabase.co CHAVE_PUBLICA');
  process.exit(2);
}
const url = new URL(projectUrl);
if (url.protocol !== 'https:' || !/^[a-z0-9-]+\.supabase\.co$/.test(url.hostname) || url.username || url.password || url.search || url.hash || !['/', ''].includes(url.pathname)) {
  throw new Error('Informe a URL HTTPS do projeto Supabase.');
}
let valid = /^sb_publishable_[A-Za-z0-9_-]+$/.test(publicKey);
if (!valid) {
  try { valid = JSON.parse(Buffer.from(publicKey.split('.')[1], 'base64url')).role === 'anon'; } catch { /* rejected below */ }
}
if (!valid) throw new Error('Use somente a chave pública publishable/anon. Chaves administrativas não podem ir para o site.');
const config = { supabaseUrl: url.origin, supabaseAnonKey: publicKey, apiUrl: url.origin + '/functions/v1/agromapa-api' };
writeFileSync(new URL('../config.js', import.meta.url), '// Configuração pública do aplicativo.\nwindow.AGRO_CONFIG = ' + JSON.stringify(config, null, 2) + ';\n');
console.log('config.js criado com a configuração pública. Valide o servidor antes de publicar e atualize o cache em sw.js.');
