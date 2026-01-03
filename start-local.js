/**
 * Local Development Starter
 * Starts all components without Docker for testing on a single machine
 */

const { spawn } = require('child_process');

const processes = [];

function startProcess(name, scriptPath, env = {}) {
  console.log(`[Starter] Starting ${name}...`);

  const child = spawn(process.execPath, [scriptPath], {
    env: { ...process.env, ...env },
    stdio: 'inherit',
    cwd: process.cwd()
  });

  child.on('error', (err) => {
    console.error(`[${name}] Error: ${err.message}`);
  });

  child.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      console.log(`[${name}] Exited with code ${code}`);
    }
  });

  processes.push({ name, child });
  return child;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function main() {
  console.log('');
  console.log('===========================================================');
  console.log('     Auto-Scaling Load Balancer - Local Development        ');
  console.log('===========================================================');
  console.log('  Dashboard:      http://localhost:3000                    ');
  console.log('  Load Balancer:  http://localhost:8080                    ');
  console.log('  Orchestrator:   http://localhost:9000 (API)              ');
  console.log('                  ws://localhost:9001 (WebSocket)          ');
  console.log('===========================================================');
  console.log('');

  // 1. Start the orchestrator (which starts backends)
  startProcess('Orchestrator', 'src/orchestrator/orchestrator.js', {
    USE_DOCKER: 'false'
  });

  // Wait for orchestrator to start backends
  await sleep(2000);

  // 2. Start the load balancer
  startProcess('LoadBalancer', 'src/loadbalancer/loadBalancer.js');

  // Wait for LB to start
  await sleep(1000);

  // 3. Start the dashboard server
  startProcess('Dashboard', 'src/dashboard/server.js');

  console.log('');
  console.log('[Starter] All components started!');
  console.log('[Starter] Open http://localhost:3000 to view the dashboard');
  console.log('[Starter] Press Ctrl+C to stop all processes');
  console.log('');

  // Optional: Start load generator
  if (process.argv.includes('--with-generator')) {
    await sleep(1000);
    startProcess('LoadGenerator', 'src/loadgenerator/generator.js');
  }
}

// Cleanup on exit
function shutdown() {
  console.log('\n[Starter] Shutting down all processes...');

  processes.forEach(({ name, child }) => {
    console.log(`[Starter] Stopping ${name}...`);
    try {
      child.kill();
    } catch (e) {
      // Process may already be dead
    }
  });

  setTimeout(() => {
    console.log('[Starter] Goodbye!');
    process.exit(0);
  }, 500);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

main().catch((err) => {
  console.error('Startup error:', err);
  process.exit(1);
});
