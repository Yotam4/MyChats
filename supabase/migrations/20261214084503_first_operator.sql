-- Only an owner who possesses the private first-use invite can claim an empty installation.
alter table mychats.runtime add column invite_hash text, add column invite_until timestamptz;
-- The platform trigger runs as a trigger. It does not need to be a callable client RPC.
do $$
begin
 if to_regprocedure('public.rls_auto_enable()') is not null then
   revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
 end if;
end $$;
