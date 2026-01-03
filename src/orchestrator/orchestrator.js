const http = require('http');
const { spawn, exec } = require('child_process');
const WebSocket = require('ws');
const EventEmitter = require('events');

// Configuration
const CONFIG = {
  // Scaling settings
  minBackends: 1,
  maxBackends: 20,
  rpsPerBackend: 250,           // Target RPS per backend
  scaleUpThreshold: 0.8,        // Scale up when load > 80%
  scaleDownThreshold: 0.3,      // Scale down when load < 30%
  scaleDownDelay: 10000,        // Wait 10s before scaling down
  metricsInterval: 1000,        // Collect metrics every second

  // Port ranges
  backendPortStart: 3001,
  lbPort: 8080,
  orchestratorPort: 9000,

  // Docker settings
  backendImage: 'autoscale-backend:latest',
  networkName: 'lb-network',
  containerPrefix: 'backend-',

  // For non-Docker local testing
  useDocker: process.env.USE_DOCKER !== 'false'
};

class Orchestrator extends EventEmitter {
  constructor() {
    super();
    this.backends = new Map(); // port -> { id, port, containerId, metrics, process }
    this.loadBalancer = null;
    this.wsServer = null;
    this.wsClients = new Set();
    this.totalRps = 0;
    this.targetRps = 0;
    this.lastScaleDown = 0;
    this.isScaling = false;

    this.stats = {
      totalRequests: 0,
      totalErrors: 0,
      currentRps: 0,
      activeBackends: 0,
      avgResponseTime: 0
    };
  }

  async start() {
    console.log('[Orchestrator] Starting...');

    // Create Docker network if using Docker
    if (CONFIG.useDocker) {
      await this.createDockerNetwork();
    }

    // Start with minimum backends
    for (let i = 0; i < CONFIG.minBackends; i++) {
      await this.addBackend();
    }

    // Start the load balancer
    await this.startLoadBalancer();

    // Start WebSocket server for dashboard
    this.startWebSocketServer();

    // Start metrics collection
    this.startMetricsCollection();

    // Start HTTP API server
    this.startApiServer();

    console.log(`[Orchestrator] Ready! Dashboard API at http://localhost:${CONFIG.orchestratorPort}`);
  }

  async createDockerNetwork() {
    return new Promise((resolve) => {
      exec(`docker network create ${CONFIG.networkName} 2>/dev/null || true`, (err) => {
        if (!err) console.log(`[Orchestrator] Docker network '${CONFIG.networkName}' ready`);
        resolve();
      });
    });
  }

  async addBackend() {
    if (this.backends.size >= CONFIG.maxBackends) {
      console.log('[Orchestrator] Maximum backends reached');
      return null;
    }

    const port = this.getNextAvailablePort();
    const id = `${CONFIG.containerPrefix}${port}`;

    console.log(`[Orchestrator] Starting backend ${id} on port ${port}...`);

    let backend;

    if (CONFIG.useDocker) {
      backend = await this.startDockerBackend(id, port);
    } else {
      backend = await this.startLocalBackend(id, port);
    }

    if (backend) {
      this.backends.set(port, backend);
      this.updateLoadBalancerBackends();
      this.broadcast({ type: 'backend_added', backend: this.getBackendInfo(backend) });
    }

    return backend;
  }

  async startDockerBackend(id, port) {
    return new Promise((resolve) => {
      const cmd = `docker run -d --name ${id} --network ${CONFIG.networkName} -p ${port}:3000 -e PORT=3000 -e SERVER_ID=${id} ${CONFIG.backendImage}`;

      exec(cmd, (err, stdout) => {
        if (err) {
          console.error(`[Orchestrator] Failed to start Docker container: ${err.message}`);
          resolve(null);
          return;
        }

        const containerId = stdout.trim();
        console.log(`[Orchestrator] Backend ${id} started (container: ${containerId.substring(0, 12)})`);

        resolve({
          id,
          port,
          containerId,
          host: 'localhost',
          healthy: true,
          metrics: { requestsPerSecond: 0, activeConnections: 0 },
          startedAt: Date.now()
        });
      });
    });
  }

