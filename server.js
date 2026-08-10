const express = require('express');
const app = express();

const PORT = process.env.PORT || 3001;
const SERVER_ID = process.env.SERVER_ID || 'A';

app.get('/', (req, res) => {
    res.json({ server: SERVER_ID, port: PORT, timestamp: Date.now() });
});

app.get('/health', (req, res) => {
    res.json({ status: 'healthy', server: SERVER_ID });
});

app.listen(PORT, () => {
    console.log(`Server ${SERVER_ID} listening on port ${PORT}`);
});