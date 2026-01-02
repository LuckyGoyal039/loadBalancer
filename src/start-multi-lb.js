const { spawn } = require('child_process');

// Start multiple child load balancers + master
const STRESS_TEST = process.env.STRESS_TEST === 'true';

const childLBs = [
  { id: '1', port: 8081 },
  { id: '2', port: 8082 },
  { id: '3', port: 8083 },
  { id: '4', port: 8084 },
];

console.log('🚀 Starting Multi-LB Setup...\n');
console.log(`🧪 Stress Test Mode: ${STRESS_TEST ? 'ENABLED' : 'DISABLED'}\n`);

const processes = [];

// Start child LBs
childLBs.forEach((lb, index) => {
  setTimeout(() => {
    const env = {
      ...process.env,
      PORT: lb.port.toString(),
      LB_ID: lb.id,
      STRESS_TEST: STRESS_TEST.toString()
    };

    const child = spawn('node', ['child-lb.js'], {
      env,
      stdio: 'inherit',
      cwd: __dirname
    });

    processes.push(child);
    console.log(`✅ Started Child LB ${lb.id} on port ${lb.port}`);
  }, index * 500); // Stagger startup
});

// Start master LB after children are up
setTimeout(() => {
  const env = {
    ...process.env,
    STRESS_TEST: STRESS_TEST.toString()
  };

  const master = spawn('node', ['master-lb.js'], {
    env,
    stdio: 'inherit',
    cwd: __dirname
  });

  processes.push(master);
  console.log(`\n✅ Started Master LB on port 8080`);
  console.log(`\n📊 Architecture:`);
  console.log(`   Client → :8080 (Master) → [:8081, :8082, :8083, :8084] (Children) → Backends`);
  console.log(`\n🎯 Test with: autocannon -c 20000 -d 30 http://localhost:8080\n`);
}, childLBs.length * 500 + 1000);

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\n👋 Shutting down all load balancers...');
  processes.forEach(p => p.kill());
  process.exit(0);
});
