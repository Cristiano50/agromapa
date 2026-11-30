-- AgroMapa cloud core. Apply to a dedicated Supabase project with Auth enabled.
-- Every mutation runs through one caller-authenticated RPC. No service key is required.
-- Roles: owner (creator) and admin manage members and all data; manager edits all data and invites agronomist/viewer;
-- agronomist edits field data without finance; viewer reads without finance.
begin;
create schema if not exists agro_private;
revoke all on schema agro_private from public, anon;
grant usage on schema agro_private to authenticated;

create table public.agromapa_farms (
  id uuid primary key, owner_id uuid not null references auth.users(id), name text not null check(length(name) between 1 and 200),
  data jsonb not null default '{}' check(jsonb_typeof(data)='object'),
  version bigint not null default 1 check(version between 1 and 9007199254740991),
  revision bigint not null default 1 check(revision between 1 and 9007199254740991), created_at timestamptz not null default now()
);
create table public.agromapa_members (
  farm_id uuid references public.agromapa_farms(id) on delete cascade, user_id uuid references auth.users(id) on delete cascade,
  role text not null check(role in ('owner','admin','manager','agronomist','viewer')), primary key(farm_id,user_id)
);
create index agromapa_members_user on public.agromapa_members(user_id,farm_id);
create table public.agromapa_records (
  farm_id uuid references public.agromapa_farms(id) on delete cascade,
  kind text not null check(kind in ('areas','ops','stock','stock_moves','samples','photos','mip','mip_points','lots','weighs','rotations','health','finance','tasks','rain')),
  id uuid not null, data jsonb not null check(jsonb_typeof(data)='object'), deleted boolean not null default false,
  version bigint not null check(version between 1 and 9007199254740991), revision bigint not null,
  primary key(farm_id,kind,id)
);
create index agromapa_records_cursor on public.agromapa_records(farm_id,revision);
create table public.agromapa_profiles (user_id uuid primary key references auth.users(id) on delete cascade,name text not null check(length(name) between 1 and 120));
create table agro_private.invites (
  token_hash text primary key, farm_id uuid not null references public.agromapa_farms(id) on delete cascade,
  role text not null check(role in ('admin','manager','agronomist','viewer')), created_by uuid not null references auth.users(id),
  expires_at timestamptz not null default now()+interval '7 days', used_by uuid references auth.users(id), used_at timestamptz
);
alter table public.agromapa_farms enable row level security;
alter table public.agromapa_members enable row level security;
alter table public.agromapa_records enable row level security;
alter table public.agromapa_profiles enable row level security;
alter table agro_private.invites enable row level security;
revoke all on public.agromapa_farms,public.agromapa_members,public.agromapa_records,public.agromapa_profiles,agro_private.invites from anon,authenticated;
grant select on public.agromapa_farms,public.agromapa_members,public.agromapa_records,public.agromapa_profiles to authenticated;

create function agro_private.farm_role(fid uuid) returns text language sql stable security definer set search_path='' as $$
  select role from public.agromapa_members where farm_id=fid and user_id=auth.uid()
$$;
revoke all on function agro_private.farm_role(uuid) from public,anon;
grant execute on function agro_private.farm_role(uuid) to authenticated;
create policy farm_read on public.agromapa_farms for select to authenticated using(agro_private.farm_role(id) is not null);
create policy member_read on public.agromapa_members for select to authenticated using(agro_private.farm_role(farm_id) is not null);
create policy record_read on public.agromapa_records for select to authenticated using(
  agro_private.farm_role(farm_id) is not null and (kind<>'finance' or agro_private.farm_role(farm_id) in ('owner','admin','manager'))
);
create policy profile_self on public.agromapa_profiles for select to authenticated using(user_id=auth.uid());

