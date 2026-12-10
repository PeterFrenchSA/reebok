#!/usr/bin/env bash
# Local disposable smoke test only. No production settings, host ports, host mounts, or external services.
set -euo pipefail
IMAGE="${1:?Pass an already-built local release image tag}"
docker image inspect "$IMAGE" >/dev/null
platform="$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$IMAGE")"
scope="reebok-r1-test-$$-$RANDOM"
net="$scope-net"; vol="$scope-data"; pg="$scope-db"; app="$scope-app"
cleanup() {
  docker rm -fv "$app" "$pg" >/dev/null 2>&1 || true
  docker volume rm "$vol" >/dev/null 2>&1 || true
  docker network rm "$net" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker network create --internal "$net" >/dev/null
docker volume create "$vol" >/dev/null
docker run -d --network "$net" --name "$pg" -e POSTGRES_PASSWORD=fixture -e POSTGRES_DB=fixture postgres:16-alpine >/dev/null
for _ in $(seq 1 30); do docker exec "$pg" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
common=(--platform "$platform" --network "$net" -v "$vol:/app/private-uploads"
  -e "DATABASE_URL=postgresql://postgres:fixture@$pg:5432/fixture"
  -e "SESSION_SECRET=isolated-image-fixture-never-used-in-production" -e APP_RELEASE=local-image-test)
docker run --rm "${common[@]}" -u 0 "$IMAGE" chown 1000:1000 /app/private-uploads
if docker run --rm --platform "$platform" --network none "$IMAGE" node scripts/check-storage.mjs >/dev/null 2>&1; then
  echo "Candidate unexpectedly accepted missing private mount"; exit 1
fi
docker run --rm "${common[@]}" "$IMAGE" sh -ec '
  test "$(id -u)" = 1000 && ! command -v npm && ! command -v yarn
  test ! -d node_modules/eslint
  test -z "$(find /app /opt /usr/local/lib -type d \( -path "*/node_modules/unzipper" -o -path "*/node_modules/tar" \) -print -quit)"
  node ./node_modules/prisma/build/index.js db push --skip-generate'
docker run --rm "${common[@]}" --tmpfs /legacy-uploads:ro -e LEGACY_UPLOAD_DIR=/legacy-uploads "$IMAGE" node --import tsx scripts/migrate-documents.ts --verify
docker run -d --name "$app" "${common[@]}" "$IMAGE" >/dev/null
for _ in $(seq 1 40); do
  if docker exec "$app" node -e 'fetch("http://127.0.0.1:3000/api/health").then(r=>r.json()).then(j=>process.exit(j.ok && j.release==="local-image-test"?0:1)).catch(()=>process.exit(1))' >/dev/null 2>&1; then
    docker exec "$app" node -e 'fetch("http://127.0.0.1:3000/uploads/retired.txt").then(r=>process.exit(r.status===404?0:1))'
    echo "PASS: local runtime inventory, mount guard, schema CLI, migration CLI, DB-backed health and retired route."
    exit 0
  fi
  sleep 1
done
docker logs --tail 20 "$app"; exit 1
