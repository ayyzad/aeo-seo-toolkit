-- The action ledger in Postgres (Neon; DATABASE_URL in .env or the environment).
-- Idempotent: `npm run ledger -- db-init` applies it, and re-running it is safe.
-- Each action is stored whole as `doc` (the same object actions.json held); the generated columns
-- are there to filter and read it in SQL, never to write. `rev` counts saves of a row: a save names
-- the rev it loaded, so two runs editing the same action cannot overwrite each other.

create table if not exists ledger_actions (
  site        text        not null,
  id          text        not null,
  doc         jsonb       not null,
  rev         integer     not null default 1,
  updated_at  timestamptz not null default now(),
  updated_by  text,
  status      text generated always as (doc->>'status') stored,
  kind        text generated always as (doc->>'kind') stored,
  tactic      text generated always as (doc->>'tactic') stored,
  priority    text generated always as (doc->>'priority') stored,
  execution   text generated always as (doc->>'execution') stored,
  created     text generated always as (doc->>'createdAt') stored,
  primary key (site, id)
);
create index if not exists ledger_actions_site_status on ledger_actions (site, status);

-- Every insert, update and delete with the whole action before and after: the history git used to keep.
create table if not exists ledger_changes (
  seq        bigint generated always as identity primary key,
  site       text        not null,
  action_id  text        not null,
  at         timestamptz not null default now(),
  by         text,
  command    text,
  op         text        not null check (op in ('insert', 'update', 'delete')),
  before     jsonb,
  after      jsonb
);
create index if not exists ledger_changes_action on ledger_changes (site, action_id, seq);

-- What `learn` writes: the tactic track record (doc, read by the ontology and prioritize) and its readable notes.
create table if not exists ledger_learnings (
  site        text        primary key,
  doc         jsonb       not null,
  md          text,
  updated_at  timestamptz not null default now()
);

-- One save, all or nothing. p_upserts: [{id, rev, doc}] (rev null = a new action); p_deletes: [{id, rev}].
-- A row whose rev moved since it was loaded aborts the whole save (SQLSTATE 40001): load again and re-run.
create or replace function ledger_save(p_site text, p_upserts jsonb, p_deletes jsonb, p_by text, p_command text)
returns jsonb language plpgsql as $$
declare
  r jsonb;
  cur ledger_actions%rowtype;
  n_ins int := 0; n_upd int := 0; n_del int := 0;
begin
  for r in select * from jsonb_array_elements(coalesce(p_deletes, '[]'::jsonb)) loop
    delete from ledger_actions where site = p_site and id = r->>'id' and rev = (r->>'rev')::int returning * into cur;
    if not found then
      raise exception 'ledger conflict: % was changed or removed by another run after this one loaded it', r->>'id' using errcode = '40001';
    end if;
    insert into ledger_changes (site, action_id, by, command, op, before, after) values (p_site, cur.id, p_by, p_command, 'delete', cur.doc, null);
    n_del := n_del + 1;
  end loop;
  for r in select * from jsonb_array_elements(coalesce(p_upserts, '[]'::jsonb)) loop
    if jsonb_typeof(r->'rev') is distinct from 'number' then
      insert into ledger_actions (site, id, doc, updated_by) values (p_site, r->>'id', r->'doc', p_by) on conflict (site, id) do nothing;
      if not found then
        raise exception 'ledger conflict: % was added by another run after this one loaded the ledger', r->>'id' using errcode = '40001';
      end if;
      insert into ledger_changes (site, action_id, by, command, op, before, after) values (p_site, r->>'id', p_by, p_command, 'insert', null, r->'doc');
      n_ins := n_ins + 1;
    else
      select * into cur from ledger_actions where site = p_site and id = r->>'id' and rev = (r->>'rev')::int for update;
      if not found then
        raise exception 'ledger conflict: % was changed or removed by another run after this one loaded it', r->>'id' using errcode = '40001';
      end if;
      update ledger_actions set doc = r->'doc', rev = rev + 1, updated_at = now(), updated_by = p_by where site = p_site and id = cur.id;
      insert into ledger_changes (site, action_id, by, command, op, before, after) values (p_site, cur.id, p_by, p_command, 'update', cur.doc, r->'doc');
      n_upd := n_upd + 1;
    end if;
  end loop;
  return jsonb_build_object('inserted', n_ins, 'updated', n_upd, 'deleted', n_del);
end $$;
