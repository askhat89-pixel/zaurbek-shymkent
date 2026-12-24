FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev || true
COPY . .
RUN mkdir -p /app/data
ENV PORT=8787
ENV SQLITE_PATH=/app/data/zaurbek.sqlite
EXPOSE 8787
CMD ["node", "--no-warnings", "server.js"]
