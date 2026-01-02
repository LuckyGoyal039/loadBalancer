const http = require('http');
const cluster = require('cluster');
const os = require('os');

// Master load balancer that distributes to child load balancers
const CONFIG = {
  port: 8080,
  stressTestMode: process.env.STRESS_TEST === 'true'
};

// Child load balancer instances (run on different ports)
const CHILD_LBS = [
  { id: 1, host: 'localhost', port: 8081 },
  { id: 2, host: 'localhost', port: 8082 },
  { id: 3, host: 'localhost', port: 8083 },
  { id: 4, host: 'localhost', port: 8084 },
];

// Pre-allocated response for stress test mode
const STRESS_RESPONSE = Buffer.from('{"status":"ok","mode":"stress-test","source":"master-lb"}');
const HEADERS_JSON = { 'Content-Type': 'application/json', 'Connection': 'keep-alive' };

if (cluster.isPrimary) {
  const numCPUs = os.cpus().length;
  console.log(`\n🚀 Master Load Balancer starting`);
  console.log(`📍 Port: ${CONFIG.port}`);
  console.log(`🎯 Distributing to ${CHILD_LBS.length} child LBs: ${CHILD_LBS.map(lb => lb.port).join(', ')}`);
  console.log(`🧪 Stress Test Mode: ${CONFIG.stressTestMode ? 'ENABLED' : 'DISABLED'}`);
  console.log(`👷 Forking ${numCPUs} workers...\n`);

  for (let i = 0; i < numCPUs; i++) {
    cluster.fork();
  }

  cluster.on('exit', (worker) => {
    console.log(`⚠️  Worker ${worker.process.pid} died. Restarting...`);
    cluster.fork();
  });

} else {
  // Create HTTP agents for each child LB
  const childLBs = CHILD_LBS.map(lb => ({
    ...lb,
    agent: new http.Agent({
      keepAlive: true,
      keepAliveMsecs: 30000,
      maxSockets: 1000,
      maxFreeSockets: 100
    })
  }));

  let currentIndex = 0;

  // Round-robin selection
  function getNextChildLB() {
    const lb = childLBs[currentIndex];
    currentIndex = (currentIndex + 1) % childLBs.length;
    return lb;
  }

  const server = http.createServer((req, res) => {
    // Stress test mode - respond directly
    if (CONFIG.stressTestMode) {
      res.writeHead(200, HEADERS_JSON);
      res.end(STRESS_RESPONSE);
      return;
    }

    const childLB = getNextChildLB();

    const proxyReq = http.request({
      hostname: childLB.host,
      port: childLB.port,
      path: req.url,
      method: req.method,
      headers: req.headers,
      agent: childLB.agent
    }, (proxyRes) => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    });

    proxyReq.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(502, HEADERS_JSON);
        res.end('{"error":"Child LB unavailable"}');
      }
    });

    req.pipe(proxyReq);
  });

  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  server.listen(CONFIG.port, () => {
    console.log(`👷 Master LB Worker ${process.pid} listening on port ${CONFIG.port}`);
  });
}
