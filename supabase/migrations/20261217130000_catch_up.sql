-- Catch-up replies: scan a post's comments, check who already got a reply, then send on request.
set local lock_timeout = '3s';
create table mychats.batches (
  id uuid primary key default gen_random_uuid(),
  media text not null,
  status text not null default 'scanning'
    check (status in ('scanning','checking','ready','sending','paused','cancelled','done','failed')),
  -- Scan progress: the Graph `after` cursor of the next comment page.
  cursor text,
  -- Instagram's comment count when the scan started (replies included, so only a guide).
  total int not null default 0,
  scanned int not null default 0,
  people int not null default 0,
  checked int not null default 0,
  -- 'unavailable' when Instagram would not show DM history: only MyChats and public replies count.
  dm_check text not null default 'ok' check (dm_check in ('ok','unavailable')),
  -- People whose DM history could not be read (they count as not answered).
  unreadable int not null default 0,
  issue text,
  -- A worker holds the batch while it steps, so two never read the same page.
  lease timestamptz,
  -- Chosen at confirm.
  rule_id uuid references mychats.rules on delete set null,
  custom_reply text,
  since timestamptz,
  public_enabled boolean not null default false,
  public_texts text[] not null default '{}',
  created_by uuid,
  created timestamptz not null default now(),
  finished timestamptz
);
-- One open catch-up per post.
create unique index one_open_batch on mychats.batches(media)
  where status in ('scanning','checking','ready','sending','paused');
alter table mychats.batches enable row level security;
revoke all on mychats.batches from public, anon, authenticated;

alter table mychats.events
  add column batch uuid references mychats.batches on delete set null,
  -- A comment gets a private reply (DM) or, when older than 7 days, a public reply under it.
  add column action text not null default 'private' check (action in ('private','public')),
  -- Found during the scan or the DM history check: 'dm' or 'public' means someone already answered.
  add column answered text check (answered in ('dm','public','none'));
alter table mychats.events drop constraint events_status_check;
alter table mychats.events add constraint events_status_check
  check (status in ('held','skipped','queued','sending','accepted','failed','unknown'));
-- A public reply never blocks a later DM to the same person on the same post.
drop index mychats.one_reply_per_media;
create unique index one_reply_per_media on mychats.events(thread,media)
  where kind='comment' and reply is not null and action='private'
    and status in ('queued','sending','accepted','unknown');
create index events_batch on mychats.events(batch, status) where batch is not null;
-- Next sendable event: live before catch-up, private before public, oldest comment first
-- (a private reply expires 7 days after the comment).
drop index mychats.events_due;
create index events_due on mychats.events(lane, action, occurred, id) where status = 'queued';
-- Public replies sent in the last hour (their own, smaller budget).
create index events_public_recent on mychats.events(claimed)
  where action='public' and status in ('accepted','sending','unknown');

-- Also wake the worker while a catch-up is scanning or checking.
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
        exists(select 1 from mychats.events e where e.status='queued'
          and (e.next_attempt is null or e.next_attempt<=now())
          and (e.batch is null or exists(select 1 from mychats.batches b where b.id=e.batch and b.status='sending')))
        or exists(select 1 from mychats.batches where status in ('scanning','checking','sending'))
        or (extract(minute from now()) = 0 and exists(select 1 from mychats.channels
          where expires < now()+interval '8 hours' and token_secret is not null)));
    $job$);
  end if;
end $outer$;
