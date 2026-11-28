#!/usr/bin/env bash
#
# setup-lumiere.sh — install Lumiere next to NexCart (same server, user `nexcart`, PM2 + nginx).
# Run as root:   bash setup-lumiere.sh            (safe to re-run: existing .env files and DB are kept)
#
# What it does: checks → database → clone/pull + build as `nexcart` → .env files → PM2 → nginx.
# What it does NOT do: touch NexCart's .env, ecosystem.config.js or nginx files, or DNS.
# It stops at the first problem and says what to fix.

set -euo pipefail

BASE="${LUMIERE_BASE:-/var/www/lumiere}"
NEXCART_ENV="${NEXCART_ENV:-/var/www/nexcart/saas-store-backend/.env}"
RUN_USER="${RUN_USER:-nexcart}"
GH="${GH_OWNER:-ramin8895}"
HOST="${LUMIERE_HOST:-lumiere.nexcart.ir}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
API="$BASE/lumiere_v2_backend"
WEB="$BASE/lumiere_v2_front"
as_user() { sudo -u "$RUN_USER" -H "$@"; }
say() { printf '\n>>> %s\n' "$*"; }
die() { printf '\n!!! %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "run as root"

say "1/7 checks"
id "$RUN_USER" >/dev/null 2>&1 || die "user $RUN_USER does not exist"
command -v node >/dev/null || die "node not found"
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"; NODE_MINOR="$(node -p 'process.versions.node.split(".")[1]')"
{ [ "$NODE_MAJOR" -gt 20 ] || { [ "$NODE_MAJOR" = 20 ] && [ "$NODE_MINOR" -ge 6 ]; }; } || die "node >= 20.6 needed for --env-file (have $(node -v))"
for c in psql nginx openssl git npm; do command -v "$c" >/dev/null || die "$c not found"; done
as_user pm2 -v >/dev/null 2>&1 || die "pm2 not available for $RUN_USER"
[ -f /etc/nginx/snippets/nexcart-security.conf ] && [ -f /etc/nginx/snippets/nexcart-guard.conf ] && [ -f /etc/nginx/snippets/nexcart-proxy.conf ] \
  || die "nginx snippets nexcart-{security,guard,proxy}.conf are missing in /etc/nginx/snippets"
[ -f /etc/letsencrypt/live/nexcart.ir-wildcard/fullchain.pem ] || die "wildcard certificate not found (/etc/letsencrypt/live/nexcart.ir-wildcard)"
ss -ltn | grep -qE '[:.]4100\s' && ! as_user pm2 describe lumiere-api >/dev/null 2>&1 && die "port 4100 is already used by something else"
ss -ltn | grep -qE '[:.]3003\s' && ! as_user pm2 describe lumiere-web >/dev/null 2>&1 && die "port 3003 is already used by something else"
echo "ok (node $(node -v))"

say "2/7 shared secret"
SECRET=""
[ -f "$API/.env" ] && SECRET="$(grep -E '^LUMIERE_SYNC_SECRET=' "$API/.env" | head -1 | cut -d= -f2- || true)"
[ -z "$SECRET" ] && [ -f "$NEXCART_ENV" ] && SECRET="$(grep -E '^LUMIERE_SYNC_SECRET=' "$NEXCART_ENV" | head -1 | cut -d= -f2- | tr -d '"' || true)"
NEED_NEXCART_SECRET=0
if [ -z "$SECRET" ]; then SECRET="$(openssl rand -hex 32)"; NEED_NEXCART_SECRET=1; echo "generated a new secret (must be added to NexCart's .env, see the end)"; else echo "using the existing secret"; fi

say "3/7 database"
if ! sudo -u postgres psql -tAc "select 1 from pg_roles where rolname='lumiere'" | grep -q 1; then
  DB_PASS="$(openssl rand -hex 16)"
  sudo -u postgres psql -v ON_ERROR_STOP=1 -c "create user lumiere with password '$DB_PASS'"
  echo "created role lumiere"
else
  DB_PASS=""; echo "role lumiere exists"
fi
sudo -u postgres psql -tAc "select 1 from pg_database where datname='lumiere'" | grep -q 1 \
  || sudo -u postgres psql -v ON_ERROR_STOP=1 -c "create database lumiere owner lumiere"
sudo -u postgres psql -v ON_ERROR_STOP=1 lumiere -c "create extension if not exists pg_trgm"

say "4/7 code + build (as $RUN_USER)"
mkdir -p "$BASE"; chown "$RUN_USER":"$RUN_USER" "$BASE"
for r in lumiere_v2_backend lumiere_v2_front; do
  if [ -d "$BASE/$r/.git" ]; then as_user git -C "$BASE/$r" pull --ff-only
  else as_user git clone "https://github.com/$GH/$r.git" "$BASE/$r" \
    || die "git clone failed. The $RUN_USER git credentials must also cover the new repos $GH/lumiere_v2_backend and $GH/lumiere_v2_front"; fi
done

say "5/7 .env files"
if [ ! -f "$API/.env" ]; then
  [ -n "$DB_PASS" ] || die "role lumiere exists but $API/.env does not: create .env by hand (DATABASE_URL) and re-run"
  umask 077
  cat > "$API/.env" <<ENV
PORT=4100
BIND_HOST=127.0.0.1
DATABASE_URL=postgresql://lumiere:${DB_PASS}@127.0.0.1:5432/lumiere
AUTO_MIGRATE=true
SITE_NAME=لومیر
SITE_URL=https://${HOST}
UTM_SOURCE=lumiere
NEXCART_FEED_URL=http://127.0.0.1:4000/api/lumiere/sync
LUMIERE_SYNC_SECRET=${SECRET}
SYNC_ENABLED=true
SYNC_INTERVAL_MINUTES=15
MIN_SHOP_PRODUCTS=3
HASH_SALT=$(openssl rand -hex 16)
ENV
  chown "$RUN_USER":"$RUN_USER" "$API/.env"; chmod 600 "$API/.env"; echo "wrote $API/.env"
else echo "$API/.env exists, kept"; fi
if [ ! -f "$WEB/.env.local" ]; then
  umask 077
  cat > "$WEB/.env.local" <<ENV
LUMIERE_API_URL=http://127.0.0.1:4100/api
SITE_NAME=لومیر
SITE_URL=https://${HOST}
SITE_TAGLINE=مقایسه‌ی قیمت و خرید از فروشگاه‌های اینترنتی
ENAMAD_ID=
ENAMAD_CODE=
ENV
  chown "$RUN_USER":"$RUN_USER" "$WEB/.env.local"; chmod 600 "$WEB/.env.local"; echo "wrote $WEB/.env.local"
else echo "$WEB/.env.local exists, kept"; fi

# build after the env files exist (Next reads SITE_* at runtime, but the build must not see a half setup)
(cd "$API" && as_user npm ci --no-audit --no-fund && as_user npm run build)
(cd "$WEB" && as_user npm ci --no-audit --no-fund && as_user npm run build)

say "6/7 PM2 (own ecosystem file, NexCart's is not touched)"
install -o "$RUN_USER" -g "$RUN_USER" -m 644 "$HERE/ecosystem.lumiere.config.js" /home/"$RUN_USER"/ecosystem.lumiere.config.js
if as_user pm2 describe lumiere-api >/dev/null 2>&1; then
  as_user pm2 reload /home/"$RUN_USER"/ecosystem.lumiere.config.js --update-env
else
  as_user pm2 start /home/"$RUN_USER"/ecosystem.lumiere.config.js
fi
as_user pm2 save
for i in $(seq 1 20); do curl -fsS http://127.0.0.1:4100/api/health >/dev/null 2>&1 && break; sleep 1; done
curl -fsS http://127.0.0.1:4100/api/health || die "lumiere-api health failed: as_user pm2 logs lumiere-api --lines 50"
echo

say "7/7 nginx"
install -m 644 "$HERE/lumiere-limits.conf" /etc/nginx/conf.d/lumiere-limits.conf
if [ -d /etc/nginx/sites-available ] && [ -d /etc/nginx/sites-enabled ]; then
  install -m 644 "$HERE/lumiere.nexcart.ir.conf" /etc/nginx/sites-available/lumiere.nexcart.ir.conf
  ln -sf /etc/nginx/sites-available/lumiere.nexcart.ir.conf /etc/nginx/sites-enabled/lumiere.nexcart.ir.conf
else
  install -m 644 "$HERE/lumiere.nexcart.ir.conf" /etc/nginx/conf.d/lumiere.nexcart.ir.conf
fi
nginx -t || die "nginx -t failed; the new files were installed but nginx was NOT reloaded"
systemctl reload nginx
curl -fsS -o /dev/null -w "lumiere-web via nginx: HTTP %{http_code}\n" --resolve "$HOST:443:127.0.0.1" "https://$HOST/" || echo "(site check failed: check DNS/cert and pm2 logs lumiere-web)"

say "DONE"
if [ "$NEED_NEXCART_SECRET" = 1 ]; then
cat <<MSG
NexCart still needs the shared secret. Add these two lines to $NEXCART_ENV, then run:  nx pm2 reload nexcart-api
  LUMIERE_SYNC_SECRET=$(grep -E '^LUMIERE_SYNC_SECRET=' "$API/.env" | cut -d= -f2-)
  LUMIERE_API_URL=http://127.0.0.1:4100
(no /api suffix on the NexCart side: NexCart appends /api/... itself)
MSG
else
echo "NexCart already has LUMIERE_SYNC_SECRET. Make sure LUMIERE_API_URL=http://127.0.0.1:4100 (no /api suffix) is set there too."
fi
echo "Next: bash $HERE/signed-curl.sh POST http://127.0.0.1:4100 /api/admin/sync/run   then look at /api/admin/overview"
