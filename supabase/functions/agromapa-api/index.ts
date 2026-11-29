import {createHandler} from './handler.mjs';

Deno.serve(createHandler({
  supabaseUrl:Deno.env.get('SUPABASE_URL'),
  anonKey:Deno.env.get('SUPABASE_ANON_KEY'),
  appUrl:Deno.env.get('AGROMAPA_APP_URL'),
  allowedOrigins:(Deno.env.get('AGROMAPA_ALLOWED_ORIGINS')||'').split(',').map(s=>s.trim()).filter(Boolean)
}));
