-- Login with Amazon bridge. Only the amazon-auth Edge Function (service role) can access these objects.
create table public.amazon_identities (
  amazon_user_id text primary key check (length(amazon_user_id) between 1 and 255),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.amazon_oauth_states (
  state_hash text primary key,
  browser_hash text not null,
  code_verifier text not null,
  origin text not null,
  terms_accepted boolean not null default false,
  link_user_id uuid references auth.users(id) on delete cascade,
  client_hash text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz
);
create index amazon_oauth_states_client_idx on public.amazon_oauth_states(client_hash, created_at);
create index amazon_oauth_states_expires_idx on public.amazon_oauth_states(expires_at);

alter table public.amazon_identities enable row level security;
alter table public.amazon_oauth_states enable row level security;
revoke all on public.amazon_identities, public.amazon_oauth_states from public, anon, authenticated;
grant select, insert, update, delete on public.amazon_identities, public.amazon_oauth_states to service_role;


create function public.amazon_begin_login(
  p_state_hash text, p_browser_hash text, p_code_verifier text, p_origin text,
  p_terms_accepted boolean, p_link_user_id uuid, p_client_hash text
) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('amazon-login:' || p_client_hash, 0));
  delete from public.amazon_oauth_states where expires_at < now() - interval '1 hour';
  if (select count(*) from public.amazon_oauth_states
      where client_hash = p_client_hash and created_at > now() - interval '10 minutes') >= 20 then
    return false;
  end if;
  insert into public.amazon_oauth_states
    (state_hash, browser_hash, code_verifier, origin, terms_accepted, link_user_id, client_hash, expires_at)
  values
    (p_state_hash, p_browser_hash, p_code_verifier, p_origin, p_terms_accepted, p_link_user_id, p_client_hash,
     now() + interval '10 minutes');
  return true;
end;
$$;

create function public.amazon_consume_login(p_state_hash text, p_browser_hash text, p_origin text)
returns table (code_verifier text, terms_accepted boolean, link_user_id uuid, expired boolean)
language plpgsql security definer set search_path = '' as $$
declare
  s public.amazon_oauth_states%rowtype;
begin
  select * into s from public.amazon_oauth_states o
   where o.state_hash = p_state_hash and o.browser_hash = p_browser_hash
     and o.origin = p_origin and o.consumed_at is null
   for update;
  if not found then
    return;
  end if;
  update public.amazon_oauth_states o
     set consumed_at = now(), code_verifier = ''
   where o.state_hash = p_state_hash;
  return query select s.code_verifier, s.terms_accepted, s.link_user_id, s.expires_at <= now();
end;
$$;

create function public.amazon_find_user_by_email(p_email text)
returns uuid
language sql stable security definer set search_path = '' as $$
  select u.id from auth.users u
   where lower(u.email) = lower(p_email)
   limit 1;
$$;

create function public.amazon_ensure_profile(p_user_id uuid, p_display_name text, p_terms_accepted boolean)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name, terms_accepted_at)
  values (p_user_id, p_display_name, case when p_terms_accepted then now() else null end)
  on conflict (id) do nothing;
end;
$$;

revoke all on function public.amazon_begin_login(text,text,text,text,boolean,uuid,text) from public, anon, authenticated;
revoke all on function public.amazon_consume_login(text,text,text) from public, anon, authenticated;
revoke all on function public.amazon_find_user_by_email(text) from public, anon, authenticated;
revoke all on function public.amazon_ensure_profile(uuid,text,boolean) from public, anon, authenticated;
grant execute on function public.amazon_begin_login(text,text,text,text,boolean,uuid,text) to service_role;
grant execute on function public.amazon_consume_login(text,text,text) to service_role;
grant execute on function public.amazon_find_user_by_email(text) to service_role;
grant execute on function public.amazon_ensure_profile(uuid,text,boolean) to service_role;

notify pgrst, 'reload schema';
