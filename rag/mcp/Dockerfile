FROM node:20-alpine
RUN apk add --no-cache ca-certificates && \
    addgroup -g 10002 ragmcp && \
    adduser -D -u 10002 -G ragmcp ragmcp
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force
COPY mcp-server.mjs ./
USER ragmcp
EXPOSE 8080
CMD ["node", "mcp-server.mjs"]
