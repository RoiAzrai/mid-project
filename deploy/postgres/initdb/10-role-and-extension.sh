#!/usr/bin/env bash
# Runs once, as the Postgres superuser, when the data volume is empty (the image's entrypoint does this).
# Creates the app's owner role (not a superuser), the database it owns, and the `vector` extension, which only
# a superuser may create in this image (decision 55(h)). The app never creates it.
# The password is read from the environment by psql itself: it is never an argument and never printed.
set -euo pipefail

: "${POSTGRES_USER:?}" "${AI_DB_USER:?}" "${AI_DB_PASSWORD:?}" "${AI_DB_NAME:?}"
name_ok='^[a-z][a-z0-9_]{0,62}$'
[[ $AI_DB_USER =~ $name_ok && $AI_DB_NAME =~ $name_ok ]] || { echo "AI_DB_USER and AI_DB_NAME must be lowercase letters, digits and _" >&2; exit 1; }
[[ $AI_DB_USER != "$POSTGRES_USER" ]] || { echo "AI_DB_USER must not be the superuser" >&2; exit 1; }

psql -v ON_ERROR_STOP=1 --no-psqlrc --username "$POSTGRES_USER" --dbname postgres <<'SQL'
\getenv db_user AI_DB_USER
\getenv db_name AI_DB_NAME
\getenv db_password AI_DB_PASSWORD
-- The statement below holds the password as text: keep it out of the server log, also if it fails.
SET log_statement = 'none';
SET log_min_error_statement = 'panic';
CREATE ROLE :"db_user" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'db_password';
CREATE DATABASE :"db_name" OWNER :"db_user";
REVOKE ALL ON DATABASE :"db_name" FROM PUBLIC;
-- Not quoted: the name was checked above in bash (^[a-z][a-z0-9_]{0,62}$), so it needs no quotes and holds
-- no character that psql or SQL treats specially.
\connect :db_name
CREATE EXTENSION IF NOT EXISTS vector;
SQL
echo "pgvector init: role, database and extension created"
