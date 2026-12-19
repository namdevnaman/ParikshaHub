#!/usr/bin/env bash
set -Eeuo pipefail
cd /app

# Everything below is isolated, disposable demonstration state. Only the
# gateway port is exposed by Render. Generate unique application secrets.
runtime_dir="$(mktemp -d /tmp/pariksha-demo.XXXXXX)"
chmod 755 "$runtime_dir"
export DEMO_READY_FILE="$runtime_dir/ready"
export PORT="${PORT:-10000}"
export PUBLIC_ORIGIN="${PUBLIC_ORIGIN:-${RENDER_EXTERNAL_URL:-http://localhost:$PORT}}"
export DEMO_MODE=true
export SEED_CANDIDATES="${SEED_CANDIDATES:-6}"
export DEMO_PUBLISH="${DEMO_PUBLISH:-true}"
export DB_POOL_MAX=8
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=160 --max-semi-space-size=4}"
export LOG_PRETTY=false
export GOMAXPROCS=1
export GOMEMLIMIT=45MiB
for key in AUTH_SECRET SERVICE_TOKEN PAYMENT_SIM_SECRET VENDOR_SIM_SECRET WEBHOOK_BASE_SECRET; do
  if [[ -z "${!key:-}" ]]; then
    printf -v "$key" '%s' "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
  fi
  export "$key"
done
export DATABASE_URL="postgres://postgres@127.0.0.1:5432/pariksha"
export RABBITMQ_URL="amqp://guest:guest@127.0.0.1:5672"
export REDIS_URL="redis://127.0.0.1:6379"
export S3_ENDPOINT="http://127.0.0.1:8333"
export S3_ACCESS_KEY=pariksha
export S3_SECRET_KEY=pariksha123
export APPLICATION_URL=http://127.0.0.1:4001
export PAYMENT_URL=http://127.0.0.1:4002
export EXAMINATION_URL=http://127.0.0.1:4003
export ASSESSMENT_URL=http://127.0.0.1:4004
export RESULT_URL=http://127.0.0.1:4005
export NOTIFICATION_URL=http://127.0.0.1:4006
export PAYMENT_SIM_URL=http://127.0.0.1:4100
export VENDOR_SIM_URL=http://127.0.0.1:4101
export HUB_SIM_URL=http://127.0.0.1:4102
export DEPARTMENT_SIM_URL=http://127.0.0.1:4103
export WORKERS_URL=http://127.0.0.1:4110
export WORKER_PORT=4110

pg_bin="$(dirname "$(find /usr/lib/postgresql -name initdb -print -quit)")"
mkdir -p "$runtime_dir/pg" "$runtime_dir/socket" "$runtime_dir/rabbit" "$runtime_dir/files"
chown postgres:postgres "$runtime_dir/pg" "$runtime_dir/socket"
chown rabbitmq:rabbitmq "$runtime_dir/rabbit"
runuser -u postgres -- "$pg_bin/initdb" --auth=trust --username=postgres -D "$runtime_dir/pg" > "$runtime_dir/postgres-init.log"
runuser -u postgres -- "$pg_bin/pg_ctl" -D "$runtime_dir/pg" -l "$runtime_dir/pg/server.log" \
  -o "-h 127.0.0.1 -k $runtime_dir/socket -c shared_buffers=16MB -c max_connections=16 -c work_mem=1MB -c maintenance_work_mem=8MB -c max_wal_size=128MB" -w start
"$pg_bin/createdb" -h 127.0.0.1 -U postgres pariksha
node render-compiled/scripts/migrate.js

export RABBITMQ_MNESIA_BASE="$runtime_dir/rabbit/mnesia"
export RABBITMQ_LOG_BASE="$runtime_dir/rabbit/log"
export RABBITMQ_CONFIG_FILE="$runtime_dir/rabbitmq.conf"
export RABBITMQ_NODENAME=rabbit@localhost
export RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS="+S 1:1 +A 2 +SDio 1 +SDcpu 1"
cat > "$RABBITMQ_CONFIG_FILE" <<'CONF'
listeners.tcp.1 = 127.0.0.1:5672
vm_memory_high_watermark.absolute = 128MiB
disk_free_limit.absolute = 16MB
log.console.level = warning
CONF
runuser -u rabbitmq -- rabbitmq-server > "$runtime_dir/rabbitmq.log" 2>&1 &
rabbit_pid=$!
redis-server --bind 127.0.0.1 --save "" --appendonly no --protected-mode yes > "$runtime_dir/redis.log" 2>&1 &
redis_pid=$!
weed server -dir="$runtime_dir/files" -ip=127.0.0.1 -ip.bind=127.0.0.1 -s3 -s3.port=8333 -master.volumeSizeLimitMB=64 > "$runtime_dir/weed.log" 2>&1 &
weed_pid=$!

wait_port() {
  for ((attempt = 0; attempt < 240; attempt++)); do
    if (echo >/dev/tcp/127.0.0.1/"$1") 2>/dev/null; then return 0; fi
    sleep 1
  done
  echo "Timed out waiting for port $1" >&2
  return 1
}
echo "Waiting for embedded RabbitMQ"
wait_port 5672 || { tail -40 "$runtime_dir/rabbitmq.log"; exit 1; }
echo "RabbitMQ is ready; waiting for Redis and object storage"
wait_port 6379
wait_port 8333 || { tail -40 "$runtime_dir/weed.log"; exit 1; }

echo "Data stores ready; launching ParikshaHub"
node deploy/render/launch.cjs &
app_pid=$!
cleanup() {
  kill "$app_pid" "$rabbit_pid" "$redis_pid" "$weed_pid" 2>/dev/null || true
  runuser -u postgres -- "$pg_bin/pg_ctl" -D "$runtime_dir/pg" -m fast stop >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 143' TERM INT
# The platform must restart if any of its essential processes exits.
wait -n "$app_pid" "$rabbit_pid" "$redis_pid" "$weed_pid"
exit 1
