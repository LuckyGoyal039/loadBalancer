FROM node:20-alpine

WORKDIR /app

# Copy the load balancer source
COPY src/loadbalancer/loadBalancer.js ./src/loadbalancer/

# Expose port
EXPOSE 8080

CMD ["node", "src/loadbalancer/loadBalancer.js"]
