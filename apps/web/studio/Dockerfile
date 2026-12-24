FROM node:24-bookworm-slim
WORKDIR /app
COPY --chmod=0644 apps/web/studio/server.mjs /app/server.mjs
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3107
CMD ["node", "server.mjs"]
