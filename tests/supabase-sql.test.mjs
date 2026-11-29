// Real PostgreSQL semantics in WASM, with minimal Supabase Auth/Storage schema stubs.
// Not a replacement for the live Auth/Storage/Edge two-account smoke test.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const modulePath=process.env.PGLITE_MODULE||new URL('../review/sql-validation/package/dist/index.js',import.meta.url).href;
let PGlite;try{({PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite'));}catch{try{({PGlite}=await import(modulePath));}catch{}}
let db;const A='10000000-0000-4000-8000-000000000001',B='10000000-0000-4000-8000-000000000002';
const F='20000000-0000-4000-8000-000000000001',G='20000000-0000-4000-8000-000000000002',R='30000000-0000-4000-8000-000000000001';
before(async()=>{if(!PGlite)return;db=new PGlite();await db.exec(`
create role anon; create role authenticated;
create schema auth;create table auth.users(id uuid primary key,email text);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;
create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid default gen_random_uuid() primary key,bucket_id text,name text);alter table storage.objects enable row level security;
grant usage on schema storage to authenticated;grant select,insert,update,delete on storage.objects to authenticated;
insert into auth.users values('${A}','a@example.test'),('${B}','b@example.test');
`);await db.exec(await readFile(new URL('../supabase/migrations/202611080001_agromapa.sql',import.meta.url),'utf8'));});
after(async()=>{await db?.close();});
async function as(user,fn){await db.exec('begin');try{await db.query("select set_config('request.jwt.claim.sub',$1,true)",[user]);await db.exec('set local role authenticated');const value=await fn();await db.exec('commit');return value;}catch(e){await db.exec('rollback');throw e;}}
const rpc=(action,payload)=>db.query('select public.agromapa_api($1,$2::jsonb) result',[action,JSON.stringify(payload)]).then(r=>r.rows[0].result);
const run=(name,fn)=>test(name,{skip:PGlite?false:'Instale @electric-sql/pglite para executar a validação SQL.'},fn);
const change=(data,base=null,deleted=false)=>({table:'areas',id:R,data,base_version:base,deleted});
run('migration applies and each owner sees only their farm through RPC and direct RLS',async()=>{
  await as(A,()=>rpc('farms.create',{id:F,name:'A',data:{id:F,name:'A'}}));await as(B,()=>rpc('farms.create',{id:G,name:'B',data:{id:G,name:'B'}}));
  const farms=await as(A,()=>rpc('farms.list',{}));assert.deepEqual(farms.map(f=>f.id),[F]);
  const rows=await as(B,()=>db.query('select id from public.agromapa_farms'));assert.deepEqual(rows.rows.map(r=>r.id),[G]);
  await assert.rejects(as(B,()=>rpc('sync.pull',{farm_id:F})),e=>e.code==='42501');
  await assert.rejects(as(B,()=>rpc('sync.push',{farm_id:F,changes:[]})),e=>e.code==='42501');
});
run('RPC requires auth and tables cannot bypass protected mutations',async()=>{
  await assert.rejects(as('',()=>rpc('farms.list',{})),e=>e.code==='28000');
  await assert.rejects(as(A,()=>db.query('update public.agromapa_farms set name=$1 where id=$2',['hijack',F])),e=>e.code==='42501');
});
run('sync exact retry is idempotent, stale updates conflict and tombstones advance cursor',async()=>{
  const first=await as(A,()=>rpc('sync.push',{farm_id:F,changes:[change({name:'First'})]}));assert.equal(first.results[0].version,1);
  const retry=await as(A,()=>rpc('sync.push',{farm_id:F,changes:[change({name:'First'})]}));assert.equal(retry.results[0].version,1);
  const initial=await as(A,()=>rpc('sync.pull',{farm_id:F}));assert.equal(typeof initial.cursor,'string');assert.equal(initial.changes.length,1);
  const updated=await as(A,()=>rpc('sync.push',{farm_id:F,changes:[change({name:'New'},1)]}));assert.equal(updated.results[0].version,2);
  const stale=await as(A,()=>rpc('sync.push',{farm_id:F,changes:[change({name:'Stale'},1)]}));assert.equal(stale.results[0].status,'conflict');assert.equal(stale.results[0].server.data.name,'New');
  await as(A,()=>rpc('sync.push',{farm_id:F,changes:[change({name:'New'},2,true)]}));
  const delta=await as(A,()=>rpc('sync.pull',{farm_id:F,since:initial.cursor}));assert.equal(delta.changes[0].deleted,true);assert.equal(delta.changes[0].version,3);
});
run('foreign farm IDs inside payload are rejected and batch rollback prevents partial writes',async()=>{
  await assert.rejects(as(A,()=>rpc('sync.push',{farm_id:F,changes:[change({name:'undeleted'},3),change({farmId:G},3)]})),e=>e.code==='22023');
  const pull=await as(A,()=>rpc('sync.pull',{farm_id:F}));assert.equal(pull.changes[0].version,3);assert.equal(pull.changes[0].deleted,true);
});
run('invitation is single-use, retries work for recipient, viewer cannot write or read finance',async()=>{
  await as(A,()=>rpc('sync.push',{farm_id:F,changes:[{table:'finance',id:R,data:{amount:123},base_version:null,deleted:false}]}));
  const invitation=await as(A,()=>rpc('invites.create',{farm_id:F,role:'viewer'}));
  const accepted=await as(B,()=>rpc('invites.accept',{token:invitation.token}));assert.equal(accepted.role,'viewer');
  assert.equal((await as(B,()=>rpc('invites.accept',{token:invitation.token}))).role,'viewer');
  await assert.rejects(as(A,()=>rpc('invites.accept',{token:invitation.token})),e=>e.code==='22023');
  const pull=await as(B,()=>rpc('sync.pull',{farm_id:F}));assert.ok(pull.changes.every(c=>c.table!=='finance'));
  const direct=await as(B,()=>db.query("select * from public.agromapa_records where kind='finance'"));assert.equal(direct.rows.length,0);
  const denied=await as(B,()=>rpc('sync.push',{farm_id:F,changes:[change({name:'Denied'},3)]}));assert.equal(denied.results[0].status,'denied');
  await assert.rejects(as(B,()=>rpc('members.role',{farm_id:F,user_id:A,role:'viewer'})),e=>e.code==='42501');
});
run('storage policies isolate property photos and revoked members lose server access',async()=>{
  const path=F+'/photos/'+R+'_t.jpg';await as(A,()=>db.query('insert into storage.objects(bucket_id,name) values($1,$2)',['farm-files',path]));
  assert.equal((await as(B,()=>db.query('select * from storage.objects'))).rows.length,1);
  await assert.rejects(as(B,()=>db.query('insert into storage.objects(bucket_id,name) values($1,$2)',['farm-files',F+'/photos/'+R+'.jpg'])),e=>e.code==='42501');
  await as(A,()=>rpc('members.remove',{farm_id:F,user_id:B}));assert.equal((await as(B,()=>db.query('select * from storage.objects'))).rows.length,0);
  await assert.rejects(as(B,()=>rpc('sync.pull',{farm_id:F})),e=>e.code==='42501');
});
run('cursor pagination keeps batches bounded without losing records',async()=>{
  const make=i=>({table:'tasks',id:`40000000-0000-4000-8000-${String(i).padStart(12,'0')}`,data:{name:'Task '+i},base_version:null});
  const before=await as(A,()=>rpc('sync.pull',{farm_id:F}));await as(A,()=>rpc('sync.push',{farm_id:F,changes:Array.from({length:200},(_,i)=>make(i))}));await as(A,()=>rpc('sync.push',{farm_id:F,changes:[make(200)]}));
  const first=await as(A,()=>rpc('sync.pull',{farm_id:F,since:before.cursor}));assert.equal(first.changes.length,200);assert.equal(first.more,true);
  const last=await as(A,()=>rpc('sync.pull',{farm_id:F,since:first.cursor}));assert.equal(last.changes.length,1);assert.equal(last.more,false);
});

run('administrators manage members and data; managers and viewers cannot; the owner cannot be changed',async()=>{
  const C='10000000-0000-4000-8000-000000000003',D='10000000-0000-4000-8000-000000000004',H='20000000-0000-4000-8000-000000000009',X='30000000-0000-4000-8000-000000000009';
  await db.query('insert into auth.users values($1,$2),($3,$4)',[C,'c@example.test',D,'d@example.test']);
  await as(A,()=>rpc('farms.create',{id:H,name:'Shared',data:{id:H,name:'Shared'}}));
  const adminInvite=await as(A,()=>rpc('invites.create',{farm_id:H,role:'admin'}));
  assert.equal((await as(C,()=>rpc('invites.accept',{token:adminInvite.token}))).role,'admin');
  // administrator: all data including finance and the property record
  const pushed=await as(C,()=>rpc('sync.push',{farm_id:H,changes:[{table:'finance',id:X,data:{amount:10},base_version:null,deleted:false}]}));assert.equal(pushed.results[0].status,'ok');
  assert.equal((await as(C,()=>rpc('sync.pull',{farm_id:H}))).changes.length,1);
  // administrator invites another member and sets what that member may change
  const viewerInvite=await as(C,()=>rpc('invites.create',{farm_id:H,role:'viewer'}));
  assert.equal((await as(D,()=>rpc('invites.accept',{token:viewerInvite.token}))).role,'viewer');
  assert.equal((await as(D,()=>rpc('sync.push',{farm_id:H,changes:[{table:'tasks',id:R,data:{title:'x'},base_version:null,deleted:false}]}))).results[0].status,'denied');
  await as(C,()=>rpc('members.role',{farm_id:H,user_id:D,role:'manager'}));
  assert.equal((await as(D,()=>rpc('sync.push',{farm_id:H,changes:[{table:'tasks',id:R,data:{title:'x'},base_version:null,deleted:false}]}))).results[0].status,'ok');
  // a manager is not an administrator
  await assert.rejects(as(D,()=>rpc('members.role',{farm_id:H,user_id:C,role:'viewer'})),e=>e.code==='42501');
  await assert.rejects(as(D,()=>rpc('members.remove',{farm_id:H,user_id:C})),e=>e.code==='42501');
  await assert.rejects(as(D,()=>rpc('invites.create',{farm_id:H,role:'admin'})),e=>e.code==='42501');
  await assert.rejects(as(D,()=>rpc('invites.create',{farm_id:H,role:'manager'})),e=>e.code==='42501');
  // nobody changes or removes the owner; an administrator can add a second administrator and remove members
  await assert.rejects(as(C,()=>rpc('members.role',{farm_id:H,user_id:A,role:'viewer'})),e=>e.code==='22023');
  await assert.rejects(as(C,()=>rpc('members.remove',{farm_id:H,user_id:A})),e=>e.code==='22023');
  await as(C,()=>rpc('members.role',{farm_id:H,user_id:D,role:'admin'}));
  const members=(await as(A,()=>rpc('sync.pull',{farm_id:H}))).members.map(m=>m.role).sort();assert.deepEqual(members,['admin','admin','owner']);
  await as(C,()=>rpc('members.remove',{farm_id:H,user_id:D}));
  await assert.rejects(as(D,()=>rpc('sync.pull',{farm_id:H})),e=>e.code==='42501');
  // an invitation created by an administrator who was later demoted no longer grants administrator access
  const stale=await as(C,()=>rpc('invites.create',{farm_id:H,role:'admin'}));await as(A,()=>rpc('members.role',{farm_id:H,user_id:C,role:'manager'}));
  await assert.rejects(as(D,()=>rpc('invites.accept',{token:stale.token})),e=>e.code==='22023');
});
