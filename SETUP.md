# NexusAgent — Guía de Setup

Pasos exactos para levantar el proyecto desde cero, incluyendo los problemas encontrados y sus soluciones.

---

## Requisitos previos

- Node.js 20+
- pnpm 9+
- Docker Desktop
- Git

---

## 1. Instalar dependencias

Desde la raíz del monorepo:

```powershell
cd C:\Users\jonat\Proyectos\NexusAgent
pnpm install
```

> **Nota:** Si pnpm falla por política de ejecución de PowerShell, usá `npx` en su lugar para todos los comandos. Ejemplo: `npx prisma generate` en vez de `pnpm db:generate`.

---

## 2. Iniciar Docker Desktop

Abrí Docker Desktop desde el menú de inicio y esperá a que el ícono de la ballena quede en verde en la barra de tareas.

### Problema frecuente: procesos colgados

Si Docker Desktop muestra el diálogo **"Lingering processes detected"**:

1. Hacé clic en **"Stop processes"**
2. Si aparece **"Remaining Processes cannot be terminated"**, matarlos manualmente desde PowerShell:

```powershell
# Reemplazá los PIDs por los que muestra el diálogo
Stop-Process -Id 3032, 6928, 10716 -Force -ErrorAction SilentlyContinue
Get-Process -Name "Docker Desktop" -ErrorAction SilentlyContinue | Stop-Process -Force
Get-Process -Name "com.docker*" -ErrorAction SilentlyContinue | Stop-Process -Force
```

1. Volver a iniciar Docker Desktop:

```powershell
Start-Process "C:\Program Files\Docker\Docker\Docker Desktop.exe"
```

1. Esperar a que el engine quede en verde y verificar:

```powershell
docker ps
```

---

## 3. Levantar PostgreSQL y Redis

```powershell
cd C:\Users\jonat\Proyectos\NexusAgent
docker-compose up -d
```

Resultado esperado:

```
Container nexusagent-postgres-1  Running
Container nexusagent-redis-1     Running
```

Verificar:

```powershell
docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
```

Los puertos asignados son:

- PostgreSQL → `localhost:5433`
- Redis → `localhost:6380`

---

## 4. Configurar el archivo .env

Copiar el archivo de ejemplo:

```powershell
Copy-Item "C:\Users\jonat\Proyectos\NexusAgent\.env.example" `
          "C:\Users\jonat\Proyectos\NexusAgent\apps\api\.env"
```

El `.env` de desarrollo ya tiene valores funcionales. No se necesita modificar nada para correr localmente.

---

## 5. Generar el Prisma Client

```powershell
cd C:\Users\jonat\Proyectos\NexusAgent\apps\api
npx prisma generate
```

> **Problema encontrado:** el primer intento falló con `ECONNRESET` (error de red al descargar el engine de Prisma). Solución: reintentar el comando — es un error transitorio de conectividad.

---

## 6. Aplicar el schema a la base de datos

```powershell
cd C:\Users\jonat\Proyectos\NexusAgent\apps\api
npx prisma db push
```

> **Por qué `db push` y no `migrate deploy`:** `migrate deploy` requiere archivos de migración pre-generados. En desarrollo inicial sin historial de migraciones, `db push` aplica el schema directamente. Para producción, usar `prisma migrate dev` para generar los archivos de migración primero.

Resultado esperado:

```
Your database is now in sync with your Prisma schema.
```

---

## 7. Cargar los datos de demo (seed)

```powershell
cd C:\Users\jonat\Proyectos\NexusAgent\apps\api
npx tsx prisma/seed.ts
```

Resultado esperado:

```
✓ Seed completado
  Tenant:   demo
  Email:    admin@demo.com
  Password: Admin1234!
  API Key:  nxk_demo1234567890
```

Credenciales creadas:

| Dato | Valor |
|---|---|
| Email de login | `admin@demo.com` |
| Contraseña | `Admin1234!` |
| API Key (para integración) | `nxk_demo1234567890` |

---

## 8. Levantar los servidores

Abrí **dos terminales separadas**:

### Terminal 1 — Backend (API)

```powershell
cd C:\Users\jonat\Proyectos\NexusAgent\apps\api
npx tsx src/main.ts
```

Resultado esperado:

```
Server listening at http://0.0.0.0:3002
NexusAgent API running on port 3002
```

### Terminal 2 — Frontend (Web)

```powershell
cd C:\Users\jonat\Proyectos\NexusAgent\apps\web
npx vite --port 5174
```

Resultado esperado:

```
VITE v5.x  ready in Xms
Local:   http://localhost:5174/
```

---

## 9. Verificar que todo funciona

```powershell
# Health check
Invoke-WebRequest http://localhost:3002/health | Select-Object -ExpandProperty Content

# Login de prueba
Invoke-WebRequest -Uri http://localhost:3002/api/v1/auth/login `
  -Method POST `
  -ContentType "application/json" `
  -Body '{"email":"admin@demo.com","password":"Admin1234!"}'
```

Abrí **<http://localhost:5174>** en el browser y logueate con las credenciales del paso 7.

---

## Problemas encontrados y soluciones

| Problema | Causa | Solución |
|---|---|---|
| `pnpm` falla con "ejecución de scripts deshabilitada" | Política de PowerShell restrictiva | Usar `npx` en lugar de `pnpm` para todos los comandos |
| `cd apps\api` falla | Ruta relativa ejecutada desde directorio incorrecto | Siempre usar rutas absolutas: `cd C:\Users\jonat\Proyectos\NexusAgent\apps\api` |
| `prisma generate` falla con `ECONNRESET` | Error de red transitorio al descargar engine binario | Reintentar el mismo comando |
| `prisma migrate deploy` dice "No migration found" | No hay archivos de migración generados | Usar `prisma db push` para desarrollo inicial |
| `tsx src/main.ts` falla con "Invalid environment variables" | `tsx` no carga `.env` automáticamente | Agregar `import 'dotenv/config'` como primera línea de `main.ts` |
| Error: `Queue name cannot contain :` | BullMQ 5.x no permite colones en nombres de queue | Renombrar `nexus:workflow-execution` → `nexus-workflow-execution` |
| Docker: "Lingering processes detected" | Instancias anteriores de Docker Desktop colgadas | Matar procesos manualmente con `Stop-Process` y relanzar |

---

## Secuencia completa de comandos (sin errores)

```powershell
# 1. Dependencias
cd C:\Users\jonat\Proyectos\NexusAgent
pnpm install

# 2. Docker (asegurarse que Docker Desktop esté corriendo)
docker-compose up -d

# 3. Base de datos
cd apps\api
npx prisma generate
npx prisma db push
npx tsx prisma/seed.ts

# 4. Terminal 1 — API
npx tsx src/main.ts

# 5. Terminal 2 — Frontend
cd C:\Users\jonat\Proyectos\NexusAgent\apps\web
npx vite --port 5174
```

---

## Puertos utilizados

| Servicio | Puerto |
|---|---|
| API (Fastify) | 3002 |
| Frontend (Vite) | 5174 |
| PostgreSQL | 5433 |
| Redis | 6380 |

Los puertos de PostgreSQL (5433) y Redis (6380) son no estándar para evitar conflictos con InmueblePro que usa los puertos 5432 y 6379.
