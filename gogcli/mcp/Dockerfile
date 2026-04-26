FROM ghcr.io/openclaw/gogcli:latest AS gog

FROM node:20-alpine
RUN apk add --no-cache ca-certificates && \
    addgroup -g 10001 gog && \
    adduser -D -u 10001 -G gog gog && \
    mkdir -p /home/gog/.config/gogcli && \
    chown -R gog:gog /home/gog
COPY --from=gog /usr/local/bin/gog /usr/local/bin/gog
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force
COPY mcp-server.mjs ./
USER gog
EXPOSE 8080
CMD ["node", "mcp-server.mjs"]
