import {createHandler} from './handler.mjs';

Deno.serve(createHandler({
  supabaseUrl:Deno.env.get('SUPABASE_URL'),
  anonKey:Deno.env.get('SUPABASE_ANON_KEY'),
  // Deployed without a secrets tool: default to the published app URL when the env var is absent.
  appUrl:Deno.env.get('AGROMAPA_APP_URL')||'https://cristiano50.github.io/agromapa/',
  allowedOrigins:(Deno.env.get('AGROMAPA_ALLOWED_ORIGINS')||'').split(',').map(s=>s.trim()).filter(Boolean)
}));
