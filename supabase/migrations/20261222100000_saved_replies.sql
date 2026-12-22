-- Replies the owner keeps to use again, in public replies and private messages.
-- Copies: an automation that uses one keeps its own text.
set local lock_timeout = '3s';
create table mychats.saved_replies (
  id uuid primary key default gen_random_uuid(),
  body text not null unique check (length(trim(body)) > 0 and octet_length(body) <= 1000),
  -- Last picked, or when it was saved: the list shows the latest first.
  used timestamptz not null default clock_timestamp()
);
alter table mychats.saved_replies enable row level security;
revoke all on mychats.saved_replies from public, anon, authenticated;
