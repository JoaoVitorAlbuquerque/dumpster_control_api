# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Stage 1 — build: install all deps, generate the Prisma client and compile.
# ---------------------------------------------------------------------------
FROM node:20-alpine AS builder

# Prisma needs OpenSSL at generate/runtime on Alpine (musl).
RUN apk add --no-cache openssl

WORKDIR /app

COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile

COPY . .
RUN npx prisma generate && yarn build

# ---------------------------------------------------------------------------
# Stage 2 — runtime: production deps only + compiled output. Non-root.
# ---------------------------------------------------------------------------
FROM node:20-alpine AS runner

RUN apk add --no-cache openssl

ENV NODE_ENV=production
WORKDIR /app

COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile --production && yarn cache clean

# Compiled app, Prisma schema/migrations and the generated client engine
# (built for this same Alpine/musl platform in the builder stage).
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma

# Run as the built-in unprivileged user.
USER node

EXPOSE 3000

# Migrations are applied by the deploy pipeline (a one-off task), not on boot,
# so a rolling deploy never races multiple tasks running migrations at once.
CMD ["node", "dist/main"]
