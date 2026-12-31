-- After a "not yet", the follow is checked again in the background: a queued event of its own.
set local lock_timeout = '3s';
alter table mychats.events drop constraint events_step_check;
alter table mychats.events add constraint events_step_check
  check (step in ('open','follow','again','final','gate','remind','nudge','other','recheck'));
-- People the old limit of 5 taps had silenced wait on "I followed" again.
update mychats.flows set stage='gating' where stage='quiet';

-- A follow recheck whose worker stopped has sent nothing: it goes on, before the rest is marked.
do $outer$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('mychats-recover', '* * * * *', $job$
      update mychats.events set status='queued',next_attempt=now()
        where status='sending' and step='recheck' and claimed < now() - interval '2 minutes';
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
