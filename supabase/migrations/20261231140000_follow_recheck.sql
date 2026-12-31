-- After a "not yet", the follow is checked again in the background: a queued event of its own.
set local lock_timeout = '3s';
alter table mychats.events drop constraint events_step_check;
alter table mychats.events add constraint events_step_check
  check (step in ('open','follow','again','final','gate','remind','nudge','other','recheck'));
