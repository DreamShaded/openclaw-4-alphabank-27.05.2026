FROM node:20-alpine
RUN apk add --no-cache ca-certificates && \
    addgroup -g 10006 tschedmcp && \
    adduser -D -u 10006 -G tschedmcp tschedmcp
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY mcp-server.mjs ./
USER tschedmcp
EXPOSE 8080
CMD ["node", "mcp-server.mjs"]
