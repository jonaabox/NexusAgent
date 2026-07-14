FROM node:20-alpine AS base
WORKDIR /app
RUN npm install -g pnpm

# Install dependencies
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/agent-core/package.json ./packages/agent-core/
COPY apps/api/package.json ./apps/api/
RUN pnpm install --frozen-lockfile

# Copy source
COPY packages/agent-core ./packages/agent-core
COPY apps/api ./apps/api

WORKDIR /app/apps/api
RUN npx prisma generate

EXPOSE 3002
CMD ["npx", "tsx", "src/main.ts"]