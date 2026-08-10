const http = require('http');
const cluster = require('cluster');
const os = require('os');

// Child load balancer - runs on a specific port
const PORT = process.env.PORT || 8081;
const LB_ID = process.env.LB_ID || '1';
const STRESS_TEST = process.env.STRESS_TEST === 'true';

// Backend servers
const BACKENDS = [
  { id: 'A', host: 'localhost', port: 3001 },
  { id: 'B', host: 'localhost', port: 3002 },
  { id: 'C', host: 'localhost', port: 3003 }
];

// Pre-allocated responses
const STRESS_RESPONSE = Buffer.from(`{"status":"ok","mode":"stress-test","lb":"${LB_ID}","port":${PORT}}`);
const HEADERS_JSON = { 'Content-Type': 'application/json', 'Connection': 'keep-alive' };

if (cluster.isPrimary) {
  const numCPUs = Math.max(2, Math.floor(os.cpus().length / 4));
  console.log(`\n🔷 Child LB ${LB_ID} starting on port ${PORT}`);
  console.log(`🧪 Stress Test Mode: ${STRESS_TEST ? 'ENABLED' : 'DISABLED'}`);
  console.log(`👷 Forking ${numCPUs} workers...\n`);

  for (let i = 0; i < numCPUs; i++) {
    cluster.fork();
  }

  cluster.on('exit', (worker) => {
    console.log(`⚠️  Child LB ${LB_ID} Worker ${worker.process.pid} died. Restarting...`);
    cluster.fork();
  });

} else {
  // Backend agents
  const backends = BACKENDS.map(b => ({
    ...b,
    agent: new http.Agent({
      keepAlive: true,
      keepAliveMsecs: 30000,
      maxSockets: 100,
      maxFreeSockets: 50
    })
  }));

  let currentIndex = 0;

  function getNextBackend() {
    const backend = backends[currentIndex];
    currentIndex = (currentIndex + 1) % backends.length;
    return backend;
  }

  const server = http.createServer((req, res) => {
    // Stress test mode - respond directly
    if (STRESS_TEST) {
      res.writeHead(200, HEADERS_JSON);
      res.end(STRESS_RESPONSE);
      return;
    }

    const backend = getNextBackend();

    const proxyReq = http.request({
      hostname: backend.host,
      port: backend.port,
      path: req.url,
      method: req.method,
      headers: req.headers,
      agent: backend.agent
    }, (proxyRes) => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    });

    proxyReq.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(502, HEADERS_JSON);
        res.end('{"error":"Backend unavailable"}');
      }
    });

    req.pipe(proxyReq);
  });

  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  server.listen(PORT, () => {
    console.log(`👷 Child LB ${LB_ID} Worker ${process.pid} listening on port ${PORT}`);
  });
}