  async startLocalBackend(id, port) {
    return new Promise((resolve) => {
      const child = spawn('node', ['src/backend/server.js'], {
        env: { ...process.env, PORT: port, SERVER_ID: id },
        stdio: ['ignore', 'pipe', 'pipe']
      });

      child.stdout.on('data', (data) => {
        console.log(`[${id}] ${data.toString().trim()}`);
      });

      child.stderr.on('data', (data) => {
        console.error(`[${id}] ${data.toString().trim()}`);
      });

      child.on('error', (err) => {
        console.error(`[Orchestrator] Failed to start backend: ${err.message}`);
        resolve(null);
      });

      // Give it a moment to start
      setTimeout(() => {
        resolve({
          id,
          port,
          process: child,
          host: 'localhost',
          healthy: true,
          metrics: { requestsPerSecond: 0, activeConnections: 0 },
          startedAt: Date.now()
        });
      }, 500);
    });
  }

  async removeBackend(port) {
    const backend = this.backends.get(port);
    if (!backend) return;

    if (this.backends.size <= CONFIG.minBackends) {
      console.log('[Orchestrator] Cannot remove: minimum backends required');
      return;
    }

    console.log(`[Orchestrator] Removing backend ${backend.id}...`);

    if (CONFIG.useDocker && backend.containerId) {
      exec(`docker stop ${backend.containerId} && docker rm ${backend.containerId}`, (err) => {
        if (err) console.error(`[Orchestrator] Error removing container: ${err.message}`);
      });
    } else if (backend.process) {
      backend.process.kill('SIGTERM');
    }

    this.backends.delete(port);
    this.updateLoadBalancerBackends();
    this.broadcast({ type: 'backend_removed', id: backend.id, port });
  }

  getNextAvailablePort() {
    let port = CONFIG.backendPortStart;
    while (this.backends.has(port)) {
      port++;
    }
    return port;
  }

  async startLoadBalancer() {
    // We'll use the existing load balancer but update its backend list dynamically
    console.log('[Orchestrator] Load balancer integration ready');
  }

  updateLoadBalancerBackends() {
    const backendList = Array.from(this.backends.values()).map(b => ({
      id: b.id,
      host: b.host,
      port: b.port
    }));

    // Broadcast updated backend list
    this.broadcast({
      type: 'backends_updated',
      backends: backendList
    });
  }

  startMetricsCollection() {
    setInterval(async () => {
      let totalRps = 0;
      let totalConnections = 0;
      let totalResponseTime = 0;
      let healthyCount = 0;

      for (const [port, backend] of this.backends) {
        try {
          const metrics = await this.fetchBackendMetrics(backend);
          if (metrics) {
            backend.metrics = metrics;
            backend.healthy = true;
            totalRps += metrics.requestsPerSecond || 0;
            totalConnections += metrics.activeConnections || 0;
            totalResponseTime += parseFloat(metrics.avgResponseTime) || 0;
            healthyCount++;
          }
        } catch (err) {
          backend.healthy = false;
        }
      }

      this.stats.currentRps = totalRps;
      this.stats.activeBackends = this.backends.size;
      this.stats.avgResponseTime = healthyCount > 0 ? (totalResponseTime / healthyCount).toFixed(2) : 0;

      // Broadcast stats to dashboard
      this.broadcast({
        type: 'stats_update',
        stats: this.stats,
        backends: Array.from(this.backends.values()).map(b => this.getBackendInfo(b))
      });

      // Check if we need to scale
      this.checkScaling();

    }, CONFIG.metricsInterval);
  }

