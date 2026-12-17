-- "Any comment / any message" automations and the optional word-endings switch.
set local lock_timeout = '3s';
alter table mychats.rules drop constraint rules_mode_check;
alter table mychats.rules add constraint rules_mode_check check (mode in ('exact','phrase','any'));
alter table mychats.rules add column endings boolean not null default false;
