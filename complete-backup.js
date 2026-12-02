/* Full local backups. No credentials or tiles; restoration never overwrites data. */
(function(root){
  'use strict';
  const STORES=['records','outbox','meta','conflicts','blobs','kv'];
  const TABLES={farms:'farm',areas:'areas',ops:'ops',stock:'stock',moves:'stock_moves',samples:'samples',photos:'photos',mip:'mip',mipPoints:'mip_points',lots:'lots',weighs:'weighs',rotations:'rotations',health:'health',fin:'finance',tasks:'tasks',rain:'rain',clots:'stock'};
  const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
  const fail=m=>{throw new Error(m);};
  const validId=v=>typeof v==='string'&&v.length>0&&v.length<=200;
  function identity({owner,project}={}){
    if(owner!==null&&!validId(owner)) fail('Informe a conta ou o espaço local do backup.');
    if(project==null||project===''){if(owner!==null) fail('Projeto obrigatório para backup de conta.');return {owner,project:null};}
    let u;try{u=new URL(project);}catch{fail('URL de projeto inválida.');}
    if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.search||u.hash) fail('URL de projeto inválida.');
    return {owner,project:u.origin+u.pathname.replace(/\/+$/,'')};
  }
  function inspect(v,depth=0){
    if(depth>50) fail('Estrutura de backup muito profunda.');
    if(typeof v==='number'&&!Number.isFinite(v)) fail('Número inválido no backup.');
    if(v&&typeof v==='object'){
      if(v instanceof Blob)return;
      if(!Array.isArray(v)&&Object.getPrototypeOf(v)!==Object.prototype&&Object.getPrototypeOf(v)!==null) fail('Objeto não suportado no backup.');
      for(const [k,x]of Object.entries(v)){if(['__proto__','prototype','constructor'].includes(k)) fail('Campo não permitido no backup.');inspect(x,depth+1);}
    }else if(v!==null&&!['string','boolean','number'].includes(typeof v)) fail('Valor não suportado no backup.');
  }
  function canonical(v){if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';if(object(v))return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';return JSON.stringify(v);}
  function cleanRecord(rec){const copy=structuredClone(rec);for(const key of ['_role','_members','_bSeeded'])delete copy[key];return copy;}
  function cleanValue(store,value){const v=structuredClone(value);if(store==='records'&&v?.k==='farms')v.rec=cleanRecord(v.rec);if(store==='outbox'&&v?.k==='farms')v.data=cleanRecord(v.data);if(store==='conflicts'&&v?.k==='farms'){v.mine=cleanRecord(v.mine);if(v.server?.data)v.server.data=cleanRecord(v.server.data);}
    if(store==='kv'&&object(v)){for(const k of Object.keys(v))if(!['settings','alerts','forecast','dmSession','farmId','schema'].includes(k))delete v[k];
      if(object(v.settings))for(const k of Object.keys(v.settings))if(!['base','tab','theme','soilUnit','finSeason','instHide','lastBackup','layers','logos','colArea','colTeam','rainPoint'].includes(k))delete v.settings[k];}
    return store==='blobs'?v:JSON.parse(JSON.stringify(v,(k,x)=>{if(typeof x==='number'&&!Number.isFinite(x))fail('Número inválido no backup.');return x;}));}
  function pairs(input,store){const rows=input instanceof Map?[...input]:input||[];if(!Array.isArray(rows)||rows.length>100000)fail('Lista inválida: '+store);
    const keys=new Set();return rows.map(p=>{if(!Array.isArray(p)||p.length!==2||!validId(p[0])||keys.has(p[0]))fail('Chave inválida ou repetida: '+store);keys.add(p[0]);return p;});}
  async function toBase64(blob){const bytes=new Uint8Array(await blob.arrayBuffer());let text='';for(let i=0;i<bytes.length;i+=32768)text+=String.fromCharCode(...bytes.subarray(i,i+32768));return btoa(text);}
  function decodeBlob(v){if(!object(v)||v.encoding!=='base64'||typeof v.data!=='string'||v.data.length>44739244||!/^image\/(jpeg|png|webp)$/.test(v.type)||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(v.data))fail('Foto inválida no backup.');
    const text=atob(v.data);if(btoa(text)!==v.data)fail('Codificação de foto inválida.');return new Blob([Uint8Array.from(text,c=>c.charCodeAt(0))],{type:v.type});}
  function shape(k,r,deleted=false){if(!object(r)||!validId(r.id))fail('Registro inválido: '+k);if(deleted)return;
    const point=p=>object(p)&&Number.isFinite(p.lat)&&Math.abs(p.lat)<=90&&Number.isFinite(p.lng)&&Math.abs(p.lng)<=180;
    const polygon=p=>Array.isArray(p)&&p.length>=3&&p.length<=100000&&p.every(point);
    if(['farms','areas'].includes(k)&&(typeof r.name!=='string'||!r.name.trim()))fail('Nome ausente: '+k);
    if(k==='areas'&&!polygon(r.pts))fail('Coordenadas de talhão inválidas.');
    if(k==='farms'&&r.boundary!=null&&(!object(r.boundary)||!polygon(r.boundary.pts)))fail('Divisa inválida.');
    if(k==='ops'&&(!Array.isArray(r.inputs)||!r.inputs.every(object)))fail('Insumos inválidos.');
    for(const field of ['sources','entries','payments'])if(r[field]!=null&&(!Array.isArray(r[field])||!r[field].every(object)))fail('Lista inválida: '+field);
    if(r.farmId!=null&&!validId(r.farmId))fail('Propriedade inválida.');
  }
  async function encode(snapshot,context){const id=identity(context),stores={};let total=0;
    const references=new Set(),farmReferences=new Set();
    for(const s of ['records','outbox','conflicts'])for(const [key,row]of pairs(snapshot[s],s)){references.add(key);if(row?.k==='farms')farmReferences.add(row.id);if(row?.farm)farmReferences.add(row.farm);if(row?.rec?.farmId)farmReferences.add(row.rec.farmId);}
    for(const store of STORES){stores[store]=[];for(const [key,value]of pairs(snapshot[store],store)){
      if(store==='kv'&&key!=='local')continue;
      if(store==='meta'&&!key.startsWith('v:')&&!key.startsWith('cursor:'))continue;
      if(store==='meta'&&key.startsWith('v:')&&!references.has(key.slice(2)))continue;
      if(store==='meta'&&key.startsWith('cursor:')&&!farmReferences.has(key.slice(7)))continue;
      if(store==='blobs'){const match=/^photo:(.+):(t|f)$/.exec(key);if(!match||!references.has('photos:'+match[1]))continue;}
      if(store==='blobs'){if(!(value instanceof Blob)||value.size>33554432)fail('Foto inválida ou grande demais.');total+=value.size;if(total>268435456)fail('Fotos excedem o limite do backup.');stores[store].push([key,{encoding:'base64',type:value.type,data:await toBase64(value)}]);}
      else stores[store].push([key,cleanValue(store,value)]);
    }}
    const result={format:'agromapa-complete',version:1,...id,createdAt:new Date().toISOString(),stores};await prepare(result,context);return result;
  }
  async function prepare(envelope,context){const expected=identity(context);
    if(!object(envelope)||envelope.format!=='agromapa-complete'||envelope.version!==1||!object(envelope.stores))fail('Formato de backup integral inválido.');
    const actual=identity({owner:envelope.owner,project:envelope.project});if(actual.owner!==expected.owner||actual.project!==expected.project)fail('Este backup pertence a outra conta ou projeto.');
    inspect(envelope);if(Object.keys(envelope.stores).some(k=>!STORES.includes(k)))fail('Armazenamento não permitido no backup.');
    const groups={};for(const s of STORES)groups[s]=pairs(envelope.stores[s],s).map(([k,v])=>[k,cleanValue(s,v)]);
    if(groups.kv.some(([k])=>k!=='local'))fail('Credenciais ou preferências não permitidas no backup.');
    const farms=new Set(),entities=new Map(),ownership=new Map();let total=0;
    for(const [key,row]of groups.records){if(!object(row)||!Object.hasOwn(TABLES,row.k)||key!==row.k+':'+row.id||row.rec?.id!==row.id||!Number.isSafeInteger(row.o)||row.o<0)fail('Registro de armazenamento inválido.');shape(row.k,row.rec);entities.set(key,row);if(row.k==='farms')farms.add(row.id);}
    for(const s of ['outbox','conflicts'])for(const [key,row]of groups[s]){
      if(!object(row)||!Object.hasOwn(TABLES,row.k)||key!==row.k+':'+row.id||row.table!==TABLES[row.k]||!validId(row.farm)||!validId(row.id))fail('Fila de sincronização inválida.');
      if(s==='outbox'){if(!Number.isSafeInteger(row.seq)||row.seq<0||typeof row.deleted!=='boolean'||!object(row.data)||(row.data.id!=null&&row.data.id!==row.id))fail('Sequência inválida.');shape(row.k,{...row.data,id:row.id},row.deleted);}
      else {if(!Number.isSafeInteger(row.version)||row.version<0||typeof row.mineDeleted!=='boolean'||!object(row.mine)||!object(row.server)||!object(row.server.data)||typeof row.server.deleted!=='boolean')fail('Conflito inválido.');shape(row.k,{...row.mine,id:row.id},row.mineDeleted);shape(row.k,{...row.server.data,id:row.id},row.server.deleted);}
      if(row.k==='farms')farms.add(row.id);ownership.set(key,row.farm);
      for(const data of [row.data,row.mine,row.server?.data])if(data?.farmId&&data.farmId!==row.farm)fail('Fila aponta para outra propriedade.');
      if(row.k==='farms'&&row.farm!==row.id)fail('Propriedade da fila inválida.');
    }
    function farmFor(key,seen=new Set()){
      if(seen.has(key))fail('Referência circular no backup.');seen.add(key);const row=entities.get(key);if(!row)return ownership.get(key);
      const candidates=new Set([ownership.get(key),row.k==='farms'?row.id:row.rec.farmId].filter(Boolean));
      for(const [f,k]of [['areaId','areas'],['lotId','lots'],['itemId','stock']])if(row.rec[f]&&entities.has(k+':'+row.rec[f]))candidates.add(farmFor(k+':'+row.rec[f],new Set(seen)));
      candidates.delete(undefined);if(candidates.size!==1)fail('Propriedade ausente ou contraditória: '+key);return [...candidates][0];
    }
    for(const key of new Set([...entities.keys(),...ownership.keys()])){const farm=farmFor(key);if(!farms.has(farm))fail('Propriedade referenciada não consta no backup.');ownership.set(key,farm);}
    if(expected.owner===null&&(groups.outbox.length||groups.conflicts.length||groups.records.some(([,r])=>r.k==='farms'&&r.rec.cloud)))fail('Dados de nuvem exigem backup da conta correta.');
    for(const [key,v]of groups.meta){if(key.startsWith('cursor:')){if(!farms.has(key.slice(7))||typeof v!=='string')fail('Cursor inválido.');continue;}
      if(!key.startsWith('v:')||!ownership.has(key.slice(2))||!object(v)||!Number.isSafeInteger(v.version)||v.version<0)fail('Metadados inválidos.');}
    groups.meta=groups.meta.filter(([key])=>!key.startsWith('cursor:'));
    groups.blobs=groups.blobs.map(([key,value])=>{const match=/^photo:(.+):(t|f)$/.exec(key);if(!match||!ownership.has('photos:'+match[1]))fail('Foto sem registro associado.');const blob=decodeBlob(value);total+=blob.size;if(total>268435456)fail('Fotos excedem o limite do backup.');return [key,blob];});
    for(const [,v]of groups.kv){if(!object(v)||!object(v.settings)||v.schema!==4||(v.farmId!=null&&!farms.has(v.farmId)))fail('Estado local inválido.');
      if(v.settings.logos!=null&&(!object(v.settings.logos)||Object.values(v.settings.logos).some(x=>typeof x!=='string'||!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]*={0,2}$/.test(x))))fail('Logo inválida no backup.');
      if(v.alerts!=null&&(!object(v.alerts)||!Array.isArray(v.alerts.items)||!v.alerts.items.every(object)))fail('Alertas inválidos no backup.');
      if(v.forecast!=null&&!object(v.forecast))fail('Previsões inválidas no backup.');
      if(Object.keys(v).some(k=>!['settings','alerts','forecast','dmSession','farmId','schema'].includes(k)))fail('Campo de estado local não permitido.');}
    return {groups,farmIds:[...farms],ownership};
  }
  // Blob reads are asynchronous. Keep native IndexedDB transactions alive with real
  // requests until byte comparison completes, so concurrent writers cannot slip in.
  async function live(op,work){let done=false;const task=work.finally(()=>{done=true;});const pump=(async()=>{while(!done)await op('kv','get','local');})();try{return await task;}finally{done=true;await pump;}}
  async function sameBlob(a,b){if(!(a instanceof Blob)||a.type!==b.type||a.size!==b.size)return false;const [x,y]=await Promise.all([a.arrayBuffer(),b.arrayBuffer()]);const u=new Uint8Array(x),v=new Uint8Array(y);return u.every((n,i)=>n===v[i]);}
  function mergeLocal(existing,incoming){
    const target=structuredClone(existing),source=structuredClone(incoming);
    const fill=(a,b)=>{const out={...b,...a};for(const key of Object.keys(b))if(object(a?.[key])&&object(b[key]))out[key]=fill(a[key],b[key]);return out;};
    const result={...source,...target,settings:fill(target.settings||{},source.settings||{}),forecast:{...(source.forecast||{}),...(target.forecast||{})}};
    const alerts={...(source.alerts||{}),...(target.alerts||{})},seen=new Set();alerts.items=[];
    for(const item of [...(target.alerts?.items||[]),...(source.alerts?.items||[])]){const key=item?.id?'id:'+item.id:canonical(item);if(!seen.has(key)){seen.add(key);alerts.items.push(item);}}
    result.alerts=alerts;if(target.dmSession==null)result.dmSession=source.dmSession??null;
    return result;
  }
  async function restore(db,envelope,context){const plan=await prepare(envelope,context);
    return db.atomic(STORES,async op=>{
      const additions=[];let localMerge=null;const read=async(s,k)=>op(s,'get',k);
      for(const store of STORES)for(const [key,value]of plan.groups[store]){
        const existing=await read(store,key);if(existing===undefined){additions.push([store,key,value]);continue;}
        if(store==='kv'){localMerge=mergeLocal(existing,value);continue;} // Keep target choices, recover source-only maps, logos, weather and alerts.
        const identical=store==='blobs'?await live(op,sameBlob(existing,value)):canonical(cleanValue(store,existing))===canonical(value);
        if(!identical)fail('Restauração cancelada: há dados diferentes no aparelho ('+store+'/'+key+'). Nada foi sobrescrito.');
      }
      // An absent incoming queue is not permission to overwrite another pending edit.
      for(const key of plan.ownership.keys())for(const store of ['outbox','conflicts','records']){
        const existing=await read(store,key);if(existing!==undefined&&!plan.groups[store].some(([k])=>k===key))fail('Restauração cancelada: estado mais recente ou pendente no aparelho ('+key+').');
      }
      // For a farm already on this device, require the complete same entity set rather
      // than adding stale records that the destination may already have deleted.
      const existingRows=await op('records','getAll');
      const destinationFarms=new Set(existingRows.map(r=>r.k==='farms'?r.id:r.rec?.farmId).filter(Boolean));
      for(const s of ['outbox','conflicts'])for(const row of await op(s,'getAll'))if(row.farm){destinationFarms.add(row.farm);if(plan.farmIds.includes(row.farm)&&!plan.groups[s].some(([k])=>k===row.k+':'+row.id))fail('Restauração cancelada: há alterações pendentes adicionais nesta propriedade.');}
      for(const key of plan.ownership.keys())if(await read('meta','v:'+key)!==undefined&&!plan.groups.meta.some(([k])=>k==='v:'+key))fail('Restauração cancelada: há versões mais recentes nesta propriedade.');
      for(const [store,key]of additions){const farm=store==='meta'?plan.ownership.get(key.slice(2)):plan.ownership.get(key);if(['records','outbox','conflicts','meta'].includes(store)&&destinationFarms.has(farm))fail('Restauração cancelada: a propriedade existente não é idêntica ao backup.');}
      for(const row of existingRows){const farm=row.k==='farms'?row.id:row.rec?.farmId;if(plan.farmIds.includes(farm)&&!plan.groups.records.some(([k])=>k===row.k+':'+row.id))fail('Restauração cancelada: a propriedade já possui outros registros neste aparelho.');}
      for(const [store,key,value]of additions)await op(store,'put',value,key);
      if(localMerge)await op('kv','put',localMerge,'local');
      for(const id of plan.farmIds)await op('meta','delete','cursor:'+id);
      return {added:additions.filter(([s])=>s==='records').length,blobs:additions.filter(([s])=>s==='blobs').length,farms:plan.farmIds.length,localMerged:!!localMerge};
    });
  }
  const api={encode,prepare,validate:prepare,restore};if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.AgroCompleteBackup=api;
})(globalThis);
