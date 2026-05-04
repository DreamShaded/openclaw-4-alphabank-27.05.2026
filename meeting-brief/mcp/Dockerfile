FROM node:20-alpine
RUN apk add --no-cache ca-certificates && \
    addgroup -g 10004 mbriefmcp && \
    adduser -D -u 10004 -G mbriefmcp mbriefmcp
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY mcp-server.mjs ./
USER mbriefmcp
EXPOSE 8080
CMD ["node", "mcp-server.mjs"]
