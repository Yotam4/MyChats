-- Only non-secret connection state is exposed in the authenticated summary.
-- Existing Instagram registrations retain the original protocol until replaced.
set local lock_timeout = '3s';
alter table mychats.channels
  add column instagram_login text check (instagram_login is null or (instagram_login in ('legacy','unified') and channel='instagram')),
  add column signed_at timestamptz;
update mychats.channels set instagram_login='legacy'
  where channel='instagram' and app_secret is not null;
