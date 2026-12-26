-- Webhooks and realtime used to hear only the writes made through the REST API.
-- These statement triggers hear the others: an rpc() function, a trigger, a cron
-- job, the SQL editor, a direct connection.
--
-- They queue into the realtime outbox, in the transaction of the write, and only
-- for a table somebody listens to.

-- Tables with a connected realtime subscriber. Kept by the API, which empties it
-- when it starts.
CREATE TABLE "platform"."realtime_watched_tables" (
  "model" text PRIMARY KEY
);
ALTER TABLE "platform"."realtime_watched_tables" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "platform"."realtime_watched_tables" FROM PUBLIC, anon, authenticated, service_role;

-- Null: queued by the API, payload ready to send. Otherwise queued by the
-- triggers below, whose payload is the raw row.
ALTER TABLE "platform"."realtime_outbox"
  ADD COLUMN "destination" text CHECK ("destination" IN ('realtime', 'webhook')),
  -- Several statements of one transaction share "createdAt".
  ADD COLUMN "ordinal" bigserial;
REVOKE ALL ON SEQUENCE "platform"."realtime_outbox_ordinal_seq" FROM PUBLIC, anon, authenticated, service_role;

-- A session's time zone must not shift the UTC timestamps the worker compares.
ALTER FUNCTION "realtime"."send"(jsonb, text, text, boolean) SET timezone TO 'UTC';

CREATE FUNCTION "platform"."capture_table_events"() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog
  SET timezone TO 'UTC'
  AS $$
DECLARE
  -- A partition speaks for the table it belongs to.
  root oid := coalesce(pg_partition_root(TG_RELID)::oid, TG_RELID);
  table_name text;
  event_model text;
  event_action text := CASE TG_OP WHEN 'INSERT' THEN 'created' WHEN 'UPDATE' THEN 'updated' ELSE 'deleted' END;
  destinations text[];
  row_count bigint;
BEGIN
  -- The REST API announces its own statement (see capture_rest_write). What that
  -- statement's triggers write runs deeper, and is announced here.
  IF pg_trigger_depth() = 1 AND EXISTS (
    SELECT 1 FROM "platform"."rest_write_requests"
    WHERE "backend" = pg_backend_pid() AND "transaction" = txid_current()
      AND "relation" IN (TG_RELID::bigint, root::bigint)
  ) THEN
    RETURN NULL;
  END IF;

  SELECT relname INTO table_name FROM pg_class WHERE oid = root;
  event_model := lower(table_name);
  destinations := ARRAY(
    SELECT 'realtime' WHERE EXISTS (
      SELECT 1 FROM "platform"."realtime_watched_tables" WHERE "model" = event_model
    )
    UNION ALL
    SELECT 'webhook' WHERE EXISTS (
      SELECT 1 FROM "platform"."webhooks", unnest("events") AS spec
      WHERE "enabled" AND lower(btrim(spec)) IN (
        '*', event_model || '.*', '*.' || event_action, event_model || '.' || event_action
      )
    )
  );
  IF cardinality(destinations) = 0 THEN
    RETURN NULL;
  END IF;

  -- An event must never be able to fail the write it describes.
  BEGIN
    SELECT count(*) INTO row_count FROM changed;
    IF row_count > 10000 THEN
      RAISE WARNING 'Motherbase sent no event for this statement: it changed % rows of "%", and the limit is 10000',
        row_count, table_name;
      RETURN NULL;
    END IF;
    INSERT INTO "platform"."realtime_outbox"
      ("id", "model", "dbName", "action", "payloads", "destination", "updatedAt")
    SELECT gen_random_uuid()::text, table_name, table_name, event_action,
           jsonb_agg(numbered.row_data ORDER BY numbered.position), destination, now()
    FROM (
      SELECT to_jsonb(changed) AS row_data, row_number() OVER () AS position FROM changed
    ) numbered
    CROSS JOIN unnest(destinations) AS destination
    GROUP BY (numbered.position - 1) / 100, destination
    ORDER BY (numbered.position - 1) / 100;
    PERFORM pg_notify('realtime_outbox', '');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Motherbase sent no event for a change to "%": %', table_name, SQLERRM;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION "platform"."capture_table_events"() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION "platform"."attach_table_events"(target oid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  relation_name text;
BEGIN
  -- Partitions included: a statement trigger fires for the table the statement names.
  SELECT format('%I.%I', n.nspname, c.relname) INTO relation_name
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.oid = target AND n.nspname = 'public' AND c.relkind IN ('r', 'p');
  IF relation_name IS NULL OR EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgrelid = target AND tgname = 'motherbase_events_insert'
  ) THEN
    RETURN;
  END IF;
  EXECUTE format('CREATE TRIGGER motherbase_events_insert AFTER INSERT ON %s
    REFERENCING NEW TABLE AS changed
    FOR EACH STATEMENT EXECUTE FUNCTION platform.capture_table_events()', relation_name);
  EXECUTE format('CREATE TRIGGER motherbase_events_update AFTER UPDATE ON %s
    REFERENCING NEW TABLE AS changed
    FOR EACH STATEMENT EXECUTE FUNCTION platform.capture_table_events()', relation_name);
  EXECUTE format('CREATE TRIGGER motherbase_events_delete AFTER DELETE ON %s
    REFERENCING OLD TABLE AS changed
    FOR EACH STATEMENT EXECUTE FUNCTION platform.capture_table_events()', relation_name);
END;
$$;
REVOKE ALL ON FUNCTION "platform"."attach_table_events"(oid) FROM PUBLIC, anon, authenticated, service_role;

DO $$
DECLARE target oid;
BEGIN
  FOR target IN SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
  LOOP
    PERFORM platform.attach_table_events(target);
  END LOOP;
END;
$$;

-- Tables created from now on, by the event trigger that already serves the REST capture.
CREATE OR REPLACE FUNCTION platform.attach_rest_write_capture_on_ddl() RETURNS event_trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE command record;
BEGIN
  FOR command IN SELECT * FROM pg_event_trigger_ddl_commands()
    WHERE classid = 'pg_class'::regclass AND objsubid = 0
  LOOP
    PERFORM platform.attach_rest_write_capture(command.objid);
    PERFORM platform.attach_table_events(command.objid);
  END LOOP;
END;
$$;
