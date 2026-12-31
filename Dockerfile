# 阿里云生产镜像（同一份代码，Vercel 演示期不使用此文件）
# 构建：docker build -t <ACR地址>/yintan/app:<tag> .
# 国内构建建议把基础镜像同步到阿里云 ACR，并通过 --build-arg NODE_IMAGE=<ACR>/node:22-alpine 指定
ARG NODE_IMAGE=node:22-alpine

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm config set registry https://registry.npmmirror.com && npm ci

FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV BUILD_STANDALONE=1 NEXT_TELEMETRY_DISABLED=1
RUN mkdir -p public && npm run build

# 数据库迁移与运维脚本镜像（含 Prisma CLI + tsx + geo/kb 同步与商户初始化脚本）：
#   docker compose run --rm migrate
#   docker compose run --rm migrate npm run geo:sync
#   docker compose run --rm migrate npm run kb:sync
#   docker compose run --rm migrate npm run db:seed:rental
FROM ${NODE_IMAGE} AS migrator
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json prisma.config.ts tsconfig.json ./
COPY prisma ./prisma
COPY src ./src
COPY scripts ./scripts
COPY data ./data
COPY knowledge ./knowledge
RUN npx prisma generate
CMD ["npx", "prisma", "migrate", "deploy"]

# 运行镜像：Next.js standalone
FROM ${NODE_IMAGE} AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build /app/public ./public
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "server.js"]
