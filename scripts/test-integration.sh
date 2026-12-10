#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
NAME="reebok-bot-test-$$"
TEST_FILES="$(mktemp -d)"
export PRIVATE_UPLOAD_DIR="$TEST_FILES/private"
mkdir -p "$PRIVATE_UPLOAD_DIR" public/uploads
PUBLIC_FIXTURE="$(mktemp -d public/uploads/r1-test-XXXXXX)"
export TEST_LEGACY_PUBLIC_URL="/${PUBLIC_FIXTURE#public/}/fixture.txt"
printf '%s' 'synthetic retired document' > "$PUBLIC_FIXTURE/fixture.txt"
cleanup() { rm -rf -- "$TEST_FILES" "$PUBLIC_FIXTURE"; docker rm -fv "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker run -d --name "$NAME" -e POSTGRES_USER=reebok_test -e POSTGRES_PASSWORD=local-test-only -e POSTGRES_DB=reebok_bot_test -p 127.0.0.1::5432 postgres:16-alpine >/dev/null
for i in {1..30}; do
  if docker exec "$NAME" pg_isready -U reebok_test >/dev/null 2>&1; then break; fi
  sleep 1
done
PORT="$(docker port "$NAME" 5432/tcp | sed 's/.*://')"
export DATABASE_URL="postgresql://reebok_test:local-test-only@127.0.0.1:${PORT}/reebok_bot_test"
export TEST_DATABASE_URL="$DATABASE_URL"
export SESSION_SECRET="isolated-telegram-integration-session-secret"
export CRON_SECRET="isolated-telegram-integration-cron-secret"
export APP_BASE_URL="http://127.0.0.1:3119"
export APP_RELEASE="isolated-integration-test"
export SMTP_HOST="" SMTP_PORT="" SMTP_USER="" SMTP_PASS="" APPROVER_EMAILS=""
export GOOGLE_SERVICE_ACCOUNT_EMAIL="" GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY=""
export ALLOW_DEV_AUTH_HEADERS=false
export TELEGRAM_BOT_TOKEN="local-test-token-never-sent" TELEGRAM_BOT_USERNAME="reebok_test_bot"
export TELEGRAM_WEBHOOK_SECRET="local_test_webhook_secret_32_characters_long"
# Rehearse the actual additive SQL against the preceding schema, not just an empty DB.
awk '/^model PrivateDocument \{/ { skip=1 } !skip { print } skip && /^}/ { skip=0 }' prisma/schema.prisma > "$TEST_FILES/before.prisma"
npx prisma db push --schema "$TEST_FILES/before.prisma" --skip-generate
npx prisma db execute --schema prisma/schema.prisma --file scripts/sql/release-1-private-documents.sql
npx prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --exit-code
npm run build
npx tsx --test tests/bot.integration.ts
