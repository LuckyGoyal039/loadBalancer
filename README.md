# Auto-Scaling Load Balancer

A from-scratch, Node.js implementation of a horizontally auto-scaling HTTP load balancer with a real-time web dashboard. The system spins up and tears down backend instances (Docker containers or local Node processes) based on live traffic, routes requests across the healthy pool, and visualizes everything as it happens.

Built as a learning project to understand what production-grade load balancers (NGINX, HAProxy, ELB) actually do under the hood — round-robin routing, health checks, dynamic backend discovery, and reactive autoscaling — without using any of them.

## What it does

- **Reverse proxies** HTTP traffic across a pool of backend servers using round-robin selection.
- **Auto-scales** the backend pool up and down based on requests-per-second per instance (scale up at 80% load, scale down at 30%).
- **Health-checks** backends every 5 seconds and removes unhealthy ones from rotation automatically.
- **Visualizes** live RPS, latency, per-backend metrics, and scaling events on a WebSocket-powered dashboard.
- **Generates load** with a built-in load generator so you can watch the system react in real time.

## Architecture

```
                          ┌──────────────────────┐
                          │  Dashboard (port 3000)│
                          │  HTML + WebSocket UI  │
                          └──────────▲───────────┘
                                     │ ws://9001
                                     │
┌─────────────┐    HTTP     ┌────────┴─────────┐    spawns    ┌──────────────┐
│   Client    │ ──────────► │  Load Balancer   │              │ Orchestrator │
│ (generator) │   :8080     │  round-robin     │ ◄─ /api/    ─│  :9000 API   │
└─────────────┘             │  + health checks │   backends   │  :9001 WS    │
                            └────────┬─────────┘              └──────┬───────┘
                                     │ proxies                       │ spawns /
                                     ▼                               │ kills
                            ┌────────────────────────────────────────┴┐
                            │   Backend pool (1–20 instances)         │
                            │   Docker containers OR local processes  │
                            │   each exposes /, /health, /metrics     │
                            └─────────────────────────────────────────┘
```

### Components

| Component | Path | Responsibility |
|---|---|---|
| **Load Balancer** | [src/loadbalancer/loadBalancer.js](src/loadbalancer/loadBalancer.js) | Accepts client traffic on `:8080`, round-robins to healthy backends, runs health checks, polls orchestrator for the latest pool. |
| **Orchestrator** | [src/orchestrator/orchestrator.js](src/orchestrator/orchestrator.js) | Owns the backend pool. Spawns/kills backends (Docker or `node` processes), collects metrics, decides when to scale, and broadcasts state over WebSocket. |
| **Backend** | [src/backend/server.js](src/backend/server.js) | Stateless HTTP server. Exposes `/` (work), `/health`, and `/metrics` (RPS, latency, connections). |
| **Dashboard** | [src/dashboard/index.html](src/dashboard/index.html) | Real-time UI showing per-backend RPS, scaling events, and controls to manually add/remove backends or drive load. |
| **Load Generator** | [src/loadgenerator/generator.js](src/loadgenerator/generator.js) | Fires HTTP traffic at the load balancer at a configurable RPS so you can trigger autoscaling. |

### How scaling decisions are made

The orchestrator collects `requestsPerSecond` from every backend's `/metrics` endpoint once per second and computes:

```
loadFactor = (totalRps / numBackends) / rpsPerBackend   // rpsPerBackend = 250
```

- `loadFactor > 0.8` → spawn a new backend (capped at `maxBackends = 20`)
- `loadFactor < 0.3` → kill the least-loaded backend (floor at `minBackends = 1`, with a 10s cooldown to prevent flapping)

## Ports

| Port | Service |
|---|---|
| `3000` | Dashboard UI |
| `8080` | Load balancer (send your traffic here) |
| `9000` | Orchestrator HTTP API |
| `9001` | Orchestrator WebSocket (dashboard ↔ orchestrator) |
| `3001+` | Backend instances (auto-assigned) |

## Setup

### Prerequisites

- Node.js 18+
- Docker (optional — only needed for the containerized mode)

### Install

```bash
npm install
```

## Running it

### Option 1 — Local mode (no Docker)

Spawns backends as child Node processes. Easiest way to try it out.

```bash
npm start
```

Then open **http://localhost:3000** for the dashboard. Send traffic to `http://localhost:8080`.

To also start the load generator automatically:

```bash
npm run start:with-generator
```

### Option 2 — Docker mode

Each backend runs as its own container. The orchestrator talks to the Docker daemon to spawn/kill containers.

```bash
# Build the backend image (and the other component images)
npm run docker:build:all

# Bring everything up
npm run docker:up

# Tail logs
npm run docker:logs

# Tear down
npm run docker:down
```

To include the load generator in the docker-compose stack:

```bash
docker-compose --profile testing up
```

### Option 3 — Run components individually

Useful for debugging.

```bash
npm run start:orchestrator   # orchestrator + initial backend
npm run start:lb             # load balancer
npm run start:dashboard      # static dashboard server
npm run start:generator      # load generator (interactive)
```

## Trying it out

1. Start the stack (`npm start`).
2. Open the dashboard at http://localhost:3000.
3. From the dashboard, click "Start Load Test" and dial up the target RPS — or run `npm run test:load` in another terminal.
4. Watch the backend count climb as RPS rises past `~200/instance`, then drop back down when you stop the generator.

### Manual benchmarking

```bash
# Hammer the load balancer with autocannon (100 connections, 30s)
npm run benchmark
```

## Configuration

Most knobs live in `CONFIG` blocks at the top of each component. The interesting ones in [src/orchestrator/orchestrator.js](src/orchestrator/orchestrator.js):

| Setting | Default | What it controls |
|---|---|---|
| `minBackends` | `1` | Floor for scale-down |
| `maxBackends` | `20` | Ceiling for scale-up |
| `rpsPerBackend` | `250` | Target RPS each backend should handle |
| `scaleUpThreshold` | `0.8` | Scale up when avg load > 80% |
| `scaleDownThreshold` | `0.3` | Scale down when avg load < 30% |
| `scaleDownDelay` | `10000` ms | Cooldown between scale-down events |

Environment variables:

- `USE_DOCKER=true|false` — orchestrator backend driver (Docker containers vs. local processes)
- `LB_PORT` — load balancer listen port (default `8080`)
- `ORCHESTRATOR_HOST` / `ORCHESTRATOR_PORT` — where the load balancer fetches the backend list from

## Project layout

```
loadBalancer/
├── docker-compose.yml         # full stack: dashboard + orchestrator + LB + (optional) generator
├── start-local.js             # one-command local startup (no Docker)
├── package.json
└── src/
    ├── backend/               # stateless HTTP backend (the thing being scaled)
    ├── loadbalancer/          # round-robin reverse proxy
    ├── orchestrator/          # the brain — scaling + lifecycle + WS broadcast
    ├── dashboard/             # static HTML/JS real-time UI
    └── loadgenerator/         # HTTP load generator
```

## Limitations

This is a learning project, not a production load balancer. Some deliberate simplifications:

- **Round-robin only.** No least-connections, weighted, IP-hash, or sticky-session strategies.
- **HTTP/1.1 only.** No HTTPS termination, no HTTP/2, no WebSocket proxying.
- **Single load balancer.** The LB itself is not HA — it's a single point of failure.
- **No persistence.** Metrics are in-memory; restart loses history.
- **Trust boundary.** Headers like `X-Forwarded-For` are set but not sanitized from incoming requests.
