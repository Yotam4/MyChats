-- Part 2b: link buttons go through our redirect (clicks), and follow-up messages.
set local lock_timeout = '3s';
alter table mychats.events drop constraint events_kind_check;
alter table mychats.events add constraint events_kind_check
  check (kind in ('comment','dm','manual','tap','followup'));
alter table mychats.events drop constraint events_step_check;
alter table mychats.events add constraint events_step_check
  check (step in ('open','follow','again','final','gate','remind','nudge'));

-- One row per link button per sent message. The button's URL is <function>/l/<code>.
create table mychats.links (
  code text primary key check (code ~ '^[0-9A-Za-z]{8}$'),
  event uuid not null references mychats.events on delete cascade,
  idx smallint not null check (idx between 0 and 2),
  url text not null,
  first_click timestamptz,
  clicks int not null default 0,
  unique (event, idx)
);
alter table mychats.links enable row level security;
revoke all on mychats.links from public, anon, authenticated;
