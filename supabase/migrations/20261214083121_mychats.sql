create schema mychats;
revoke all on schema mychats from public, anon, authenticated;
create table mychats.operators (
  email text primary key check (email = lower(email)),
  created_at timestamptz not null default now()
);
create table mychats.channels (
  channel text primary key check (channel in ('instagram','facebook','tiktok')),
  app_secret uuid, token_secret uuid, account text, label text, expires timestamptz,
  verified_at timestamptz, received_at timestamptz, issue text,
  generation uuid not null default gen_random_uuid()
);
insert into mychats.channels (channel) values ('instagram'),('facebook'),('tiktok');
create table mychats.states (
  nonce uuid primary key default gen_random_uuid(), actor uuid not null,
  channel text not null references mychats.channels, generation uuid not null,
  expires timestamptz not null default now() + interval '10 minutes'
);
create table mychats.rules (
  id uuid primary key default gen_random_uuid(), channel text not null references mychats.channels,
  account text, name text not null, trigger text not null check(trigger in ('comment','dm')),
  media text not null default '', keywords text[] not null, exclusions text[] not null,
  mode text not null check (mode in ('exact','phrase')), reply text not null,
  priority int not null, enabled boolean not null default false,
  updated timestamptz not null default now(), revision uuid not null default gen_random_uuid(),
  check(trigger <> 'comment' or channel = 'instagram')
);
create index rule_channel on mychats.rules(channel,account,enabled);
create table mychats.threads (
  id uuid primary key default gen_random_uuid(),
  channel text not null references mychats.channels, account text not null, person text not null,
  label text not null, destination text not null,
  paused boolean not null default false, stopped boolean not null default false,
  last_dm timestamptz, updated timestamptz not null default now(),
  unique(channel,account,person)
);
create table mychats.events (
  id uuid primary key default gen_random_uuid(),
  thread uuid not null references mychats.threads on delete cascade,
  external text not null, kind text not null check(kind in ('comment','dm','manual')),
  media text not null default '', body text not null, occurred timestamptz not null,
  created timestamptz not null default now(),
  rule_id uuid references mychats.rules on delete set null, revision uuid,
  reply text, status text not null check(status in ('skipped','queued','sending','accepted','failed','unknown')),
  reason text, provider_id text, claimed timestamptz, finished timestamptz,
  unique(thread,kind,external)
);
create unique index one_reply_per_media on mychats.events(thread,media)
  where kind='comment' and reply is not null and status in ('queued','sending','accepted','unknown');
create index pending on mychats.events(created) where status='queued';
create index thread_activity on mychats.events(thread,created desc);
create table mychats.runtime (
  singleton boolean primary key default true check(singleton),
  endpoint text, worker_secret uuid not null
);
insert into mychats.runtime(worker_secret) select vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'));
do $$
declare tbl text;
begin
  foreach tbl in array array['channels','states','rules','threads','events','operators','runtime']
  loop
    execute format('alter table mychats.%I enable row level security',tbl);
    execute format('revoke all on mychats.%I from public, anon, authenticated',tbl);
  end loop;
end $$;

create extension if not exists pg_net;
create extension if not exists pg_cron;
select cron.schedule('mychats-recover','*/5 * * * *', $job$
  update mychats.events set status='unknown',reason='Check provider inbox before responding'
    where status='sending' and claimed < now() - interval '3 minutes';
  delete from mychats.states where expires < now();
  select net.http_post(url:=r.endpoint,headers:=jsonb_build_object('x-worker-secret',s.decrypted_secret),body:='{}'::jsonb)
  from mychats.runtime r join vault.decrypted_secrets s on s.id=r.worker_secret
  where r.endpoint is not null and (exists(select 1 from mychats.events where status='queued')
    or (extract(minute from now()) < 5 and exists(select 1 from mychats.channels where expires < now()+interval '8 hours' and token_secret is not null)));
$job$);
select cron.schedule('mychats-retention','12 3 * * *', $job$
  delete from mychats.events where created < now()-interval '30 days';
  delete from mychats.threads where not stopped and updated < now()-interval '31 days';
$job$);
