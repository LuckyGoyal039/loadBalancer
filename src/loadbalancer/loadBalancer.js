const http = require('http');

// Configuration
const CONFIG = {
  port: process.env.LB_PORT || 8080,
  orchestratorHost: process.env.ORCHESTRATOR_HOST || 'localhost',
  orchestratorPort: process.env.ORCHESTRATOR_PORT || 9000,
  healthCheckInterval: 5000,
  healthCheckTimeout: 2000,
  requestTimeout: 10000,
  maxFailures: 3
};

// Dynamic backend list with agents
let backendPool = [];
let currentIndex = 0;

// Metrics
let metrics = {
  totalRequests: 0,
  successfulRequests: 0,
  failedRequests: 0,
  requestsPerSecond: 0,
  lastRequestCount: 0
};

console.log(`[LoadBalancer] Starting on port ${CONFIG.port}`);
console.log(`[LoadBalancer] Orchestrator: http://${CONFIG.orchestratorHost}:${CONFIG.orchestratorPort}`);

// Fetch backend list from orchestrator periodically
async function fetchBackends() {
  try {
    const data = await fetchJson(`http://${CONFIG.orchestratorHost}:${CONFIG.orchestratorPort}/api/backends`);
    if (Array.isArray(data)) {
      updateBackendPool(data);
    }
  } catch (err) {
    // Orchestrator not available yet
  }
}

function updateBackendPool(newBackends) {
  const oldPool = new Map(backendPool.map(b => [b.port, b]));

  backendPool = newBackends.map(b => {
    const existing = oldPool.get(b.port);
    if (existing) {
      existing.healthy = b.healthy !== false;
      return existing;
    }

    return {
      ...b,
      host: b.host || 'localhost',
      healthy: true,
      failureCount: 0,
      agent: new http.Agent({
        keepAlive: true,
        keepAliveMsecs: 30000,
        maxSockets: 500,
        maxFreeSockets: 100
      })
    };
  });

  // Cleanup removed backends
  for (const [port, backend] of oldPool) {
    if (!newBackends.find(b => b.port === port) && backend.agent) {
      backend.agent.destroy();
    }
  }

  if (backendPool.length > 0) {
    console.log(`[LoadBalancer] Backends updated: ${backendPool.map(b => b.port).join(', ')}`);
  }
}

// Round-robin selection
function getNextBackend() {
  const healthyBackends = backendPool.filter(b => b.healthy);
  if (healthyBackends.length === 0) return null;

  currentIndex = (currentIndex + 1) % healthyBackends.length;
  return healthyBackends[currentIndex];
}

// Health checks
function runHealthChecks() {
  backendPool.forEach(backend => {
    const req = http.request({
      hostname: backend.host,
      port: backend.port,
      path: '/health',
      method: 'GET',
      timeout: CONFIG.healthCheckTimeout,
      agent: false
    }, (res) => {
      if (res.statusCode === 200) {
        if (!backend.healthy) {
          console.log(`[LoadBalancer] Backend ${backend.id} recovered`);
        }
        backend.healthy = true;
        backend.failureCount = 0;
      } else {
        handleHealthFailure(backend);
      }
      res.resume();
    });

    req.on('error', () => handleHealthFailure(backend));
    req.on('timeout', () => {
      req.destroy();
      handleHealthFailure(backend);
    });
    req.end();
  });
}

function handleHealthFailure(backend) {
  backend.failureCount++;
  if (backend.failureCount >= CONFIG.maxFailures && backend.healthy) {
    backend.healthy = false;
    console.log(`[LoadBalancer] Backend ${backend.id} marked unhealthy`);
  }
}

setInterval(runHealthChecks, CONFIG.healthCheckInterval);
setInterval(fetchBackends, 2000);
fetchBackends();

// Stats reporting
setInterval(() => {
  metrics.requestsPerSecond = metrics.totalRequests - metrics.lastRequestCount;
  metrics.lastRequestCount = metrics.totalRequests;

  const healthyCount = backendPool.filter(b => b.healthy).length;
  console.log(`[LoadBalancer] RPS: ${metrics.requestsPerSecond} | Total: ${metrics.totalRequests} | Backends: ${healthyCount}/${backendPool.length}`);
}, 5000);

// Create server
const server = http.createServer((req, res) => {
  metrics.totalRequests++;

  // Stats endpoint
  if (req.url === '/lb-stats') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      totalRequests: metrics.totalRequests,
      rps: metrics.requestsPerSecond,
      backends: backendPool.length,
      healthyBackends: backendPool.filter(b => b.healthy).length
    }));
    return;
  }

  const backend = getNextBackend();

  if (!backend) {
    metrics.failedRequests++;
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end('{"error":"No healthy backends"}');
    return;
  }

  const proxyReq = http.request({
    hostname: backend.host,
    port: backend.port,
    path: req.url,
    method: req.method,
    headers: {
      ...req.headers,
      'X-Forwarded-For': req.socket.remoteAddress,
      'X-Load-Balancer': 'autoscale-lb'
    },
    agent: backend.agent,
    timeout: CONFIG.requestTimeout
  }, (proxyRes) => {
    metrics.successfulRequests++;
    res.writeHead(proxyRes.statusCode, proxyRes.headers);
    proxyRes.pipe(res);
  });

  proxyReq.on('error', (err) => {
    metrics.failedRequests++;
    handleHealthFailure(backend);
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(`{"error":"Backend error","message":"${err.message}"}`);
    }
  });

  proxyReq.on('timeout', () => {
    proxyReq.destroy();
    metrics.failedRequests++;
    if (!res.headersSent) {
      res.writeHead(504, { 'Content-Type': 'application/json' });
      res.end('{"error":"Gateway timeout"}');
    }
  });

  req.on('error', () => proxyReq.destroy());
  req.pipe(proxyReq);
});

server.maxConnections = 50000;
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.listen(CONFIG.port, () => {
  console.log(`[LoadBalancer] Listening on port ${CONFIG.port}`);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[LoadBalancer] Port ${CONFIG.port} is already in use!`);
    process.exit(1);
  }
  console.error(`[LoadBalancer] Server error:`, err);
});

// Helper to fetch JSON
function fetchJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(e);
        }
      });
    }).on('error', reject);
  });
}

process.on('SIGINT', () => {
  console.log('[LoadBalancer] Shutting down...');
  server.close();
  process.exit(0);
});

process.on('SIGTERM', () => process.exit(0));
