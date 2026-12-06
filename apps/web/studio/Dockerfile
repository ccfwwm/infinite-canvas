FROM node:24-bookworm-slim
WORKDIR /app
COPY apps/web/studio/server.mjs /app/server.mjs
USER node
EXPOSE 3107
CMD ["node", "server.mjs"]