create function public.agromapa_api(action text,payload jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  uid uuid:=auth.uid(); fid uuid; rid uuid; target uuid; role_name text; requested_role text;
  f public.agromapa_farms%rowtype; row_data public.agromapa_records%rowtype; inv agro_private.invites%rowtype;
  change jsonb; data_value jsonb; results jsonb:='[]'; output jsonb; members jsonb; changes jsonb;
  kind_name text; deleted_value boolean; base bigint; next_version bigint; cursor_value bigint:=0; ceiling bigint; last_revision bigint; has_more boolean;
  token text; hash_value text; record_exists boolean; authorized boolean; count_rows integer;
begin
  if uid is null then raise exception 'Authentication required' using errcode='28000'; end if;
  if jsonb_typeof(payload)<>'object' or octet_length(payload::text)>2097152 then raise exception 'Invalid payload' using errcode='22023'; end if;
  if action='farms.list' then
    return coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'name',x.name,'role',m.role) order by x.created_at,x.id)
      from public.agromapa_farms x join public.agromapa_members m on m.farm_id=x.id where m.user_id=uid),'[]');
  elsif action='profile.put' then
    if length(btrim(coalesce(payload->>'name',''))) not between 1 and 120 then raise exception 'Invalid name' using errcode='22023'; end if;
    insert into public.agromapa_profiles(user_id,name) values(uid,btrim(payload->>'name')) on conflict(user_id) do update set name=excluded.name;
    return '{"ok":true}';
  elsif action='invites.accept' then
    token:=payload->>'token'; if token is null or length(token)>200 then raise exception 'Invalid invite' using errcode='22023'; end if;
    hash_value:=encode(sha256(convert_to(token,'UTF8')),'hex');
    -- Lock farm before invite, matching every other membership mutation lock order.
    select farm_id into fid from agro_private.invites where token_hash=hash_value;
    if fid is null then raise exception 'Invite not found' using errcode='P0002'; end if;
    perform 1 from public.agromapa_farms where id=fid for update;
    select * into inv from agro_private.invites where token_hash=hash_value for update;
    if inv.used_by=uid and exists(select 1 from public.agromapa_members where farm_id=fid and user_id=uid) then
      return (select jsonb_build_object('farm_id',fid,'name',x.name,'role',m.role) from public.agromapa_farms x join public.agromapa_members m on m.farm_id=x.id where x.id=fid and m.user_id=uid);
    end if;
    if inv.used_at is not null or inv.expires_at<now() then raise exception 'Invite expired or already used' using errcode='22023'; end if;
    -- A removed/demoted inviter cannot grant new access using an old link.
    select role into role_name from public.agromapa_members where farm_id=fid and user_id=inv.created_by;
    if role_name is null or role_name not in ('owner','admin','manager') or (inv.role in ('admin','manager') and role_name not in ('owner','admin')) then raise exception 'Invite revoked' using errcode='22023'; end if;
    insert into public.agromapa_members(farm_id,user_id,role) values(fid,uid,inv.role) on conflict do nothing;
    update agro_private.invites set used_by=uid,used_at=now() where token_hash=hash_value;
    return (select jsonb_build_object('farm_id',fid,'name',x.name,'role',m.role) from public.agromapa_farms x join public.agromapa_members m on m.farm_id=x.id where x.id=fid and m.user_id=uid);
  elsif action='farms.create' then
    fid:=(payload->>'id')::uuid;
    if fid is null or length(btrim(coalesce(payload->>'name',''))) not between 1 and 200 or jsonb_typeof(payload->'data') is distinct from 'object' then raise exception 'Invalid farm' using errcode='22023'; end if;
    data_value:=(payload->'data')-array['cloud','_members','_role','_bSeeded'];
    insert into public.agromapa_farms(id,owner_id,name,data) values(fid,uid,btrim(payload->>'name'),data_value) on conflict(id) do nothing;
    select * into f from public.agromapa_farms where id=fid for update;
    if f.owner_id<>uid then raise exception 'Farm not accessible' using errcode='42501'; end if;
    insert into public.agromapa_members(farm_id,user_id,role) values(fid,uid,'owner') on conflict do nothing;
    return jsonb_build_object('id',fid,'name',f.name,'version',f.version);
  end if;

  fid:=(payload->>'farm_id')::uuid;
  if fid is null then raise exception 'farm_id required' using errcode='22023'; end if;
  -- All writers for one farm acquire this lock. Revision assignment and commit order agree.
  if action='sync.pull' then select * into f from public.agromapa_farms where id=fid;
  else select * into f from public.agromapa_farms where id=fid for update; end if;
  role_name:=agro_private.farm_role(fid);
  if f.id is null or role_name is null then raise exception 'Farm not accessible' using errcode='42501'; end if;

  if action='sync.push' then
    if jsonb_typeof(payload->'changes') is distinct from 'array' or jsonb_array_length(payload->'changes')>200 then raise exception 'Expected at most 200 changes' using errcode='22023'; end if;
    for change in select value from jsonb_array_elements(payload->'changes') loop
      kind_name:=change->>'table'; rid:=(change->>'id')::uuid;
      if rid is null or kind_name is null or kind_name not in ('farm','areas','ops','stock','stock_moves','samples','photos','mip','mip_points','lots','weighs','rotations','health','finance','tasks','rain') or jsonb_typeof(change->'data') is distinct from 'object' then raise exception 'Invalid record' using errcode='22023'; end if;
      if change?'deleted' and jsonb_typeof(change->'deleted')<>'boolean' then raise exception 'Invalid deletion flag' using errcode='22023'; end if;
      deleted_value:=coalesce((change->>'deleted')::boolean,false); base:=(change->>'base_version')::bigint;
      if base is not null and (base<1 or base>9007199254740991) then raise exception 'Invalid base version' using errcode='22023'; end if;
      authorized:=role_name in ('owner','admin','manager') or (role_name='agronomist' and kind_name not in ('farm','finance'));
      if not authorized or (kind_name='farm' and (rid<>fid or deleted_value)) then results:=results||jsonb_build_array(jsonb_build_object('status','denied')); continue; end if;
      if (change->'data'->>'farmId') is not null and change->'data'->>'farmId'<>fid::text then raise exception 'Cross-farm record' using errcode='22023'; end if;
      data_value:=(change->'data')-array['cloud','_members','_role','_bSeeded','thumb'];
      data_value:=data_value||jsonb_build_object('id',rid);
      if kind_name='farm' then
        if length(btrim(coalesce(data_value->>'name',''))) not between 1 and 200 then raise exception 'Invalid farm name' using errcode='22023'; end if;
        if f.data=data_value then results:=results||jsonb_build_array(jsonb_build_object('status','ok','version',f.version)); continue; end if;
        if base is distinct from f.version then results:=results||jsonb_build_array(jsonb_build_object('status','conflict','version',f.version,'server',jsonb_build_object('data',f.data,'name',f.name,'deleted',false))); continue; end if;
        update public.agromapa_farms set data=data_value,name=btrim(data_value->>'name'),version=version+1,revision=revision+1 where id=fid returning * into f;
        results:=results||jsonb_build_array(jsonb_build_object('status','ok','version',f.version)); continue;
      end if;
      data_value:=data_value||jsonb_build_object('farmId',fid);
      select * into row_data from public.agromapa_records where farm_id=fid and kind=kind_name and id=rid;
      record_exists:=found;
      -- Exact retry after a lost response: acknowledge current content without incrementing version.
      if record_exists and row_data.data=data_value and row_data.deleted=deleted_value then
        results:=results||jsonb_build_array(jsonb_build_object('status','ok','version',row_data.version)); continue;
      end if;
      if (record_exists and base is distinct from row_data.version) or (not record_exists and base is not null) then
        results:=results||jsonb_build_array(jsonb_build_object('status','conflict','version',case when record_exists then row_data.version else 0 end,'server',jsonb_build_object('data',case when record_exists then row_data.data else '{}'::jsonb end,'deleted',case when record_exists then row_data.deleted else true end))); continue;
      end if;
      next_version:=case when record_exists then row_data.version+1 else 1 end;
      update public.agromapa_farms set revision=revision+1 where id=fid returning * into f;
      insert into public.agromapa_records(farm_id,kind,id,data,deleted,version,revision) values(fid,kind_name,rid,data_value,deleted_value,next_version,f.revision)
        on conflict(farm_id,kind,id) do update set data=excluded.data,deleted=excluded.deleted,version=excluded.version,revision=excluded.revision;
      results:=results||jsonb_build_array(jsonb_build_object('status','ok','version',next_version));
    end loop;
    return jsonb_build_object('results',results);
  elsif action='sync.pull' then
    cursor_value:=coalesce(nullif(payload->>'since','')::bigint,0); ceiling:=f.revision;
    if cursor_value<0 or cursor_value>ceiling then raise exception 'Invalid cursor; reset synchronization cursor' using errcode='22023'; end if;
    select coalesce(jsonb_agg(jsonb_build_object('table',r.kind,'id',r.id,'data',r.data,'deleted',r.deleted,'version',r.version) order by r.revision),'[]'),max(r.revision),count(*)
      into changes,last_revision,count_rows from (select * from public.agromapa_records where farm_id=fid and revision>cursor_value and revision<=ceiling and (kind<>'finance' or role_name in ('owner','admin','manager')) order by revision limit 200) r;
    has_more:=exists(select 1 from public.agromapa_records where farm_id=fid and revision>coalesce(last_revision,cursor_value) and revision<=ceiling and (kind<>'finance' or role_name in ('owner','admin','manager')));
    select coalesce(jsonb_agg(jsonb_build_object('user_id',m.user_id,'role',m.role,'name',p.name,'email',case when role_name in ('owner','admin','manager') or m.user_id=uid then u.email else null end) order by m.user_id),'[]') into members
      from public.agromapa_members m left join public.agromapa_profiles p on p.user_id=m.user_id left join auth.users u on u.id=m.user_id where m.farm_id=fid;
    return jsonb_build_object('changes',changes,'farm',jsonb_build_object('data',f.data,'name',f.name,'version',f.version),'members',members,'role',role_name,'cursor',(case when has_more then last_revision else ceiling end)::text,'more',has_more);
  elsif action='invites.create' then
    requested_role:=payload->>'role';
    if role_name not in ('owner','admin','manager') or requested_role is null or requested_role not in ('admin','manager','agronomist','viewer') or (requested_role in ('admin','manager') and role_name not in ('owner','admin')) then raise exception 'Role not permitted' using errcode='42501'; end if;
    if (select count(*) from agro_private.invites where created_by=uid and expires_at>now() and used_at is null)>=100 then raise exception 'Too many pending invitations' using errcode='22023'; end if;
    token:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');
    insert into agro_private.invites(token_hash,farm_id,role,created_by) values(encode(sha256(convert_to(token,'UTF8')),'hex'),fid,requested_role,uid);
    return jsonb_build_object('token',token);
  elsif action in ('members.role','members.remove') then
    if role_name not in ('owner','admin') then raise exception 'Only the owner and administrators can manage members' using errcode='42501'; end if;
    target:=(payload->>'user_id')::uuid;
    if target is null or target=f.owner_id then raise exception 'Cannot modify owner' using errcode='22023'; end if;
    if action='members.remove' then delete from public.agromapa_members where farm_id=fid and user_id=target;
    else requested_role:=payload->>'role'; if requested_role is null or requested_role not in ('admin','manager','agronomist','viewer') then raise exception 'Invalid role' using errcode='22023'; end if;
      update public.agromapa_members set role=requested_role where farm_id=fid and user_id=target;
    end if;
    return '{"ok":true}';
  else raise exception 'Unsupported operation' using errcode='22023'; end if;
