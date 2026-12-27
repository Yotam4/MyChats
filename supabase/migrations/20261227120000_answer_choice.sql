-- Recovery can turn a post's automation off with the send, or leave new comments to another app.
set local lock_timeout = '3s';
-- Turned off from Recovery: what it already had in the queue still goes out.
alter table mychats.rules add column finishing boolean not null default false;
-- Another app answers people who comment again, so the public reply is true without an automation.
alter table mychats.batches add column elsewhere boolean not null default false;
