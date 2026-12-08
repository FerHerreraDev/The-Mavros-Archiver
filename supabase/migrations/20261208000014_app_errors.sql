-- =============================================================================
-- app_errors: errores de la app agrupados (ERR-01..ERR-06)
--
-- Un renglón por error distinto (fingerprint): cuántas veces pasó, cuándo fue la primera
-- y la última, y si el admin ya lo dio por resuelto. Si vuelve a pasar se reabre solo.
-- Solo el servidor reporta (service role, report_app_error); solo los admins leen y
-- marcan resuelto. Nadie más puede leerlos: pueden traer rutas o mensajes internos.
-- =============================================================================

create table if not exists public.app_errors (
  id           uuid primary key default gen_random_uuid(),
  fingerprint  text not null unique,
  source       text not null,
  message      text not null,
  stack        text,
  digest       text,
  path         text,
  user_id      uuid references auth.users (id) on delete set null,
  count        integer not null default 1,
  first_seen   timestamptz not null default now(),
  last_seen    timestamptz not null default now(),
  resolved_at  timestamptz,

  constraint app_errors_fingerprint check (fingerprint ~ '^[0-9a-f]{64}$'),
  constraint app_errors_source check (source in ('server', 'web', 'android', 'tv', 'ipad')),
  constraint app_errors_message check (char_length(message) between 1 and 1000),
  constraint app_errors_stack check (stack is null or char_length(stack) <= 8000),
  constraint app_errors_digest check (digest is null or char_length(digest) <= 100),
  constraint app_errors_path check (path is null or char_length(path) <= 500),
  constraint app_errors_count check (count > 0)
);

create index if not exists app_errors_open_idx on public.app_errors (resolved_at, last_seen desc);

alter table public.app_errors enable row level security;

drop policy if exists "app_errors_select_admin" on public.app_errors;
create policy "app_errors_select_admin" on public.app_errors for select to authenticated
  using (public.is_admin());

drop policy if exists "app_errors_update_admin" on public.app_errors;
create policy "app_errors_update_admin" on public.app_errors for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- Un admin solo puede tocar resolved_at; nadie inserta ni borra desde el cliente
revoke insert, update, delete on public.app_errors from anon, authenticated;
grant select on public.app_errors to authenticated;
grant update (resolved_at) on public.app_errors to authenticated;

-- Reportar: suma una ocurrencia (o crea el grupo) y reabre si estaba resuelto.
-- Tope de 1000 grupos distintos para que un bug con mensajes siempre distintos no llene la base.
create or replace function public.report_app_error(
  p_fingerprint text,
  p_source text,
  p_message text,
  p_stack text,
  p_digest text,
  p_path text,
  p_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.app_errors where fingerprint = p_fingerprint)
     and (select count(*) from public.app_errors) >= 1000 then
    return;
  end if;

  insert into public.app_errors as e (fingerprint, source, message, stack, digest, path, user_id)
  values (p_fingerprint, p_source, p_message, p_stack, p_digest, p_path, p_user_id)
  on conflict (fingerprint) do update
    set count       = least(e.count::bigint + 1, 2147483647)::integer,
        last_seen   = now(),
        message     = excluded.message,
        stack       = coalesce(excluded.stack, e.stack),
        digest      = coalesce(excluded.digest, e.digest),
        path        = coalesce(excluded.path, e.path),
        user_id     = coalesce(excluded.user_id, e.user_id),
        resolved_at = null;
end;
$$;

revoke all on function public.report_app_error(text, text, text, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.report_app_error(text, text, text, text, text, text, uuid) to service_role;
