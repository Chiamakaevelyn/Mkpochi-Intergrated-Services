FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --omit=optional
COPY src ./src
RUN mkdir -p /app/data/guardvault && chown -R node:node /app/data
ENV NODE_ENV=production
ENV HOST=0.0.0.0
EXPOSE 4000
VOLUME ["/app/data"]
USER node
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://localhost:4000/health/ready || exit 1
CMD ["node", "src/server.js"]
