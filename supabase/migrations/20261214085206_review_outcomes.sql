-- Keep an operator's decision independent of transport state.
alter table mychats.events
  add column outcome text not null default 'open' check (outcome in ('open','resolved','dismissed')),
  add column review_note text,
  add column reviewed_at timestamptz,
  add column reviewer uuid;
create index review_by_date on mychats.events (occurred desc) where kind <> 'manual';
