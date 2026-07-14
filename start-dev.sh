#!/usr/bin/env bash
# ============================================================
# start-dev.sh — NexusAgent
# Uso:
#   bash start-dev.sh          → inicia docker + servidor dev
#   bash start-dev.sh --setup  → primera vez (instala deps, migra, siembra)
# ============================================================
set -e

SETUP=false
[[ "$1" == "--setup" ]] && SETUP=true

PURPLE='\033[0;35m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'
log()  { echo -e "${PURPLE}[NexusAgent]${NC} $1"; }
ok()   { echo -e "${GREEN}[OK]${NC} $1"; }
warn() { echo -e "${YELLOW}[WARN]${NC} $1"; }
err()  { echo -e "${RED}[ERROR]${NC} $1"; exit 1; }

# ── 1. Verificar herramientas ─────────────────────────────────
log "Verificando herramientas..."
command -v docker &>/dev/null || err "Docker no está instalado."
command -v node   &>/dev/null || err "Node.js no está instalado (requiere v20+)."
command -v pnpm   &>/dev/null || { warn "pnpm no encontrado. Instalando..."; npm install -g pnpm; }
ok "Herramientas OK  (node $(node -v) · pnpm $(pnpm -v))"

# ── 2. Verificar .env ─────────────────────────────────────────
if [[ ! -f "apps/api/.env" ]]; then
  if [[ -f ".env.example" ]]; then
    warn "No existe apps/api/.env — copiando desde .env.example"
    cp .env.example apps/api/.env
    warn "IMPORTANTE: editá apps/api/.env y configurá JWT_SECRET, FIELD_ENCRYPTION_KEY y NVIDIA_API_KEY"
  else
    err "Falta apps/api/.env"
  fi
fi
ok ".env encontrado"

# ── 3. Docker (PG :5433 + Redis :6380) ───────────────────────
log "Levantando infraestructura Docker..."
docker compose -f docker-compose.dev.yml up -d
ok "Docker corriendo — PostgreSQL :5433 · Redis :6380"

log "Esperando a que PostgreSQL esté disponible..."
until docker exec nexus_db pg_isready -U nexus -d nexusagent &>/dev/null; do
  printf "."
  sleep 2
done
echo ""
ok "PostgreSQL listo"

# ── 4. Dependencias ───────────────────────────────────────────
if $SETUP || [[ ! -d "node_modules" ]]; then
  log "Instalando dependencias..."
  pnpm install
  ok "Dependencias instaladas"
fi

# ── 5. Base de datos ──────────────────────────────────────────
if $SETUP; then
  log "Configurando base de datos..."
  cd apps/api
  pnpm db:generate
  pnpm db:migrate
  pnpm db:seed
  cd ../..
  ok "Base de datos lista"
fi

# ── 6. Iniciar servidor ───────────────────────────────────────
echo ""
echo -e "${GREEN}============================================${NC}"
echo -e "${GREEN}  NexusAgent listo para desarrollo         ${NC}"
echo -e "${GREEN}============================================${NC}"
echo -e "  API: ${PURPLE}http://localhost:3002/api/v1${NC}"
echo -e "  Chat endpoint: ${PURPLE}http://localhost:3002/api/v1/external/chat${NC}"
echo ""

pnpm --filter api dev