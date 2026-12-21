# Build context is the repository root: docker build -f apps/api/Dockerfile .
FROM node:22-slim AS build
WORKDIR /app/apps/api
COPY apps/api/package*.json ./
RUN npm ci
COPY apps/api/ ./
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
ENV NODE_ENV=production PORT=4000 FILES_DIR=/data/files MODELS_DIR=/app/seed/models SAMPLES_DIR=/app/seed/samples
WORKDIR /app/apps/api
COPY --from=build /app/apps/api/node_modules ./node_modules
COPY --from=build /app/apps/api/dist ./dist
COPY --from=build /app/apps/api/package.json ./
COPY seed/ /app/seed/
RUN mkdir -p /data/files && chown -R node:node /data/files
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --retries=10 CMD node -e "fetch('http://localhost:4000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
