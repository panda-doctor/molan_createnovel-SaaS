FROM node:24-alpine AS build
WORKDIR /app

COPY package.json package-lock.json* ./
COPY apps/web/package.json apps/web/package.json
COPY apps/api/package.json apps/api/package.json
COPY packages/engine/package.json packages/engine/package.json
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build -w @novel/web

# 剪掉开发依赖：运行时只需要生产依赖 + tsx（API 以 `tsx src/index.ts` 直接跑 TS 源码，
# 而 @novel/engine 的入口也是 TS 源码）。tsx 已声明为 @novel/api 的 dependencies，
# 因此 prune 之后 start 仍然可用。测试文件与 evals 由 .dockerignore 排除，不会进镜像。
RUN npm prune --omit=dev

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app /app
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8787/api/health || exit 1
CMD ["npm", "run", "start", "-w", "@novel/api"]
