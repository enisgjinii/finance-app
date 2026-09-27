-- Finance Tracker Supabase backend.
--
-- Canonical entities stay as validated JSONB while frequently queried fields are
-- projected into indexed columns. This keeps the existing web/mobile/MCP API
-- contract stable and makes the migration reversible: Google Sheets stays the
-- rollback backend and the import source.
--
-- Two rules govern everything below:
--   1. Only the Vercel gateway talks to this database, always with the server-only
--      service role. RLS is enabled and no anon/authenticated policy exists.
--   2. Money is integer cents everywhere, and any write that moves a balance is
--      applied by ONE database transaction (finance_apply_write).

create extension if not exists pgcrypto;
create extension if not exists pg_trgm;

-- ─────────────────────────── tables ───────────────────────────

create table if not exists public.finance_entities (
  kind text not null,
  id text not null,
  data jsonb not null,
  date date,
  month text,
  account text,
  category text,
  type text,
  scope text,
  currency text,
  status text,
  entity_type text,
  entity_id text,
  ref text,
  position integer,
  search_text text not null default '',
  sort_at timestamptz not null default now(),
  sync_version integer not null default 1,
  legacy boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (kind, id)
);

-- `create table if not exists` does not backfill columns on a database that was
-- created from an earlier revision of this migration, so add them explicitly.
alter table public.finance_entities add column if not exists entity_type text;
alter table public.finance_entities add column if not exists entity_id text;
alter table public.finance_entities add column if not exists ref text;
alter table public.finance_entities add column if not exists position integer;

create index if not exists finance_entities_kind_sort_idx on public.finance_entities (kind, sort_at desc);
create index if not exists finance_entities_kind_date_idx on public.finance_entities (kind, date desc, id desc);
create index if not exists finance_entities_kind_month_idx on public.finance_entities (kind, month);
create index if not exists finance_entities_kind_account_idx on public.finance_entities (kind, account);
create index if not exists finance_entities_kind_category_idx on public.finance_entities (kind, category);
create index if not exists finance_entities_kind_type_idx on public.finance_entities (kind, type);
create index if not exists finance_entities_kind_scope_idx on public.finance_entities (kind, scope);
create index if not exists finance_entities_kind_status_idx on public.finance_entities (kind, status);
create index if not exists finance_entities_kind_position_idx on public.finance_entities (kind, position);
create index if not exists finance_entities_kind_ref_idx on public.finance_entities (kind, ref desc);
create index if not exists finance_entities_kind_entity_idx on public.finance_entities (kind, entity_type, entity_id);
create index if not exists finance_entities_search_idx on public.finance_entities using gin (search_text gin_trgm_ops);
create unique index if not exists finance_account_name_currency_idx on public.finance_entities (account, currency) where kind = 'account';

