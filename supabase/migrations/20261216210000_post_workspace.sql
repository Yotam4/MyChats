set local lock_timeout='3s';
-- Only an operator opening a shareable post creates a mapping. No caption, CDN
-- URL, token or viewer data is retained. Reopening always rechecks ownership.
create table mychats.post_refs (
 id uuid primary key default gen_random_uuid(),
 account text not null, media text not null, unique(account,media)
);
alter table mychats.post_refs enable row level security;
revoke all on mychats.post_refs from public,anon,authenticated;
create index rules_by_media on mychats.rules(channel,account,trigger,media,enabled);
