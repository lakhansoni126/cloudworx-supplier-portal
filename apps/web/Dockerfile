# build context: repo root (docker-compose: context ., dockerfile apps/web/Dockerfile)
FROM node:22-slim AS build
WORKDIR /app/apps/web
COPY apps/web/package.json apps/web/package-lock.json* ./
RUN npm install
COPY apps/web/ ./
ENV VITE_API_BASE=/api VITE_SOCKET_PATH=/socket.io
RUN npm run build && find dist -type f \( -name '*.js' -o -name '*.css' -o -name '*.json' -o -name '*.wasm' \) -exec gzip -k -9 {} \;

FROM nginx:alpine
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80
