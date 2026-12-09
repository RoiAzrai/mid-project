FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-fund --no-update-notifier

FROM node:22-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# No settings here: the build needs none, and the production guard runs only at server startup.
RUN npm run build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
# The dev login's users and last-login files. A new named volume copies this folder's owner and mode.
RUN install -d -o node -g node -m 700 /data/users
# npm run create-therapist and seed-demo (deploy/README.md): the scripts and the files they import.
COPY --from=build /app/scripts/create-therapist.mjs /app/scripts/seed-demo.mjs /app/scripts/seed-notes.mjs /app/scripts/demo-data.mjs /app/scripts/prune-demo-users.mjs ./scripts/
COPY --from=build /app/src/lib/dev-users.ts /app/src/lib/passwords.ts /app/src/lib/tokens.ts /app/src/lib/time.ts ./src/lib/
USER node
EXPOSE 3000
CMD ["node", "server.js"]
