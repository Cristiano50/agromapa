// Copie para config.js e preencha após implantar supabase/. Sem este arquivo o app funciona
// só no aparelho, sem conta nem sincronização.
window.AGRO_CONFIG = {
  supabaseUrl: 'https://SEU-PROJETO.supabase.co',
  // Somente chave pública publishable/anon. Nunca use service_role ou sb_secret aqui.
  supabaseAnonKey: 'CHAVE-PUBLICA-PUBLISHABLE-OU-ANON',
  apiUrl: 'https://SEU-PROJETO.supabase.co/functions/v1/agromapa-api'
};
