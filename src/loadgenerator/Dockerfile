FROM node:20-alpine

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm install --production

# Copy the load generator source
COPY src/loadgenerator/generator.js ./src/loadgenerator/

CMD ["node", "src/loadgenerator/generator.js"]
