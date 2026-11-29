// Shared Fetch handler: Deno Edge in production, native Node Fetch objects in tests.
const routes={
  'GET /farms':'farms.list','POST /farms':'farms.create','POST /sync':'sync.push','GET /sync':'sync.pull',
  'PUT /profile':'profile.put','POST /invites':'invites.create','POST /invites/accept':'invites.accept',
  'POST /members/role':'members.role','POST /members/remove':'members.remove'
};
const statusFor=code=>code==='42501'?403:code==='28000'||code==='PGRST301'?401:code==='P0002'?404:/^(22|23)/.test(code||'')?400:500;
export function createHandler({supabaseUrl,anonKey,appUrl,allowedOrigins=[],fetchImpl=fetch,timeoutMs=15000}){
  const originSet=new Set(allowedOrigins);if(appUrl) originSet.add(new URL(appUrl).origin);
  async function remote(path,authorization,options={}){
    return fetchImpl(supabaseUrl.replace(/\/$/,'')+path,{...options,headers:{apikey:anonKey,Authorization:authorization,'Content-Type':'application/json'},signal:AbortSignal.timeout(timeoutMs)});
  }
  return async request=>{
    const origin=request.headers.get('Origin');const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Vary':'Origin'};
    if(origin&&originSet.has(origin)) headers['Access-Control-Allow-Origin']=origin;
    const reply=(status,value)=>new Response(JSON.stringify(value),{status,headers});
    if(origin&&!originSet.has(origin)) return reply(403,{error:'Origem não autorizada.'});
    if(request.method==='OPTIONS') return new Response(null,{status:204,headers:{...headers,'Access-Control-Allow-Methods':'GET,POST,PUT,OPTIONS','Access-Control-Allow-Headers':'authorization,apikey,content-type,x-client-info','Access-Control-Max-Age':'600'}});
    if(!supabaseUrl||!anonKey||!appUrl) return reply(503,{error:'Configuração do servidor incompleta.'});
    const authorization=request.headers.get('Authorization')||'';
    if(!/^Bearer \S+$/i.test(authorization)) return reply(401,{error:'Entre na sua conta.'});
    try{
      // Verify remotely; never derive identity or authorization from an unverified JWT payload.
      const identity=await remote('/auth/v1/user',authorization);
      if(!identity.ok) return reply(identity.status>=500?503:401,{error:identity.status>=500?'Autenticação temporariamente indisponível.':'Sessão inválida ou expirada.'});
      const user=await identity.json();if(!user?.id) return reply(401,{error:'Sessão inválida.'});
      const url=new URL(request.url);const path=url.pathname.replace(/^.*\/agromapa-api(?=\/|$)/,'').replace(/\/$/,'')||'/';
      const action=routes[request.method+' '+path];
      if(!action){if(['/tiles/token','/laudo','/import'].includes(path)) return reply(501,{error:'Este serviço adicional ainda não está configurado no servidor.'});return reply(404,{error:'Endpoint não encontrado.'});}
      let payload={};
      if(request.method==='GET') payload=Object.fromEntries(url.searchParams);
      else {
        if(!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) return reply(415,{error:'Envie JSON.'});
        // Bound the actual stream as well as Content-Length; do not trust a client header.
        const reader=request.body?.getReader();let length=0;const chunks=[];
        if(reader) for(;;){const {value,done}=await reader.read();if(done)break;length+=value.length;if(length>2097152){await reader.cancel();return reply(413,{error:'Solicitação grande demais.'});}chunks.push(value);}
        const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
        try{payload=JSON.parse(new TextDecoder().decode(bytes));}catch{return reply(400,{error:'JSON inválido.'});}
        if(!payload||typeof payload!=='object'||Array.isArray(payload)) return reply(400,{error:'Objeto JSON esperado.'});
      }
      const result=await remote('/rest/v1/rpc/agromapa_api',authorization,{method:'POST',body:JSON.stringify({action,payload})});
      const data=await result.json();if(!result.ok){const status=statusFor(data.code);return reply(status,{error:status===500?'Não foi possível concluir a operação.':data.message||'Operação recusada.'});}
      if(action==='invites.create'){
        const link=new URL(appUrl);link.hash='convite='+encodeURIComponent(data.token);
        return reply(200,{link:link.href,whatsapp:'https://wa.me/?text='+encodeURIComponent('Convite para o AgroMapa: '+link.href)});
      }
      return reply(200,data);
    }catch(error){return reply(error?.name==='TimeoutError'||error?.name==='AbortError'?504:503,{error:'Conexão com o servidor indisponível. Tente novamente.'});}
  };
}