end $$;
revoke all on function public.agromapa_api(text,jsonb) from public,anon;
grant execute on function public.agromapa_api(text,jsonb) to authenticated;

-- Authenticated photos use <farm UUID>/photos/<photo UUID>[_t].jpg, never a public bucket.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('farm-files','farm-files',false,15728640,array['image/jpeg','image/png'])
  on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
create function agro_private.file_role(path text) returns text language plpgsql stable security definer set search_path='' as $$
begin
  if path !~ '^[0-9a-fA-F-]{36}/photos/[0-9a-fA-F-]{36}(_t)?\.(jpg|png)$' then return null; end if;
  return agro_private.farm_role(split_part(path,'/',1)::uuid);
exception when invalid_text_representation then return null;
end $$;
revoke all on function agro_private.file_role(text) from public,anon;
grant execute on function agro_private.file_role(text) to authenticated;
create policy agromapa_photo_read on storage.objects for select to authenticated using(bucket_id='farm-files' and agro_private.file_role(name) is not null);
create policy agromapa_photo_insert on storage.objects for insert to authenticated with check(bucket_id='farm-files' and agro_private.file_role(name) in ('owner','admin','manager','agronomist'));
create policy agromapa_photo_update on storage.objects for update to authenticated using(bucket_id='farm-files' and agro_private.file_role(name) in ('owner','admin','manager','agronomist')) with check(bucket_id='farm-files' and agro_private.file_role(name) in ('owner','admin','manager','agronomist'));
create policy agromapa_photo_delete on storage.objects for delete to authenticated using(bucket_id='farm-files' and agro_private.file_role(name) in ('owner','admin','manager','agronomist'));
commit;
