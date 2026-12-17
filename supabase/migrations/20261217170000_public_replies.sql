-- "Reply publicly too": a comment automation's public reply versions, one public reply per DM.
alter table mychats.rules add column public_replies text[] not null default '{}';
alter table mychats.events drop constraint events_kind_check;
alter table mychats.events add constraint events_kind_check
  check (kind in ('comment','dm','manual','tap','followup','public')) not valid;
alter table mychats.events validate constraint events_kind_check;
-- Meta slowing down public replies pauses only public replies, never the DMs.
alter table mychats.channels add column public_throttled_until timestamptz;
