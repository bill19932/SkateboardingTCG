# Use official Node.js LTS image
FROM node:20-alpine

# Create app directory
WORKDIR /app

# Install pnpm
RUN npm install -g pnpm@latest

# Copy package.json and lockfile first for better caching
COPY package.json pnpm-lock.yaml* ./

# Install deps
RUN pnpm install --frozen-lockfile --production=false

# Copy rest of the source
COPY . .

# Build client and server
RUN pnpm run build

# Expose port
ENV PORT=3000
EXPOSE 3000

# Start the server
CMD ["node", "dist/server/node-build.mjs"]
