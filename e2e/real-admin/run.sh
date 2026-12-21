#!/usr/bin/env bash
# Run in a clean Linux git archive with frozen Linux dependencies, once per revision.
set -euo pipefail
: "${COMMIT_SHA:?Set the archive revision}"
case ${1:-} in main|candidate) ;; *) exit 2 ;; esac
out=$(realpath "${2:?Existing evidence directory}")
test ! -e "$out/$1"
# Never use a developer checkout with local configuration or saved logins.
for f in .git .env* .dev.vars* e2e/.auth/*; do
  if [[ -e "$f" && "$f" != .env.example && "$f" != .dev.vars.example ]]; then exit 2; fi
done
mkdir "$out/$1"
image=mcr.microsoft.com/playwright:v1.66.0-noble@sha256:34fd38488e4367bb217f88795119f8f07eb2822ee8684d7f24d3430945319bbe
db=users-$(openssl rand -hex 8)
trap 'docker rm -fv "$db-auth" "$db-rest" "$db" >/dev/null 2>&1 || true' EXIT
export POSTGRES_PASSWORD=$(openssl rand -hex 24)
export GOTRUE_JWT_SECRET=$(openssl rand -hex 32)
export LOCAL_PASSWORD=$(openssl rand -hex 16)
docker run -d --network none --name "$db" -e POSTGRES_PASSWORD supabase/postgres:17.6.1.136 >/dev/null
net="container:$db"
sql() { docker exec -i "$db" psql -Xq -v ON_ERROR_STOP=1 -U postgres; }
for i in {1..60}; do
  if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 1
done
# Omit the unrelated external Stripe server, wrapper and foreign tables.
for f in supabase/migrations/*.sql; do
  sed '/^CREATE FOREIGN DATA WRAPPER/,/^ALTER FOREIGN TABLE .*"transfers" OWNER/d; /CREATE EXTENSION.*wrappers/d' "$f"
  echo
done | sql >/dev/null
printf "ALTER ROLE supabase_auth_admin PASSWORD '%s'; ALTER ROLE authenticator PASSWORD '%s';\n" "$POSTGRES_PASSWORD" "$POSTGRES_PASSWORD" | docker exec -i "$db" psql -Xq -v ON_ERROR_STOP=1 -U supabase_admin -d postgres
export GOTRUE_DB_DATABASE_URL="postgres://supabase_auth_admin:$POSTGRES_PASSWORD@127.0.0.1:5432/postgres?sslmode=disable"
export PGRST_DB_URI="postgres://authenticator:$POSTGRES_PASSWORD@127.0.0.1:5432/postgres"
export PGRST_JWT_SECRET=$GOTRUE_JWT_SECRET
docker run -d --name "$db-auth" --network "$net" -e GOTRUE_DB_DATABASE_URL -e GOTRUE_JWT_SECRET \
  -e GOTRUE_DB_DRIVER=postgres -e GOTRUE_API_HOST=127.0.0.1 -e GOTRUE_API_PORT=9999 \
  -e API_EXTERNAL_URL=http://127.0.0.1:54321 -e GOTRUE_SITE_URL=http://127.0.0.1:54321 \
  -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated -e GOTRUE_JWT_AUD=authenticated \
  -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true -e GOTRUE_MAILER_AUTOCONFIRM=true supabase/gotrue:v2.177.0 >/dev/null
docker run -d --name "$db-rest" --network "$net" -e PGRST_DB_URI -e PGRST_JWT_SECRET \
  -e PGRST_DB_ANON_ROLE=anon -e PGRST_SERVER_PORT=3001 postgrest/postgrest:v12.2.12 >/dev/null
docker run --rm --network "$net" -v "$PWD:/app" -w /app \
    -e COMMIT_SHA -e VITE_SUPABASE_URL=http://127.0.0.1:54321 -e VITE_SUPABASE_ANON_KEY=local-only \
    -e VITE_POSTHOG_KEY= -e VITE_APP_URL=http://127.0.0.1:54321 -e WRANGLER_SEND_METRICS=false \
    "$image" node node_modules/vite/bin/vite.js build
docker run --rm --network "$net" -e LOCAL_PASSWORD -v "$PWD/e2e/real-admin:/suite:ro" "$image" node /suite/signup.mjs
sql <<'SQL'
UPDATE public.profiles SET admin_role='super_admin', created_at='2024-01-01', last_active='2024-01-02'
WHERE email='admin@example.invalid';
UPDATE public.profiles SET created_at='2024-02-01', last_active='2024-02-02'
WHERE email='member@example.invalid';
SQL
docker run --rm --network "$net" -v "$PWD:/app" -w /app -v "$out:/proof" \
  -e COMMIT_SHA -e LOCAL_PASSWORD -e SIDE="$1" -e SHELL_REFLOW -e WRANGLER_SEND_METRICS=false \
  "$image" node node_modules/playwright/cli.js test -c e2e/real-admin/config.ts
