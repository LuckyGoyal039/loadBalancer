const http = require('http');

const PORT = process.env.PORT || 3001;
const SERVER_ID = process.env.SERVER_ID || `backend-${PORT}`;
const METRICS_INTERVAL = 1000; // Report metrics every second

// Metrics tracking
let metrics = {
  requestsTotal: 0,
  requestsPerSecond: 0,
  activeConnections: 0,
  errors: 0,
  avgResponseTime: 0,
  responseTimes: []
};

let lastRequestCount = 0;

// Calculate RPS every second
setInterval(() => {
  metrics.requestsPerSecond = metrics.requestsTotal - lastRequestCount;
  lastRequestCount = metrics.requestsTotal;

  // Calculate average response time from last second
  if (metrics.responseTimes.length > 0) {
    metrics.avgResponseTime = metrics.responseTimes.reduce((a, b) => a + b, 0) / metrics.responseTimes.length;
    metrics.responseTimes = []; // Reset for next interval
  }
}, METRICS_INTERVAL);

// Pre-allocated response buffers
const RESPONSE_OK = JSON.stringify({
  status: 'ok',
  server: SERVER_ID,
  timestamp: 0 // Will be updated per request
});

const server = http.createServer((req, res) => {
  const startTime = Date.now();
  metrics.activeConnections++;
  metrics.requestsTotal++;

  res.on('finish', () => {
    metrics.activeConnections--;
    metrics.responseTimes.push(Date.now() - startTime);
  });

  // Health check endpoint
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status: 'healthy',
      server: SERVER_ID,
      uptime: process.uptime()
    }));
    return;
  }

  // Metrics endpoint (for orchestrator)
  if (req.url === '/metrics') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      serverId: SERVER_ID,
      port: PORT,
      requestsTotal: metrics.requestsTotal,
      requestsPerSecond: metrics.requestsPerSecond,
      activeConnections: metrics.activeConnections,
      errors: metrics.errors,
      avgResponseTime: metrics.avgResponseTime.toFixed(2),
      memoryUsage: process.memoryUsage().heapUsed,
      uptime: process.uptime()
    }));
    return;
  }

  // Main endpoint - simulate some work
  if (req.url === '/' || req.url === '/api') {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Connection': 'keep-alive',
      'X-Server-ID': SERVER_ID
    });
    res.end(JSON.stringify({
      status: 'ok',
      server: SERVER_ID,
      timestamp: Date.now()
    }));
    return;
  }

  // 404 for unknown routes
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

// Increase server limits
server.maxConnections = 10000;
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[Backend] Server ${SERVER_ID} listening on port ${PORT}`);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log(`[Backend] Server ${SERVER_ID} received SIGTERM, shutting down...`);
  server.close(() => {
    console.log(`[Backend] Server ${SERVER_ID} closed`);
    process.exit(0);
  });
});

process.on('SIGINT', () => {
  console.log(`[Backend] Server ${SERVER_ID} received SIGINT, shutting down...`);
  process.exit(0);
});
