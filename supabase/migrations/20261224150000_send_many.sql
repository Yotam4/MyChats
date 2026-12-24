-- A worker that has sent its share starts the next one, instead of waiting for the minute's check.
set local lock_timeout = '3s';
create function mychats.wake() returns void language plpgsql as $$
begin
  -- Hosted projects only: a plain PostgreSQL (tests) has no pg_net.
  if to_regnamespace('net') is null then return; end if;
  perform net.http_post(url:=r.endpoint,headers:=jsonb_build_object('x-worker-secret',s.decrypted_secret),body:='{}'::jsonb)
  from mychats.runtime r join vault.decrypted_secrets s on s.id=r.worker_secret
  where r.endpoint is not null;
end $$;
revoke execute on function mychats.wake() from public, anon, authenticated;
