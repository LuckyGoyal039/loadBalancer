const cluster = require('cluster');
const os = require('os');
const express = require('express');
const app = express();

const PORT = process.env.PORT || 3001;
const SERVER_ID = process.env.SERVER_ID || 'A';
const NUM_WORKERS = Math.max(2, Math.floor(os.cpus().length / 2));

if (cluster.isPrimary) {
    console.log(`\n✅ Backend Server ${SERVER_ID} Master starting on port ${PORT}`);
    console.log(`👷 Forking ${NUM_WORKERS} workers...\n`);

    for (let i = 0; i < NUM_WORKERS; i++) {
        cluster.fork();
    }

    cluster.on('exit', (worker) => {
        console.log(`⚠️  Server ${SERVER_ID} Worker ${worker.process.pid} died. Restarting...`);
        cluster.fork();
    });

} else {
    app.get('/health', (req, res) => {
        res.json({ status: 'healthy', server: SERVER_ID });
    });

    app.get('/', (req, res) => {
        res.json({ server: SERVER_ID, port: PORT, timestamp: Date.now() });
    });

    const server = app.listen(PORT, () => {
        console.log(`👷 Server ${SERVER_ID} Worker ${process.pid} listening on port ${PORT}`);
    });

    server.keepAliveTimeout = 65000;
    server.headersTimeout = 66000;
}