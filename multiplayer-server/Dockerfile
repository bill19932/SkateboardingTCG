# Dockerfile for multiplayer WebSocket server
FROM node:18-alpine
WORKDIR /usr/src/app
COPY code/multiplayer-server/package.json code/multiplayer-server/package-lock.json ./
RUN npm ci --only=production
COPY code/multiplayer-server .
EXPOSE 3001
CMD ["node", "supabase-ws-server.js"]