  fetchBackendMetrics(backend) {
    return new Promise((resolve, reject) => {
      const req = http.request({
        hostname: backend.host,
        port: backend.port,
        path: '/metrics',
        method: 'GET',
        timeout: 2000
      }, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            reject(e);
          }
        });
      });

      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Timeout'));
      });
      req.end();
    });
  }

  async checkScaling() {
    if (this.isScaling) return;

    const avgRpsPerBackend = this.backends.size > 0
      ? this.stats.currentRps / this.backends.size
      : 0;

    const loadFactor = avgRpsPerBackend / CONFIG.rpsPerBackend;

    // Scale up: if average load > 80%
    if (loadFactor > CONFIG.scaleUpThreshold && this.backends.size < CONFIG.maxBackends) {
      this.isScaling = true;
      console.log(`[Orchestrator] Scaling UP (load: ${(loadFactor * 100).toFixed(1)}%)`);
      await this.addBackend();
      this.isScaling = false;
    }

    // Scale down: if average load < 30% and we have more than minimum
    else if (loadFactor < CONFIG.scaleDownThreshold && this.backends.size > CONFIG.minBackends) {
      const now = Date.now();
      if (now - this.lastScaleDown > CONFIG.scaleDownDelay) {
        this.isScaling = true;
        this.lastScaleDown = now;

        // Find the backend with lowest load to remove
        const backendsByLoad = Array.from(this.backends.entries())
          .sort((a, b) => (a[1].metrics?.requestsPerSecond || 0) - (b[1].metrics?.requestsPerSecond || 0));

        if (backendsByLoad.length > CONFIG.minBackends) {
          const [portToRemove] = backendsByLoad[0];
          console.log(`[Orchestrator] Scaling DOWN (load: ${(loadFactor * 100).toFixed(1)}%)`);
          await this.removeBackend(portToRemove);
        }
        this.isScaling = false;
      }
    }
  }

  getBackendInfo(backend) {
    return {
      id: backend.id,
      port: backend.port,
      healthy: backend.healthy,
      rps: backend.metrics?.requestsPerSecond || 0,
      connections: backend.metrics?.activeConnections || 0,
      responseTime: backend.metrics?.avgResponseTime || 0,
      uptime: backend.startedAt ? Math.floor((Date.now() - backend.startedAt) / 1000) : 0
    };
  }

  startWebSocketServer() {
    this.wsServer = new WebSocket.Server({ port: CONFIG.orchestratorPort + 1 });

    this.wsServer.on('connection', (ws) => {
      console.log('[Orchestrator] Dashboard connected');
      this.wsClients.add(ws);

      // Send initial state
      ws.send(JSON.stringify({
        type: 'init',
        config: {
          minBackends: CONFIG.minBackends,
          maxBackends: CONFIG.maxBackends,
          rpsPerBackend: CONFIG.rpsPerBackend,
          scaleUpThreshold: CONFIG.scaleUpThreshold,
          scaleDownThreshold: CONFIG.scaleDownThreshold
        },
        stats: this.stats,
        backends: Array.from(this.backends.values()).map(b => this.getBackendInfo(b))
      }));

      ws.on('close', () => {
        this.wsClients.delete(ws);
        console.log('[Orchestrator] Dashboard disconnected');
      });

      ws.on('message', (message) => {
        try {
          const data = JSON.parse(message);
          this.handleDashboardCommand(data, ws);
        } catch (e) {
          console.error('[Orchestrator] Invalid message:', e);
        }
      });
    });

    console.log(`[Orchestrator] WebSocket server on port ${CONFIG.orchestratorPort + 1}`);
  }

  handleDashboardCommand(data, ws) {
    switch (data.command) {
      case 'set_target_rps':
        // This now controls the load generator directly
        this.updateGeneratorRps(data.value);
        break;

      case 'add_backend':
        this.addBackend();
        break;

      case 'remove_backend':
        if (data.port) {
          this.removeBackend(data.port);
        }
        break;

      case 'start_load_test':
        this.startLoadGenerator(data.rps || 1000);
        break;

      case 'stop_load_test':
        this.stopLoadGenerator();
        break;
    }
  }

  broadcast(message) {
    const data = JSON.stringify(message);
    this.wsClients.forEach(ws => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(data);
      }
    });
  }

  startApiServer() {
    const server = http.createServer((req, res) => {
      // CORS headers
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

      if (req.method === 'OPTIONS') {
        res.writeHead(200);
        res.end();
        return;
      }

      if (req.url === '/api/stats') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          stats: this.stats,
          backends: Array.from(this.backends.values()).map(b => this.getBackendInfo(b)),
          config: CONFIG
        }));
        return;
      }

      if (req.url === '/api/backends' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(Array.from(this.backends.values()).map(b => this.getBackendInfo(b))));
        return;
      }

      if (req.url === '/api/scale-up' && req.method === 'POST') {
        this.addBackend();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    server.listen(CONFIG.orchestratorPort, () => {
      console.log(`[Orchestrator] API server on http://localhost:${CONFIG.orchestratorPort}`);
    });
  }

  generatorProcess = null;
  generatorRps = 0;

  startLoadGenerator(targetRps) {
    this.generatorRps = targetRps;

    // If generator already running, just update RPS
    if (this.generatorProcess && !this.generatorProcess.killed) {
      this.generatorProcess.stdin.write(`${targetRps}\n`);
      console.log(`[Orchestrator] Updated generator RPS to ${targetRps}`);
      return;
    }

    console.log(`[Orchestrator] Starting load generator at ${targetRps} RPS`);

    this.generatorProcess = spawn(process.execPath, ['src/loadgenerator/generator.js'], {
      env: { ...process.env, RPS: targetRps.toString() },
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: process.cwd()
    });

    this.generatorProcess.stdout.on('data', (data) => {
      const output = data.toString().trim();
      if (output.includes('[Generator]')) {
        // Parse generator stats and broadcast to dashboard
        const match = output.match(/Actual: (\d+) RPS.*Success: ([\d.]+)%.*Errors: (\d+).*Latency: ([\d.]+)ms/);
        if (match) {
          this.broadcast({
            type: 'generator_stats',
            currentRps: parseInt(match[1]),
            targetRps: this.generatorRps,
            successRate: parseFloat(match[2]),
            errorCount: parseInt(match[3]),
            avgLatency: parseFloat(match[4])
          });
        }
      }
    });

    this.generatorProcess.stderr.on('data', (data) => {
      console.error(`[Generator Error] ${data.toString().trim()}`);
    });

    this.generatorProcess.on('exit', (code) => {
      console.log(`[Orchestrator] Generator exited with code ${code}`);
      this.generatorProcess = null;
    });

    this.broadcast({ type: 'load_test_started', targetRps });
  }

  updateGeneratorRps(rps) {
    this.generatorRps = rps;
    if (this.generatorProcess && !this.generatorProcess.killed) {
      this.generatorProcess.stdin.write(`${rps}\n`);
      console.log(`[Orchestrator] Generator RPS updated to ${rps}`);
    } else if (rps > 0) {
      // Start generator if not running and RPS > 0
      this.startLoadGenerator(rps);
    }
    this.broadcast({ type: 'target_rps_updated', value: rps });
  }

  stopLoadGenerator() {
    if (this.generatorProcess && !this.generatorProcess.killed) {
      this.generatorProcess.stdin.write('0\n');
      console.log('[Orchestrator] Generator stopped');
    }
    this.generatorRps = 0;
    this.broadcast({ type: 'load_test_stopped' });
  }

  async shutdown() {
    console.log('[Orchestrator] Shutting down...');

    // Stop generator
    if (this.generatorProcess && !this.generatorProcess.killed) {
      this.generatorProcess.kill();
    }

    // Stop all backends
    for (const [port] of this.backends) {
      await this.removeBackend(port);
    }

    // Close WebSocket server
    if (this.wsServer) {
      this.wsServer.close();
    }

    process.exit(0);
  }
}

// Start orchestrator
const orchestrator = new Orchestrator();
orchestrator.start();

process.on('SIGINT', () => orchestrator.shutdown());
process.on('SIGTERM', () => orchestrator.shutdown());
