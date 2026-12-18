FROM node:24-bookworm-slim
RUN npm install --global pnpm@12.10.1
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build
ENV NODE_ENV=development
CMD ["node", "services/gateway/dist/index.js"]
