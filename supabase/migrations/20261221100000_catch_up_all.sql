-- Catch up on everything: one run groups a catch-up per post. Posts wait their turn so only
-- a few are read at once; the owner reviews and sends them together.
set local lock_timeout = '3s';
alter table mychats.batches
  add column run uuid,
  -- Shown on the run's screens without reading Instagram again.
  add column caption text not null default '',
  add column posted timestamptz;
alter table mychats.batches drop constraint batches_status_check;
alter table mychats.batches add constraint batches_status_check
  check (status in ('waiting','scanning','checking','ready','sending','paused','cancelled','done','failed'));
drop index mychats.one_open_batch;
create unique index one_open_batch on mychats.batches(media)
  where status in ('waiting','scanning','checking','ready','sending','paused');
create index batches_run on mychats.batches(run, status) where run is not null;

-- Also wake the worker while posts wait their turn.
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
        or exists(select 1 from mychats.batches where status in ('waiting','scanning','checking','sending'))
        or (extract(minute from now()) = 0 and exists(select 1 from mychats.channels
          where expires < now()+interval '8 hours' and token_secret is not null)));
    $job$);
  end if;
end $outer$;
