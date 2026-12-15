# Shop Caller server. Build: docker compose build   Run: docker compose up -d
FROM node:20-alpine

WORKDIR /app
ENV NODE_ENV=production

# Dependencies first, so code changes don't reinstall them.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY server.js db.js calling.js outcomes.js seed.js set-admin-password.js session-store.js ./
COPY public ./public
COPY test ./test

# Runs as the image's non-root user.
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/login.html || exit 1
CMD ["node", "server.js"]
