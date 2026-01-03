FROM node:20-alpine

# Install Docker CLI for container management
RUN apk add --no-cache docker-cli

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm install --production

# Copy orchestrator source
COPY src/orchestrator/ ./src/orchestrator/
COPY src/backend/ ./src/backend/

# Expose ports
EXPOSE 9000 9001

CMD ["node", "src/orchestrator/orchestrator.js"]
