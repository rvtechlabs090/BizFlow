-- Extensions needed by the schema (citext for emails, btree_gist for exclusion constraints).
CREATE EXTENSION IF NOT EXISTS citext;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint
-- Objects later created by bizos_migrator are usable (but not ownable) by the app role.
ALTER DEFAULT PRIVILEGES FOR ROLE bizos_migrator IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO bizos_app;--> statement-breakpoint
ALTER DEFAULT PRIVILEGES FOR ROLE bizos_migrator IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO bizos_app;
