const http = require('http');

// Configuration
const CONFIG = {
  targetHost: process.env.TARGET_HOST || 'localhost',
  targetPort: parseInt(process.env.TARGET_PORT) || 8080,
  initialRps: parseInt(process.env.RPS) || 100,
  maxRps: 5000,
  reportInterval: 1000
};

let targetRps = CONFIG.initialRps;

// Stats
let stats = {
  sent: 0,
  success: 0,
  errors: 0,
  latencies: [],
  currentRps: 0
};

// HTTP agent with keep-alive
const agent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 10000,
  maxSockets: 1000,
  maxFreeSockets: 200
});

console.log('===========================================');
console.log('       Load Generator Started');
console.log('===========================================');
console.log(`Target: http://${CONFIG.targetHost}:${CONFIG.targetPort}`);
console.log(`Initial RPS: ${targetRps}`);
console.log('');
console.log('Commands:');
console.log('  Type a number (e.g., 500) to set RPS');
console.log('  Type "stop" or 0 to stop sending');
console.log('  Press Ctrl+C to exit');
console.log('===========================================');
console.log('');

function sendRequest() {
  const start = Date.now();
  stats.sent++;

  const req = http.request({
    hostname: CONFIG.targetHost,
    port: CONFIG.targetPort,
    path: '/',
    method: 'GET',
    agent,
    timeout: 5000,
    headers: {
      'Connection': 'keep-alive',
      'X-Generator': 'load-test'
    }
  }, (res) => {
    stats.success++;
    stats.latencies.push(Date.now() - start);
    res.resume(); // Drain the response
  });

  req.on('error', () => {
    stats.errors++;
  });

  req.on('timeout', () => {
    req.destroy();
    stats.errors++;
  });

  req.end();
}

// Rate limiter - sends requests evenly distributed per second
let requestsThisSecond = 0;
let secondStart = Date.now();

function tick() {
  if (targetRps === 0) return;

  const now = Date.now();
  const elapsed = now - secondStart;

  // Reset counter each second
  if (elapsed >= 1000) {
    requestsThisSecond = 0;
    secondStart = now;
  }

  // Calculate how many requests we should have sent by now
  const expectedRequests = Math.floor((elapsed / 1000) * targetRps);
  const toSend = Math.min(expectedRequests - requestsThisSecond, 100); // Max 100 per tick

  for (let i = 0; i < toSend; i++) {
    sendRequest();
    requestsThisSecond++;
  }
}

// Run tick every 10ms for smooth distribution
const tickInterval = setInterval(tick, 10);

// Stats reporting
let lastSent = 0;
setInterval(() => {
  const currentRps = stats.sent - lastSent;
  const avgLatency = stats.latencies.length > 0
    ? (stats.latencies.reduce((a, b) => a + b, 0) / stats.latencies.length).toFixed(1)
    : 0;
  const successRate = stats.sent > 0
    ? ((stats.success / stats.sent) * 100).toFixed(1)
    : 100;

  console.log(`[Generator] Target: ${targetRps} | Actual: ${currentRps} RPS | Success: ${successRate}% | Errors: ${stats.errors} | Latency: ${avgLatency}ms`);

  lastSent = stats.sent;
  stats.latencies = []; // Reset latencies for next interval
}, CONFIG.reportInterval);

// Handle user input for RPS control
process.stdin.setEncoding('utf8');
process.stdin.on('readable', () => {
  let chunk;
  while ((chunk = process.stdin.read()) !== null) {
    const input = chunk.trim().toLowerCase();

    if (input === 'stop') {
      targetRps = 0;
      console.log('[Generator] Stopped sending requests');
    } else {
      const newRps = parseInt(input);
      if (!isNaN(newRps) && newRps >= 0 && newRps <= CONFIG.maxRps) {
        targetRps = newRps;
        console.log(`[Generator] Target RPS set to ${targetRps}`);
      } else if (!isNaN(newRps)) {
        console.log(`[Generator] RPS must be between 0 and ${CONFIG.maxRps}`);
      }
    }
  }
});

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\n[Generator] Shutting down...');
  clearInterval(tickInterval);
  agent.destroy();

  console.log(`[Generator] Final stats: Sent=${stats.sent} Success=${stats.success} Errors=${stats.errors}`);
  process.exit(0);
});

process.on('SIGTERM', () => process.exit(0));
