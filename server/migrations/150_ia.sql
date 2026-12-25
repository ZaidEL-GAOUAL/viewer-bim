-- Les appels à l'assistant IA : qui, pour quel projet et quelle entreprise, quel modèle, combien de jetons. Jamais la question ni la
-- réponse.
--
-- Une ligne est écrite avant l'appel, avec une estimation haute : elle réserve les jetons, dix appels à la fois ne passent donc pas la
-- limite. Le compte du fournisseur la remplace ensuite ; s'il n'en donne pas, l'estimation reste et porte `estimated`.

create table public.ai_calls (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  -- La consommation du mois reste à l'entreprise quand le projet ou le compte disparaît.
  project_id uuid references public.projects (id) on delete set null,
  user_id uuid default auth.uid() references public.profiles (id) on delete set null,
  at timestamptz not null default now(),
  provider text not null check (length(provider) <= 200),
  model text not null check (length(model) <= 200),
  input bigint not null check (input >= 0),
  output bigint not null check (output >= 0),
  estimated boolean not null default true,
  pending boolean not null default true,
  -- Payé par la clé de la personne : gardé, jamais compté dans les limites.
  own_key boolean not null default false
);
create index ai_calls_organisation on public.ai_calls (organisation_id, at);
create index ai_calls_project on public.ai_calls (project_id);
create index ai_calls_user on public.ai_calls (user_id, at);
create index ai_calls_pending on public.ai_calls (at) where pending;

revoke all on public.ai_calls from public, anon, authenticated;
grant select, delete on public.ai_calls to authenticated;
grant insert (id, organisation_id, project_id, provider, model, input, output, own_key), update (input, output, estimated, pending) on public.ai_calls to authenticated;
alter table public.ai_calls enable row level security;
create policy "appel : le mien, ou ceux de mon entreprise" on public.ai_calls for select to authenticated
  using (user_id = (select auth.uid()) or private.company_admin(organisation_id));
create policy "appel : réservé par un membre" on public.ai_calls for insert to authenticated
  with check (user_id = (select auth.uid()) and private.company_role(organisation_id) is not null
    and (project_id is null or exists (select 1 from public.projects p where p.id = project_id and p.organisation_id = ai_calls.organisation_id)));
create policy "appel : compté une fois" on public.ai_calls for update to authenticated
  using (user_id = (select auth.uid()) and pending) with check (user_id = (select auth.uid()));
create policy "appel : rendu s'il échoue" on public.ai_calls for delete to authenticated using (user_id = (select auth.uid()) and pending);

-- Les mois commencent à minuit UTC, comme l'affichent les écrans.
create function private.month_start() returns timestamptz
language sql stable set search_path = ''
as $$ select date_trunc('month', now(), 'UTC') $$;
revoke all on function private.month_start() from public, anon;
grant execute on function private.month_start() to authenticated;

-- Avant de réserver des jetons : ce qui est consommé ce mois-ci et ce qui est permis, par l'entreprise, le projet et la personne. Le même
-- verrou que pour la place (140_fichiers.sql), un par entreprise.
create function private.lock_tokens(p_company uuid, p_project uuid default null)
returns table (company_id uuid, company_name text, kind text, tokens_limit bigint, storage_limit bigint, tokens_max bigint, storage_max bigint,
  used bigint, project_limit bigint, project_used bigint, member_limit bigint, member_used bigint)
language plpgsql security definer set search_path = ''
as $$
begin
  if private.company_role(p_company) is null then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('tokens:' || p_company::text, 0));
  return query
    select o.id, o.name, o.kind, o.tokens_limit, o.storage_limit, o.tokens_max, o.storage_max, s.used, p.token_limit, s.project_used, m.token_limit, s.member_used
    from public.organisations o
    join public.organisation_members m on m.organisation_id = o.id and m.user_id = auth.uid()
    left join public.projects p on p.id = p_project and p.organisation_id = o.id
    cross join lateral (
      select coalesce(sum(a.input + a.output), 0)::bigint as used,
        coalesce(sum(a.input + a.output) filter (where a.project_id = p_project), 0)::bigint as project_used,
        coalesce(sum(a.input + a.output) filter (where a.user_id = auth.uid()), 0)::bigint as member_used
      from public.ai_calls a where a.organisation_id = o.id and a.at >= private.month_start() and not a.own_key
    ) s
    where o.id = p_company;
end
$$;

-- Les jetons d'une entreprise pour un mois, par personne, projet et jour. Un membre simple n'y lit que les siens.
create function private.company_tokens(p_company uuid, p_month timestamptz)
returns table (project_id uuid, user_id uuid, day date, input bigint, output bigint, calls bigint, estimated bigint)
language sql stable security definer set search_path = ''
as $$
  select a.project_id, a.user_id, (a.at at time zone 'UTC')::date, sum(a.input)::bigint, sum(a.output)::bigint, count(*), coalesce(sum(a.input + a.output) filter (where a.estimated), 0)::bigint
  from public.ai_calls a
  where a.organisation_id = p_company and a.at >= p_month and a.at < p_month + interval '1 month' and not a.own_key
    and (select private.company_role(p_company)) is not null and ((select private.company_admin(p_company)) or a.user_id = (select auth.uid()))
  group by 1, 2, 3
$$;

do $$
declare f text;
begin
  foreach f in array array['lock_tokens(uuid, uuid)', 'company_tokens(uuid, timestamptz)'] loop
    execute format('revoke all on function private.%s from public, anon', f);
    execute format('grant execute on function private.%s to authenticated', f);
  end loop;
end
$$;
