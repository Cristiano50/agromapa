const {test}=require('node:test');const assert=require('node:assert/strict');
const backup=require('../complete-backup.js');
const stores=['records','outbox','meta','conflicts','blobs','kv'];const context={owner:'alice',project:'https://project.supabase.co'};
function database(snapshot={}){let state=Object.fromEntries(stores.map(s=>[s,new Map(snapshot[s]||[])])),tail=Promise.resolve();
  const db={fail:false,snapshot:async()=>Object.fromEntries(stores.map(s=>[s,structuredClone([...state[s]])])),atomic(names,fn){const p=tail.catch(()=>{}).then(async()=>{const copy=structuredClone(state);const result=await fn(async(s,op,...args)=>{assert.ok(names.includes(s));await new Promise(setImmediate);if(op==='get')return structuredClone(copy[s].get(args[0]));if(op==='getAll')return structuredClone([...copy[s].values()]);if(op==='put')return copy[s].set(args[1],structuredClone(args[0]));if(op==='delete')return copy[s].delete(args[0]);throw Error(op);});if(db.fail){db.fail=false;throw Error('Commit failed');}state=copy;return result;});tail=p;return p;}};return db;}
function fixture(){return {
 records:[['farms:f',{k:'farms',id:'f',rec:{id:'f',name:'Farm',cloud:true,_role:'owner',_members:[{user_id:'other'}]},o:0}],['photos:p',{k:'photos',id:'p',rec:{id:'p',farmId:'f',hasBlob:true},o:0}]],
 outbox:[['tasks:t',{k:'tasks',table:'tasks',id:'t',farm:'f',data:{id:'t',farmId:'f'},deleted:true,seq:987654}]],
 conflicts:[['fin:c',{k:'fin',table:'finance',id:'c',farm:'f',mine:{id:'c',amount:1},mineDeleted:false,server:{data:{id:'c',amount:2},deleted:false},version:8,at:100}]],
 meta:[['v:tasks:t',{version:5}],['v:fin:c',{version:8}],['cursor:f','10'],['legacy-v1:f',{at:100}]],
 blobs:[['photo:p:t',new Blob([Uint8Array.from([0,255,12,23,88])],{type:'image/jpeg'})]],
 kv:[['session',{refresh_token:'SECRET'}],['device','SECRET-DEVICE'],['local',{settings:{base:'sat',session:'SECRET'},schema:4,farmId:'f',alerts:{items:[]},forecast:{},dmSession:null}]]
};}
test('full round trip preserves bytes, pending sequence, tombstones and conflicts without credentials',async()=>{const source=fixture(),envelope=await backup.encode(source,context);assert.equal(envelope.format,'agromapa-complete');assert.ok(!JSON.stringify(envelope).includes('SECRET'));
  const db=database();const result=await backup.restore(db,JSON.parse(JSON.stringify(envelope)),context);assert.equal(result.added,2);assert.equal(result.blobs,1);const out=await db.snapshot();
  assert.deepEqual(out.outbox,source.outbox);assert.deepEqual(out.conflicts,source.conflicts);assert.deepEqual(new Uint8Array(await out.blobs[0][1].arrayBuffer()),new Uint8Array(await source.blobs[0][1].arrayBuffer()));
  assert.equal(new Map(out.meta).has('cursor:f'),false);assert.equal(new Map(out.meta).has('legacy-v1:f'),false);assert.equal(out.records[0][1].rec._role,undefined);assert.equal(out.records[0][1].rec._members,undefined);
});
test('wrong account or project and cloud data in guest backup are rejected before writes',async()=>{const envelope=await backup.encode(fixture(),context);const db=database();
  await assert.rejects(backup.restore(db,envelope,{...context,owner:'bob'}),/outra conta/);await assert.rejects(backup.restore(db,envelope,{...context,project:'https://other.supabase.co'}),/outra conta/);
  await assert.rejects(backup.encode(fixture(),{owner:null,project:null}),/nuvem/);assert.equal((await db.snapshot()).records.length,0);
});
test('restore is idempotent for identical data including blobs and preserves trusted existing role',async()=>{const envelope=await backup.encode(fixture(),context),db=database();await backup.restore(db,envelope,context);
  await db.atomic(stores,async op=>{const f=await op('records','get','farms:f');f.rec._role='viewer';await op('records','put',f,'farms:f');});
  const result=await backup.restore(db,envelope,context);assert.equal(result.added,0);assert.equal(new Map((await db.snapshot()).records).get('farms:f').rec._role,'viewer');
});
test('disjoint seeded farm and its local settings remain intact',async()=>{const seed={records:[['farms:seed',{k:'farms',id:'seed',rec:{id:'seed',name:'Example'},o:0}]],kv:[['local',{schema:4,farmId:'seed',settings:{base:'other'}}]]};
  const db=database(seed);await backup.restore(db,await backup.encode(fixture(),context),context);const out=await db.snapshot();assert.equal(out.records.length,3);assert.equal(out.kv[0][1].farmId,'seed');assert.equal(out.kv[0][1].settings.base,'other');
});
test('differing record, queue or conflict rejects the whole restore',async()=>{for(const store of ['records','outbox','conflicts']){const envelope=await backup.encode(fixture(),context),target=fixture();if(store==='records')target.records[0][1].rec.name='New farm';if(store==='outbox')target.outbox[0][1].seq++;if(store==='conflicts')target.conflicts[0][1].mine.amount=99;
  const db=database(target),before=await db.snapshot();await assert.rejects(backup.restore(db,envelope,context),/cancelada/);assert.deepEqual(await db.snapshot(),before);}
});
test('same-size differing blob is detected byte for byte and transaction rolls back',async()=>{const envelope=await backup.encode(fixture(),context),target=fixture();target.blobs[0][1]=new Blob([Uint8Array.from([0,255,12,23,89])],{type:'image/jpeg'});const db=database(target),before=await db.snapshot();
  await assert.rejects(backup.restore(db,envelope,context),/cancelada/);assert.deepEqual(await db.snapshot(),before);
});
test('pending edit absent from backup cannot be replaced by an older copy',async()=>{const envelope=await backup.encode(fixture(),context),target=fixture();target.outbox.push(['photos:p',{k:'photos',id:'p',table:'photos',farm:'f',seq:999999,data:{id:'p',farmId:'f',obs:'unsent'},deleted:false}]);const db=database(target),before=await db.snapshot();
  await assert.rejects(backup.restore(db,envelope,context),/pendente/);assert.deepEqual(await db.snapshot(),before);
});
test('invalid record shapes, duplicate keys, malformed blobs and injected roles cannot bypass validation',async()=>{const base=await backup.encode(fixture(),context);
  for(const mutate of [e=>e.stores.records.push(e.stores.records[0]),e=>e.stores.records[0][1].rec.name='',e=>e.stores.blobs[0][1].data='!!!',e=>e.stores.outbox[0][1].seq=-1,e=>e.stores.outbox[0][1].farm='other']){const envelope=structuredClone(base);mutate(envelope);await assert.rejects(backup.prepare(envelope,context));}
  const envelope=structuredClone(base);envelope.stores.records[0][1].rec._role='owner';envelope.stores.records[0][1].rec._members=[{user_id:'hacker'}];const p=await backup.prepare(envelope,context);assert.equal(p.groups.records[0][1].rec._role,undefined);
});
test('late commit failure leaves the destination unchanged and retry succeeds',async()=>{const envelope=await backup.encode(fixture(),context),db=database();const before=await db.snapshot();db.fail=true;await assert.rejects(backup.restore(db,envelope,context),/Commit failed/);assert.deepEqual(await db.snapshot(),before);assert.equal((await backup.restore(db,envelope,context)).added,2);
});
test('extra pending tombstone in an otherwise identical farm is never silently merged',async()=>{const envelope=await backup.encode(fixture(),context),target=fixture();target.outbox.push(['tasks:extra',{k:'tasks',id:'extra',table:'tasks',farm:'f',seq:999999,data:{id:'extra',farmId:'f'},deleted:true}]);const db=database(target),before=await db.snapshot();await assert.rejects(backup.restore(db,envelope,context),/pendentes adicionais/);assert.deepEqual(await db.snapshot(),before);});
test('export omits orphan photo bytes and versions but retains queued photo tombstones',async()=>{const source=fixture();source.records=source.records.filter(([k])=>k!=='photos:p');source.meta.push(['v:photos:p',{version:7}]);
  let envelope=await backup.encode(source,context);assert.equal(envelope.stores.blobs.length,0);assert.equal(envelope.stores.meta.some(([k])=>k==='v:photos:p'),false);
  source.outbox.push(['photos:p',{k:'photos',table:'photos',id:'p',farm:'f',data:{id:'p',farmId:'f'},deleted:true,seq:123}]);envelope=await backup.encode(source,context);assert.equal(envelope.stores.blobs.length,1);assert.equal(envelope.stores.meta.some(([k])=>k==='v:photos:p'),true);
});
test('local merge restores disjoint weather, logos and unique alerts while keeping target collisions',async()=>{const source=fixture(),local=new Map(source.kv).get('local');local.settings.logos={f:'data:image/png;base64,YQ==',shared:'data:image/png;base64,Yg=='};local.settings.soilUnit='cmolc';local.forecast={imported:{at:1},shared:{at:1}};local.alerts={items:[{id:'source',title:'Source'},{id:'same',title:'old'},{title:'duplicate'}]};
  const target={kv:[['local',{schema:4,farmId:'seed',settings:{base:'target',logos:{seed:'target-logo',shared:'target'}},forecast:{shared:{at:2}},alerts:{items:[{id:'same',title:'new'},{title:'duplicate'}]}}]],records:[['farms:seed',{k:'farms',id:'seed',rec:{id:'seed',name:'Seed'},o:0}]]};const db=database(target);
  await backup.restore(db,await backup.encode(source,context),context);const merged=new Map((await db.snapshot()).kv).get('local');assert.equal(merged.settings.base,'target');assert.equal(merged.settings.soilUnit,'cmolc');assert.equal(merged.settings.logos.f,'data:image/png;base64,YQ==');assert.equal(merged.settings.logos.shared,'target');assert.deepEqual(merged.forecast,{imported:{at:1},shared:{at:2}});assert.equal(merged.alerts.items.length,3);assert.equal(merged.alerts.items[0].title,'new');
});
