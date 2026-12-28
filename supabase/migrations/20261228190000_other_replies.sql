-- "Reply to other comments too": public replies for comments without the automation's keywords.
set local lock_timeout = '3s';
alter table mychats.rules add column other_replies text[] not null default '{}';
-- Marks such a reply, so the stats never count it as someone who asked for the DM.
alter table mychats.events drop constraint events_step_check;
alter table mychats.events add constraint events_step_check
  check (step in ('open','follow','again','final','gate','remind','nudge','other')) not valid;
alter table mychats.events validate constraint events_step_check;
