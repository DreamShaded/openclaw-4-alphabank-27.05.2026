FROM node:20-alpine AS builder
WORKDIR /app
RUN corepack enable
COPY package.json ./
RUN npm install --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npx tsc -p tsconfig.json

FROM node:20-alpine
RUN apk add --no-cache ca-certificates tini && \
    addgroup -g 10005 tsched && \
    adduser -D -u 10005 -G tsched tsched
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=builder /app/dist ./dist
USER tsched
EXPOSE 7801
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/server.js"]
