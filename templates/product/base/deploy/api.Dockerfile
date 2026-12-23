FROM node:24-alpine AS build
WORKDIR /repo
RUN corepack enable pnpm
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm turbo run build --filter=@app/api && pnpm --filter @app/api deploy --legacy --prod /out

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/node_modules node_modules
COPY --from=build /out/package.json /out/dist ./
# forge:run
USER node
CMD ["node", "--enable-source-maps", "main.js"]
