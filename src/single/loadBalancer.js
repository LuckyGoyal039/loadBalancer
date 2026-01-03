const http = require('http');
const cluster = require('cluster');
const os = require('os');

// Configuration
const CONFIG = {
  healthCheckInterval: 5000,
  healthCheckTimeout: 3000,
  requestTimeout: 10000,
  maxFailures: 3,
  maxConnectionsPerWorker: 10000,
  port: 8080,
  // Stress test mode: respond directly without proxying to backends
  stressTestMode: process.env.STRESS_TEST === 'true'
};

const BACKENDS = [
  { id: 'A', host: 'localhost', port: 3001 },
  { id: 'B', host: 'localhost', port: 3002 },
  { id: 'C', host: 'localhost', port: 3003 }
];

if (cluster.isPrimary) {
  // Master process - fork workers
  const numCPUs = os.cpus().length;
  console.log(`\n🚀 Load Balancer Master starting`);
  console.log(`📍 Port: ${CONFIG.port}`);
  console.log(`🧪 Stress Test Mode: ${CONFIG.stressTestMode ? 'ENABLED (no backend proxying)' : 'DISABLED'}`);
  console.log(`👷 Forking ${numCPUs} workers...\n`);

  for (let i = 0; i < numCPUs; i++) {
    cluster.fork();
  }

  cluster.on('exit', (worker, code, signal) => {
    console.log(`⚠️  Worker ${worker.process.pid} died. Restarting...`);
    cluster.fork();
  });

  // Master stats aggregation
  let globalStats = {
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    startTime: Date.now()
  };

  // Collect stats from workers
  for (const id in cluster.workers) {
    cluster.workers[id].on('message', (msg) => {
      if (msg.type === 'stats') {
        globalStats.totalRequests += msg.requests;
        globalStats.successfulRequests += msg.success;
        globalStats.failedRequests += msg.failed;
      }
    });
  }

  // Print global stats
  setInterval(() => {
    const runtime = ((Date.now() - globalStats.startTime) / 1000).toFixed(0);
    const rps = (globalStats.totalRequests / (runtime || 1)).toFixed(0);
    const successRate = ((globalStats.successfulRequests / (globalStats.totalRequests || 1)) * 100).toFixed(1);

    console.log(`\n📊 [Global Stats] Runtime: ${runtime}s | Total: ${globalStats.totalRequests} | Success: ${successRate}% | RPS: ${rps}`);
  }, 10000);

} else {
  // Worker process - handle requests

  // Per-worker backend state
  const backends = BACKENDS.map(b => ({
    ...b,
    healthy: true,
    failureCount: 0,
    // Create a persistent HTTP agent with keepalive for each backend
    agent: new http.Agent({
      keepAlive: true,
      keepAliveMsecs: 30000,
      maxSockets: 100,
      maxFreeSockets: 50,
      timeout: CONFIG.requestTimeout
    })
  }));

  let currentIndex = 0;
  let activeConnections = 0;
  let statsInterval = { requests: 0, success: 0, failed: 0 };

  // Round-robin selection
  function getNextBackend() {
    const healthyBackends = backends.filter(b => b.healthy);
    if (healthyBackends.length === 0) return null;

    const startIndex = currentIndex;
    do {
      const backend = backends[currentIndex % backends.length];
      currentIndex = (currentIndex + 1) % backends.length;
      if (backend.healthy) return backend;
    } while (currentIndex !== startIndex);

    return healthyBackends[0];
  }

  // Health check
  function healthCheck() {
    backends.forEach(backend => {
      const req = http.request({
        hostname: backend.host,
        port: backend.port,
        path: '/health',
        method: 'GET',
        timeout: CONFIG.healthCheckTimeout,
        agent: false // Don't use keepalive for health checks
      }, (res) => {
        if (res.statusCode === 200) {
          if (!backend.healthy) {
            console.log(`✅ [Worker ${process.pid}] Server ${backend.id} recovered`);
          }
          backend.healthy = true;
          backend.failureCount = 0;
        } else {
          handleHealthFailure(backend, `HTTP ${res.statusCode}`);
        }
        res.resume(); // Consume response
      });

      req.on('error', (err) => handleHealthFailure(backend, err.message));
      req.on('timeout', () => {
        req.destroy();
        handleHealthFailure(backend, 'timeout');
      });
      req.end();
    });
  }

  function handleHealthFailure(backend, reason) {
    backend.failureCount++;
    if (backend.failureCount >= CONFIG.maxFailures && backend.healthy) {
      backend.healthy = false;
      console.log(`❌ [Worker ${process.pid}] Server ${backend.id} marked UNHEALTHY (${reason})`);
    }
  }

  // Start health checks
  setInterval(healthCheck, CONFIG.healthCheckInterval);
  healthCheck();

  // Send stats to master periodically
  setInterval(() => {
    if (process.send) {
      process.send({ type: 'stats', ...statsInterval });
      statsInterval = { requests: 0, success: 0, failed: 0 };
    }
  }, 5000);

  // Pre-allocated response for stress test mode
  const STRESS_RESPONSE = Buffer.from('{"status":"ok","mode":"stress-test","worker":' + process.pid + '}');
  const HEADERS_JSON = { 'Content-Type': 'application/json', 'Connection': 'keep-alive' };

  // Create server
  const server = http.createServer((req, res) => {
    statsInterval.requests++;

    // Stress test mode: respond immediately without backend
    if (CONFIG.stressTestMode) {
      statsInterval.success++;
      res.writeHead(200, HEADERS_JSON);
      res.end(STRESS_RESPONSE);
      return;
    }

    // Connection limiting
    if (activeConnections >= CONFIG.maxConnectionsPerWorker) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end('{"error":"Too many connections"}');
      statsInterval.failed++;
      return;
    }

    activeConnections++;
    let connectionClosed = false;

    const cleanup = () => {
      if (!connectionClosed) {
        connectionClosed = true;
        activeConnections--;
      }
    };

    const backend = getNextBackend();

    if (!backend) {
      cleanup();
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end('{"error":"No healthy backends available"}');
      statsInterval.failed++;
      return;
    }

    const proxyReq = http.request({
      hostname: backend.host,
      port: backend.port,
      path: req.url,
      method: req.method,
      headers: req.headers,
      agent: backend.agent, // Use keepalive agent
      timeout: CONFIG.requestTimeout
    }, (proxyRes) => {
      statsInterval.success++;
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
      proxyRes.on('end', cleanup);
      proxyRes.on('error', cleanup);
    });

    proxyReq.on('error', (err) => {
      cleanup();
      statsInterval.failed++;
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(`{"error":"Backend error","message":"${err.message}"}`);
      }
    });

    proxyReq.on('timeout', () => {
      proxyReq.destroy();
      cleanup();
      statsInterval.failed++;
      if (!res.headersSent) {
        res.writeHead(504, { 'Content-Type': 'application/json' });
        res.end('{"error":"Gateway timeout"}');
      }
    });

    req.on('close', () => {
      if (!res.writableEnded) {
        proxyReq.destroy();
        cleanup();
      }
    });

    req.on('error', () => {
      proxyReq.destroy();
      cleanup();
    });

    req.pipe(proxyReq);
  });

  // Increase server limits
  server.maxConnections = CONFIG.maxConnectionsPerWorker;
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  server.listen(CONFIG.port, () => {
    console.log(`👷 Worker ${process.pid} listening on port ${CONFIG.port}`);
  });

  server.on('error', (err) => {
    console.error(`❌ Worker ${process.pid} server error:`, err);
  });
}

// Graceful shutdown
process.on('SIGINT', () => {
  console.log(`\n👋 ${cluster.isPrimary ? 'Master' : 'Worker ' + process.pid} shutting down...`);
  process.exit(0);
});
