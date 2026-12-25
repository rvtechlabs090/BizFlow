-- Creates the BizOS database roles and database.
-- Run as a superuser with psql variables:
--   psql -v migrator_password=... -v app_password=... -v db_name=bizos -f roles.sql
-- Passwords are never stored in this file.
-- bizos_migrator: owns the schema, may create databases (integration tests). Not superuser, no BYPASSRLS.
-- bizos_app: runtime role. Not owner, no BYPASSRLS, no CREATEDB.
CREATE ROLE bizos_migrator LOGIN CREATEDB NOSUPERUSER NOBYPASSRLS PASSWORD :'migrator_password';
CREATE ROLE bizos_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD :'app_password';
SELECT format('CREATE DATABASE %I OWNER bizos_migrator', :'db_name') \gexec
