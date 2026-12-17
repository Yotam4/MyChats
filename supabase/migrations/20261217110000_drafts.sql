-- Edits to a live automation wait here until the operator publishes them.
set local lock_timeout = '3s';
alter table mychats.rules add column draft jsonb;
