#!/bin/sh
# -----------------------------------------------------------------------------
# Docker test of the image, with the sandbox constraints of Gladys. Creates
# only gladys-test-gsm-modem* resources, publishes no port, removes them all
# at the end. Needs docker (prefix with `sg docker -c` if the group is new).
#
#   1. the image starts without Gladys: the connection to the core fails
#      cleanly (no crash loop, no secret in the logs);
#   2. the code of the image, in the locked container, against the fake modem
#      behind a real pseudo-terminal and socat (bridge.sh), with a SIM PIN.
# -----------------------------------------------------------------------------
set -eu
cd "$(dirname "$0")/.."
NAME=gladys-test-gsm-modem
SANDBOX="--cap-drop ALL --security-opt no-new-privileges --read-only --memory 256m --pids-limit 256"

cleanup() {
  docker rm -f "$NAME" "$NAME-bridge" "$NAME-e2e" >/dev/null 2>&1 || true
  docker network rm "$NAME" >/dev/null 2>&1 || true
  docker volume rm "$NAME-data" >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup

docker build -q -t "$NAME" . >/dev/null
docker network create "$NAME" >/dev/null
docker volume create "$NAME-data" >/dev/null

echo "== 1. Without Gladys"
docker run -d --name "$NAME" --network "$NAME" $SANDBOX -v "$NAME-data:/data" \
  -e GLADYS_HOST_API_URL=http://gladys-test-gsm-modem-nowhere:1443 \
  -e GLADYS_INTEGRATION_TOKEN=secret-token-for-the-test \
  -e GLADYS_INTEGRATION_SELECTOR=ext-gsm-modem "$NAME" >/dev/null
sleep 8
docker logs "$NAME" 2>&1 | tail -5
if docker logs "$NAME" 2>&1 | grep -q secret-token-for-the-test; then
  echo "FAIL: the token is in the logs"; exit 1
fi
docker inspect -f 'status={{.State.Status}} restarts={{.RestartCount}} exit={{.State.ExitCode}}' "$NAME"
docker run --rm --entrypoint node $SANDBOX "$NAME" -e "await import('/app/src/app.js'); console.log('src/app.js imports in the image')"

echo "== 2. Against the fake modem on a pty behind socat"
docker run -d --name "$NAME-bridge" --network "$NAME" -e FAKE_PIN=4321 \
  -v "$PWD:/repo:ro" --entrypoint sh mirror.gcr.io/library/node:24-alpine \
  -c 'apk add --no-cache socat >/dev/null && sh /repo/e2e/bridge.sh' >/dev/null
for i in $(seq 1 60); do
  docker exec "$NAME-bridge" sh -c 'nc -z 127.0.0.1 2001' 2>/dev/null && break
  sleep 1
done
docker run --name "$NAME-e2e" --network "$NAME" $SANDBOX -v "$NAME-data:/data" \
  -v "$PWD/e2e/e2e.mjs:/app/e2e.mjs:ro" -e FAKE_PIN=4321 \
  -e BRIDGE_HOST="$NAME-bridge" --entrypoint node "$NAME" /app/e2e.mjs
docker stats --no-stream --format 'memory at rest (without Gladys): {{.MemUsage}}' "$NAME"