create table if not exists public.finance_idempotency (
  key text primary key,
  action text not null,
  request_hash text not null,
  response jsonb,
  status text not null default 'pending' check (status in ('pending', 'completed', 'failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists finance_idempotency_created_idx on public.finance_idempotency (created_at desc);

create table if not exists public.finance_meta (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- ─────────────────────────── access control ───────────────────────────
-- The browser and mobile clients never talk to Supabase directly. RLS is
-- therefore deliberately closed: no policy grants anon or authenticated access,
-- and the server-only service role does the work.

alter table public.finance_entities enable row level security;
alter table public.finance_idempotency enable row level security;
alter table public.finance_meta enable row level security;

revoke all on public.finance_entities from anon, authenticated;
revoke all on public.finance_idempotency from anon, authenticated;
revoke all on public.finance_meta from anon, authenticated;

grant all on public.finance_entities to service_role;
grant all on public.finance_idempotency to service_role;
grant all on public.finance_meta to service_role;

-- ─────────────────────────── atomic writes ───────────────────────────
--
-- finance_apply_write() is the ONLY way the adapter mutates an entity. One call
-- = one database transaction, so a transaction row and its account-balance
-- effects can never diverge, and a linked write (invoice payment, pending
-- settlement, debt payment) is applied atomically with its parent record.
--
--   p_writes  : [{ row: <finance_entities payload>, mode: 'create'|'update',
--                  expected_sync_version: <int, required for update> }]
--   p_effects : [{ account: <name>, currency: 'EUR'|'USD', delta: <integer cents> }]
--
-- `update` is conditional on sync_version, which is what makes optimistic
-- concurrency safe under concurrency: two writers that both read version 7 can
-- never both commit version 8, because the second update matches no row.
--
-- Custom SQLSTATEs (surfaced by PostgREST as `code`) let the gateway keep the
-- existing public error vocabulary instead of collapsing everything to 500:
--   FF000 invalid write plan      -> validation_failed
--   FF001 version conflict        -> version_conflict
--   FF002 invalid balance effect  -> validation_failed
--   FF003 account not found       -> validation_failed
--   FF005 missing expected version-> validation_failed
--   FF010 idempotency key reused   -> duplicate_request
--   FF011 idempotency in progress  -> duplicate_request
-- 23505 (unique violation)        -> duplicate_request

drop function if exists public.finance_write_transaction(jsonb, jsonb);

-- The write plan itself. Every mutation funnels through here, so the money rules
-- live in exactly one place.
create or replace function public.finance_write_plan(p_writes jsonb, p_effects jsonb default '[]'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  write_item jsonb;
  payload jsonb;
  saved_data jsonb;
  saved_docs jsonb := '[]'::jsonb;
  row_kind text;
  row_entity_id text;
  write_mode text;
  expected_version integer;
  affected integer;
  effect_item jsonb;
  effect_account_name text;
  effect_currency_code text;
  effect_delta_cents bigint;
  effect_account_id text;
  effect_account_data jsonb;
  effect_account_balance numeric;
begin
  if jsonb_typeof(coalesce(p_writes, '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(p_effects, '[]'::jsonb)) <> 'array' then
    raise exception 'invalid write plan' using errcode = 'FF000';
  end if;
  if jsonb_array_length(coalesce(p_writes, '[]'::jsonb)) = 0
     and jsonb_array_length(coalesce(p_effects, '[]'::jsonb)) = 0 then
    raise exception 'empty write plan' using errcode = 'FF000';
  end if;

  for write_item in select value from jsonb_array_elements(coalesce(p_writes, '[]'::jsonb))
  loop
    payload := write_item -> 'row';
    row_kind := nullif(btrim(coalesce(payload ->> 'kind', '')), '');
    row_entity_id := nullif(btrim(coalesce(payload ->> 'id', '')), '');
    write_mode := coalesce(nullif(write_item ->> 'mode', ''), 'update');
    expected_version := case
      when write_item ? 'expected_sync_version'
        and write_item -> 'expected_sync_version' is not null
        and btrim(write_item ->> 'expected_sync_version') <> ''
      then (write_item ->> 'expected_sync_version')::integer
      else null
    end;

    if row_kind is null or row_entity_id is null then
      raise exception 'an entity kind and id are required' using errcode = 'FF000';
    end if;
    if coalesce(payload -> 'data', '{}'::jsonb) is null then
      raise exception 'an entity payload is required' using errcode = 'FF000';
    end if;

    if write_mode = 'create' then
      -- A create must never silently overwrite an existing row: a duplicate id
      -- raises 23505 and the gateway reports duplicate_request.
      insert into public.finance_entities (
        kind, id, data, date, month, account, category, type, scope, currency,
        status, entity_type, entity_id, ref, position, search_text, sort_at,
        sync_version, legacy, created_at, updated_at
      ) values (
        row_kind,
        row_entity_id,
        payload -> 'data',
        nullif(btrim(coalesce(payload ->> 'date', '')), '')::date,
        nullif(btrim(coalesce(payload ->> 'month', '')), ''),
        nullif(btrim(coalesce(payload ->> 'account', '')), ''),
        nullif(btrim(coalesce(payload ->> 'category', '')), ''),
        nullif(btrim(coalesce(payload ->> 'type', '')), ''),
        nullif(btrim(coalesce(payload ->> 'scope', '')), ''),
        nullif(btrim(coalesce(payload ->> 'currency', '')), ''),
        nullif(btrim(coalesce(payload ->> 'status', '')), ''),
        nullif(btrim(coalesce(payload ->> 'entity_type', '')), ''),
        nullif(btrim(coalesce(payload ->> 'entity_id', '')), ''),
        nullif(btrim(coalesce(payload ->> 'ref', '')), ''),
        (case when btrim(coalesce(payload ->> 'position', '')) = ''
              then null else (payload ->> 'position')::integer end),
        coalesce(payload ->> 'search_text', ''),
        coalesce(nullif(btrim(coalesce(payload ->> 'sort_at', '')), '')::timestamptz, now()),
        greatest(1, coalesce(nullif(btrim(coalesce(payload ->> 'sync_version', '')), '')::integer, 1)),
        coalesce((payload ->> 'legacy')::boolean, false),
        coalesce(nullif(btrim(coalesce(payload ->> 'created_at', '')), '')::timestamptz, now()),
        coalesce(nullif(btrim(coalesce(payload ->> 'updated_at', '')), '')::timestamptz, now())
      )
      returning data into saved_data;
    else
      if expected_version is null then
        raise exception 'expectedSyncVersion is required for this mutation.' using errcode = 'FF005';
      end if;
      update public.finance_entities as e set
        data = payload -> 'data',
        date = nullif(btrim(coalesce(payload ->> 'date', '')), '')::date,
        month = nullif(btrim(coalesce(payload ->> 'month', '')), ''),
        account = nullif(btrim(coalesce(payload ->> 'account', '')), ''),
        category = nullif(btrim(coalesce(payload ->> 'category', '')), ''),
        type = nullif(btrim(coalesce(payload ->> 'type', '')), ''),
        scope = nullif(btrim(coalesce(payload ->> 'scope', '')), ''),
        currency = nullif(btrim(coalesce(payload ->> 'currency', '')), ''),
        status = nullif(btrim(coalesce(payload ->> 'status', '')), ''),
        entity_type = nullif(btrim(coalesce(payload ->> 'entity_type', '')), ''),
        entity_id = nullif(btrim(coalesce(payload ->> 'entity_id', '')), ''),
        ref = nullif(btrim(coalesce(payload ->> 'ref', '')), ''),
        search_text = coalesce(payload ->> 'search_text', ''),
        sort_at = coalesce(nullif(btrim(coalesce(payload ->> 'sort_at', '')), '')::timestamptz, e.sort_at),
        sync_version = greatest(1, coalesce(nullif(btrim(coalesce(payload ->> 'sync_version', '')), '')::integer, 1)),
        legacy = coalesce((payload ->> 'legacy')::boolean, false),
        updated_at = coalesce(nullif(btrim(coalesce(payload ->> 'updated_at', '')), '')::timestamptz, now())
      where e.kind = row_kind
        and e.id = row_entity_id
        and e.sync_version = expected_version;
      get diagnostics affected = row_count;
      if affected = 0 then
        raise exception 'This record changed since it was loaded. Refresh and try again.' using errcode = 'FF001';
      end if;
      select e.data into saved_data from public.finance_entities e
      where e.kind = row_kind and e.id = row_entity_id;
    end if;

    saved_docs := saved_docs || jsonb_build_array(saved_data);
  end loop;

  for effect_item in select value from jsonb_array_elements(coalesce(p_effects, '[]'::jsonb))
  loop
    effect_account_name := btrim(coalesce(effect_item ->> 'account', ''));
    effect_currency_code := upper(btrim(coalesce(effect_item ->> 'currency', '')));
    if effect_account_name = '' or effect_currency_code not in ('EUR', 'USD')
       or coalesce(btrim(coalesce(effect_item ->> 'delta', '')), '') !~ '^-?[0-9]+$' then
      raise exception 'invalid account balance effect' using errcode = 'FF002';
    end if;
    effect_delta_cents := (effect_item ->> 'delta')::bigint;
    if effect_delta_cents = 0 then
      continue;
    end if;

    -- The account entity is the row that carries the imported balance snapshot.
    -- Resolving an effect through (name, currency) is what ties a transaction
    -- to the account the user actually sees on the accounts screen.
    select a.id, a.data into effect_account_id, effect_account_data
    from public.finance_entities a
    where a.kind = 'account' and a.account = effect_account_name and a.currency = effect_currency_code
    for update;
    if effect_account_id is null then
      select a.id, a.data into effect_account_id, effect_account_data
      from public.finance_entities a
      where a.kind = 'account' and lower(a.account) = lower(effect_account_name) and a.currency = effect_currency_code
      for update;
    end if;
    if effect_account_id is null then
      raise exception 'Account % (%) does not exist.', effect_account_name, effect_currency_code using errcode = 'FF003';
    end if;

    effect_account_balance := coalesce(nullif(btrim(coalesce(effect_account_data ->> 'balanceCents', '')), '')::numeric, 0);
    update public.finance_entities as a set
      data = jsonb_set(effect_account_data, '{balanceCents}', to_jsonb(round(effect_account_balance + effect_delta_cents)::bigint), true),
      sync_version = a.sync_version + 1,
      updated_at = now()
    where a.kind = 'account' and a.id = effect_account_id;
  end loop;

  return saved_docs;
end;
$$;

revoke all on function public.finance_write_plan(jsonb, jsonb) from public, anon, authenticated;

-- Unkeyed write. Used when a client sends no idempotency key, which the public
-- contract documents as "a retried request creates a second record".
create or replace function public.finance_apply_write(p_writes jsonb, p_effects jsonb default '[]'::jsonb)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select public.finance_write_plan(p_writes, p_effects);
$$;

revoke all on function public.finance_apply_write(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.finance_apply_write(jsonb, jsonb) to service_role;

-- Exactly-once write. The idempotency claim, the entity writes, the account
-- balance effects, the audit entry and the stored response are ONE database
-- transaction, which is what makes a retry safe:
--   * a concurrent identical request blocks on the claim's primary key, then
--     replays the stored response instead of executing the financial effects;
--   * a different request reusing the key is rejected (FF010);
--   * a failed attempt rolls the claim back, so a corrected retry is never
--     blocked by a poisoned key.
create or replace function public.finance_apply_idempotent_write(
  p_key text,
  p_action text,
  p_request_hash text,
  p_writes jsonb,
  p_effects jsonb default '[]'::jsonb,
  p_response jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  claim finance_idempotency%rowtype;
  saved jsonb;
begin
  if btrim(coalesce(p_key, '')) = '' or btrim(coalesce(p_action, '')) = '' or btrim(coalesce(p_request_hash, '')) = '' then
    raise exception 'invalid idempotency claim' using errcode = 'FF000';
  end if;

  insert into public.finance_idempotency (key, action, request_hash, response, status)
  values (p_key, p_action, p_request_hash, null, 'pending')
  on conflict (key) do nothing;

  if not found then
    select * into claim from public.finance_idempotency where key = p_key for update;
    if claim.action <> p_action or claim.request_hash <> p_request_hash then
      raise exception 'This idempotency key was already used for a different request.' using errcode = 'FF010';
    end if;
    if claim.status = 'completed' then
      return jsonb_build_object('status', 'replayed', 'response', claim.response);
    end if;
    raise exception 'This request is already in progress.' using errcode = 'FF011';
  end if;

  saved := public.finance_write_plan(p_writes, p_effects);

  update public.finance_idempotency
     set status = 'completed', response = p_response, updated_at = now()
   where key = p_key;

  return jsonb_build_object('status', 'applied', 'response', p_response);
end;
$$;

revoke all on function public.finance_apply_idempotent_write(text, text, text, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.finance_apply_idempotent_write(text, text, text, jsonb, jsonb, jsonb) to service_role;

-- Atomic invoice sequence reservation. The settings document remains the single
-- source of truth, but concurrent invoice creation cannot reuse a number.
create or replace function public.finance_reserve_invoice_number()
returns table(prefix text, sequence integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  settings_data jsonb;
  current_sequence integer;
  current_prefix text;
begin
  select data into settings_data
    from public.finance_entities
   where kind = 'settings' and id = 'singleton'
   for update;

  if settings_data is null then
    insert into public.finance_entities (kind, id, data, status, search_text, sync_version, created_at, updated_at)
    values (
      'settings', 'singleton',
      jsonb_build_object(
        'ownerName', '', 'ownerEmail', '', 'businessName', '', 'businessAddress', '',
        'businessEmail', '', 'businessPhone', '', 'businessTaxId', '',
        'invoicePrefix', 'INV', 'invoiceNextNumber', 1, 'defaultCurrency', 'EUR',
        'defaultInvoiceDueDays', 14, 'defaultTaxRateBasisPoints', 0,
        'accountantMonthlyCents', 0, 'pensionReservePercent', 0,
        'taxReservePercent', 0, 'driveReceiptFolderId', '', 'locale', 'en',
        'syncVersion', 1
      ),
      'active', '', 1, now(), now()
    )
    on conflict (kind, id) do nothing;
    select data into settings_data
      from public.finance_entities
     where kind = 'settings' and id = 'singleton'
     for update;
  end if;

  current_sequence := greatest(1, coalesce(nullif(btrim(coalesce(settings_data ->> 'invoiceNextNumber', '')), '')::integer, 1));
  current_prefix := upper(coalesce(nullif(btrim(coalesce(settings_data ->> 'invoicePrefix', '')), ''), 'INV'));

  -- The counter is not client-visible state, so the row's optimistic-lock
  -- version is deliberately left alone: `settings:update` must not start
  -- failing with a version conflict just because invoices were created.
  update public.finance_entities
     set data = jsonb_set(data, '{invoiceNextNumber}', to_jsonb(current_sequence + 1), true),
         updated_at = now()
   where kind = 'settings' and id = 'singleton';

  return query select current_prefix, current_sequence;
end;
$$;

revoke all on function public.finance_reserve_invoice_number() from public, anon, authenticated;
grant execute on function public.finance_reserve_invoice_number() to service_role;

-- ─────────────────────────── reads ───────────────────────────

-- Distinct transaction filter values. Computed in the database so the gateway
-- never has to pull the whole ledger into Node to render dropdowns.
create or replace function public.finance_transaction_facets()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'accounts', coalesce((select jsonb_agg(value) from (select distinct account as value from public.finance_entities where kind = 'transaction' and account is not null order by account) a), '[]'::jsonb),
    'categories', coalesce((select jsonb_agg(value) from (select distinct category as value from public.finance_entities where kind = 'transaction' and category is not null order by category) c), '[]'::jsonb),
    'types', coalesce((select jsonb_agg(value) from (select distinct type as value from public.finance_entities where kind = 'transaction' and type is not null order by type) t), '[]'::jsonb),
    'months', coalesce((select jsonb_agg(value) from (select distinct month as value from public.finance_entities where kind = 'transaction' and month is not null order by month) m), '[]'::jsonb)
  );
$$;

revoke all on function public.finance_transaction_facets() from public, anon, authenticated;
grant execute on function public.finance_transaction_facets() to service_role;

-- Substring search across the indexed search_text column. Mirrors the gateway's
-- previous in-Node `toLowerCase().includes()` semantics, including the group
-- order of the public search response.
create or replace function public.finance_search(p_query text, p_limit integer default 20)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  needle text := lower(btrim(coalesce(p_query, '')));
  take integer := greatest(1, least(50, coalesce(p_limit, 20)));
  groups jsonb;
  group_list jsonb;
begin
  if needle = '' then
    return jsonb_build_object('groups', '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(item), '[]'::jsonb) into groups
  from (
    select jsonb_build_object(
      'kind', 'transaction',
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'kind', 'transaction',
          'id', t.id,
          'title', t.data ->> 'description',
          'subtitle', btrim(coalesce(t.data ->> 'account', '') || ' · ' || coalesce(t.data ->> 'category', ''), ' ·'),
          'amountCents', round(coalesce(nullif(btrim(coalesce(t.data ->> 'amount', '')), '')::numeric, 0) * 100),
          'currency', t.currency,
          'date', t.data ->> 'date'
        ) order by t.date desc nulls last, t.id desc)
        from (select id, data, date, currency from public.finance_entities
               where kind = 'transaction' and search_text like '%' || needle || '%'
               order by date desc nulls last, id desc limit take) t
      ), '[]'::jsonb)
    ) as item
    union all
    select jsonb_build_object(
      'kind', 'invoice',
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'kind', 'invoice',
          'id', i.id,
          'title', i.data ->> 'invoiceNumber',
          'subtitle', i.data ->> 'clientName',
          'amountCents', coalesce(nullif(btrim(coalesce(i.data ->> 'remainingCents', '')), '')::numeric, 0),
          'currency', i.currency,
          'date', i.data ->> 'issueDate'
        ) order by i.date desc nulls last, i.ref desc nulls last)
        from (select id, data, date, currency, ref from public.finance_entities
               where kind = 'invoice' and search_text like '%' || needle || '%'
               order by date desc nulls last, ref desc nulls last limit take) i
      ), '[]'::jsonb)
    )
    union all
    select jsonb_build_object(
      'kind', 'pending',
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'kind', 'pending',
          'id', p.id,
          'title', p.data ->> 'client',
          'subtitle', nullif(p.data ->> 'note', ''),
          'amountCents', coalesce(nullif(btrim(coalesce(p.data ->> 'amountCents', '')), '')::numeric, 0),
          'currency', p.currency,
          'date', p.data ->> 'addedAt'
        ) order by p.date desc nulls last, p.id desc)
        from (select id, data, date, currency from public.finance_entities
               where kind = 'pending' and search_text like '%' || needle || '%'
               order by date desc nulls last, id desc limit take) p
      ), '[]'::jsonb)
    )
    union all
    select jsonb_build_object(
      'kind', 'debt',
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'kind', 'debt',
          'id', d.id,
          'title', d.data ->> 'creditor',
          'subtitle', d.data ->> 'type',
          'amountCents', coalesce(nullif(btrim(coalesce(d.data ->> 'remainingAmountCents', '')), '')::numeric, 0),
          'currency', 'EUR'
        ) order by d.id)
        from (select id, data from public.finance_entities
               where kind = 'debt' and search_text like '%' || needle || '%'
               order by id limit take) d
      ), '[]'::jsonb)
    )
    union all
    select jsonb_build_object(
      'kind', 'client',
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'kind', 'client',
          'id', cl.id,
          'title', cl.data ->> 'name',
          'subtitle', nullif(cl.data ->> 'company', '')
        ) order by cl.id)
        from (select id, data from public.finance_entities
               where kind = 'client' and search_text like '%' || needle || '%'
               order by id limit take) cl
      ), '[]'::jsonb)
    )
  ) grouped;

  -- Empty groups are dropped so the public response never carries a group with
  -- zero items, exactly like the previous in-Node implementation.
  select coalesce(jsonb_agg(entry.value), '[]'::jsonb) into group_list
  from jsonb_array_elements(groups) as entry(value)
  where jsonb_array_length(entry.value -> 'items') > 0;

  return jsonb_build_object('groups', group_list);
end;
$$;

revoke all on function public.finance_search(text, integer) from public, anon, authenticated;
grant execute on function public.finance_search(text, integer) to service_role;
