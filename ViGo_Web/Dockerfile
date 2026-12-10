# ViGo Command Centre - container image for a cloud host (Railway, Fly.io, Render, a VPS...)
FROM node:22-slim
WORKDIR /srv
COPY package*.json ./
RUN npm ci --omit=optional --omit=dev
COPY server ./server
COPY public ./public
COPY tools ./tools
COPY docs ./docs
ENV PORT=8080 VIGO_DATA=/data NODE_ENV=production TRUST_PROXY=1
VOLUME ["/data"]
EXPOSE 8080
CMD ["node", "--no-warnings", "server/index.js"]
