FROM node:24-slim
RUN apt-get update && apt-get install --yes --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /repo
RUN corepack enable pnpm
COPY . .
RUN pnpm install --frozen-lockfile --filter @app/db
WORKDIR /repo/packages/db
# Gets the engine for the migrations now, so that it is not downloaded during a deployment.
RUN node_modules/.bin/prisma version
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]
