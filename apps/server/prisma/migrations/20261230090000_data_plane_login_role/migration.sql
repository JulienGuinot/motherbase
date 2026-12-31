-- The role the data plane (REST, storage policies, realtime) connects as, in
-- place of the superuser. The API gives it a password and its few grants at
-- startup (lib/login-role.ts); it is created here so that it exists before any
-- backup naming it in a GRANT is restored.
DO $$ BEGIN
  CREATE ROLE motherbase_api NOLOGIN NOINHERIT;
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
END $$;
