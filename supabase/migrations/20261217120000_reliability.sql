-- Operator-controlled reply lateness, throttling and retries, incremental refresh.
set local lock_timeout = '3s';
create table mychats.settings (
  singleton boolean primary key default true check (singleton),
  reply_window interval not null default '24 hours'
    check (reply_window between interval '1 hour' and interval '7 days')
);
insert into mychats.settings default values;
alter table mychats.settings enable row level security;
revoke all on mychats.settings from public, anon, authenticated;

alter table mychats.events
  add column attempts smallint not null default 0,
  add column next_attempt timestamptz,
  add column lane smallint not null default 0,
  add column changed timestamptz not null default now();
alter table mychats.channels
  add column throttled_until timestamptz,
  add column throttle_hits smallint not null default 0;

-- Next sendable event, live lane (0) before catch-up (1).
create index events_due on mychats.events(lane, created, id) where status = 'queued';
drop index mychats.pending;
-- Sends in the last hour per account budget.
create index events_sent_recent on mychats.events(claimed) where status in ('accepted','sending','unknown');
-- Incremental workspace refresh.
create index events_changed on mychats.events(changed desc);
create function mychats.touch() returns trigger language plpgsql as $$
begin
  new.changed = now();
  return new;
end $$;
create trigger events_touch before update on mychats.events
  for each row execute function mychats.touch();
revoke execute on function mychats.touch() from public, anon, authenticated;

-- Check every minute; only call the worker when something is due.
do $outer$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('mychats-recover', '* * * * *', $job$
      update mychats.events set status='unknown',reason='Check provider inbox before responding'
        where status='sending' and claimed < now() - interval '3 minutes';
      delete from mychats.states where expires < now();
      select net.http_post(url:=r.endpoint,headers:=jsonb_build_object('x-worker-secret',s.decrypted_secret),body:='{}'::jsonb)
      from mychats.runtime r join vault.decrypted_secrets s on s.id=r.worker_secret
      where r.endpoint is not null and (
        exists(select 1 from mychats.events where status='queued' and (next_attempt is null or next_attempt<=now()))
        or (extract(minute from now()) = 0 and exists(select 1 from mychats.channels
          where expires < now()+interval '8 hours' and token_secret is not null)));
    $job$);
  end if;
end $outer$;
