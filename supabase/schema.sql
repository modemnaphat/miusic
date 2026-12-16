-- miusic's server-side key/value store. Apply once in Supabase SQL Editor.
create table if not exists public.miusic_kv (
  key text primary key,
  value text not null,
  expires_at timestamptz
);
create index if not exists miusic_kv_expires_at_idx
  on public.miusic_kv (expires_at) where expires_at is not null;

alter table public.miusic_kv enable row level security;
revoke all on table public.miusic_kv from anon, authenticated, service_role;

create or replace function public.miusic_kv_command(
  p_command text,
  p_key text,
  p_value text default null,
  p_ttl_seconds integer default null,
  p_only_if_absent boolean default false,
  p_expected_value text default null,
  p_secondary_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result text;
  v_acquired boolean := false;
  v_count integer := 0;
begin
  -- Clean expired OAuth states only during OAuth requests, not playback polling.
  if p_command = 'GETDEL' or (p_command = 'SET' and p_key like '%:oauth:%') then
    delete from public.miusic_kv as expired
    where expired.key in (
      select key from public.miusic_kv
      where expires_at is not null and expires_at <= pg_catalog.now()
      order by expires_at
      limit 100
    );
  end if;

  if p_key is null or length(p_key) > 512 then
    raise exception 'invalid key';
  end if;
  if p_ttl_seconds is not null and (p_ttl_seconds < 1 or p_ttl_seconds > 604800) then
    raise exception 'invalid ttl';
  end if;

  case p_command
    when 'GET' then
      select value into v_result from public.miusic_kv
      where key = p_key and (expires_at is null or expires_at > pg_catalog.now());
    when 'GETDEL' then
      select value into v_result from public.miusic_kv
      where key = p_key and (expires_at is null or expires_at > pg_catalog.now());
      delete from public.miusic_kv where key = p_key;
    when 'DEL' then
      delete from public.miusic_kv where key = p_key;
      get diagnostics v_count = row_count;
      v_result := case when v_count > 0 then '1' else '0' end;
    when 'SET' then
      if p_value is null then raise exception 'missing value'; end if;
      if p_only_if_absent then
        insert into public.miusic_kv as stored (key, value, expires_at)
        values (p_key, p_value, case when p_ttl_seconds is null then null else pg_catalog.now() + pg_catalog.make_interval(secs => p_ttl_seconds) end)
        on conflict (key) do update set value = excluded.value, expires_at = excluded.expires_at
        where stored.expires_at is not null and stored.expires_at <= pg_catalog.now()
        returning value into v_result;
        v_result := case when v_result is null then null else 'OK' end;
      else
        insert into public.miusic_kv (key, value, expires_at)
        values (p_key, p_value, case when p_ttl_seconds is null then null else pg_catalog.now() + pg_catalog.make_interval(secs => p_ttl_seconds) end)
        on conflict (key) do update set value = excluded.value, expires_at = excluded.expires_at;
        v_result := 'OK';
      end if;
    when 'COMPARE_DELETE' then
      delete from public.miusic_kv where key = p_key and value = p_expected_value;
      get diagnostics v_count = row_count;
      v_result := case when v_count > 0 then '1' else '0' end;
    when 'GET_AND_LOCK' then
      if p_secondary_key is null or p_value is null or p_ttl_seconds is null then
        raise exception 'missing lock parameters';
      end if;
      select value into v_result from public.miusic_kv
      where key = p_key and (expires_at is null or expires_at > pg_catalog.now());
      insert into public.miusic_kv as stored (key, value, expires_at)
      values (p_secondary_key, p_value, pg_catalog.now() + pg_catalog.make_interval(secs => p_ttl_seconds))
      on conflict (key) do update set value = excluded.value, expires_at = excluded.expires_at
      where stored.expires_at is not null and stored.expires_at <= pg_catalog.now()
      returning true into v_acquired;
      v_acquired := coalesce(v_acquired, false);
      return pg_catalog.jsonb_build_object('result', v_result, 'acquired', v_acquired);
    else
      raise exception 'unsupported command';
  end case;

  return pg_catalog.jsonb_build_object('result', v_result);
end;
$$;

revoke all on function public.miusic_kv_command(text, text, text, integer, boolean, text, text) from public, anon, authenticated;
grant execute on function public.miusic_kv_command(text, text, text, integer, boolean, text, text) to service_role;
