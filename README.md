# njmsquiz

NJMS Quiz Up — live quiz portal with a participant panel and a host admin panel.

## Health checks

- `GET /api/health` — JSON liveness response: `{ "ok": true, "app": "NJMS Quiz Up", "uptimeSeconds": <number> }`
- `GET /healthz` — JSON liveness response inside the container: `{ "ok": true, "app": "NJMS Quiz Up" }` (on AppJet hosting the public `/healthz` path is served by the edge as the app root page, so use `/api/health` for public probes)
