-- Choice buttons: up to 3 buttons on the opening message, each with its own reply.
-- The extra choices live in rules.steps (open.more); choice 0 is the automation as before.
set local lock_timeout = '3s';
-- The choice waiting on the follow check: the newest opening button they tapped.
alter table mychats.flows add column choice smallint not null default 0 check (choice between 0 and 9);
-- Which choice a final message (or the nudge after it) carries. Null is choice 0.
alter table mychats.events add column choice smallint check (choice between 0 and 9);
