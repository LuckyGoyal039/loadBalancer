FROM node:20-alpine

WORKDIR /app

# Copy only the server file (no dependencies needed)
COPY server.js .

# Expose default port (can be overridden)
EXPOSE 3000

# Health check
HEALTHCHECK --interval=5s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:${PORT:-3000}/health || exit 1

# Run the server
CMD ["node", "server.js"]
