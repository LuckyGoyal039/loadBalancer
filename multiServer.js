// start multiple backend servers for testing
const { spawn } = require('child_process');

const backends = [
  { id: 'A', port: 3001 },
  { id: 'B', port: 3002 },
  { id: 'C', port: 3003 }
];

console.log('🚀 Starting all backend servers...\n');

backends.forEach(({ id, port }) => {
  const child = spawn('node', ['server.js'], {
    env: { ...process.env, SERVER_ID: id, PORT: port },
    stdio: 'inherit'
  });

  child.on('error', (err) => {
    console.error(`❌ Failed to start server ${id}:`, err);
  });
});

process.on('SIGINT', () => {
  console.log('\n👋 Shutting down all backends...');
  process.exit(0);
});
