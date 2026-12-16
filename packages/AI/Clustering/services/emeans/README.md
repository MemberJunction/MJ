# MemberJunction Faiss E-Means Service

Standalone HTTP microservice wrapping Meta FAIR's official Faiss e-means implementation (`faiss.contrib.e_means`) for large-scale streaming clustering via `RemoteEMeansClusterDriver` in `@memberjunction/clustering-engine`.

Running e-means as an optional external URL-configured service keeps MJAPI free of Python, Faiss, and CUDA runtime dependencies while enabling independent CPU or GPU scaling for corpora above `LargeScaleThreshold` (default `50,000` vectors).

## Features

- **Official Faiss E-Means**: Uses `faiss.contrib.e_means.NumpyEmeans` on CPU by default, with optional CUDA GPU execution via `faiss.contrib.e_means.Emeans` when `EMEANS_USE_GPU=true` and PyTorch CUDA is available.
- **Chunked Streaming Session Protocol**: Streams batches incrementally (`POST /v1/sessions` → `POST /v1/sessions/{id}/chunks` → `POST /v1/sessions/{id}/finalize`) without forcing single-request full-corpus JSON payloads.
- **Binary Float32 & JSON Upload**: Accepts compact little-endian binary Float32 frames (`application/octet-stream` with `[uint32 count, uint32 dims]` header) as well as JSON `{ "vectors": [...] }`, with idempotent `X-Chunk-Index` retry deduplication.
- **Cosine & Euclidean Support**: L2-normalizes vectors for cosine clustering, supports deterministic `seed` forwarding, and returns re-normalized unit centroids, per-vector assignments, and distances.
- **Resource & Lifecycle Guards**: Enforces configurable `max_vectors_per_session`, `max_concurrent_sessions`, `max_chunk_bytes`, and idle `session_ttl_seconds` eviction alongside `DELETE /v1/sessions/{id}` cleanup.

## Installation & Running

```bash
cd packages/AI/Clustering/services/emeans
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# Start on loopback port 8090 (set EMEANS_API_KEY before binding non-loopback interfaces)
uvicorn app:app --host 127.0.0.1 --port 8090
```

To enable GPU acceleration on CUDA hosts, install a CUDA-enabled PyTorch wheel alongside `requirements.txt` and set `EMEANS_USE_GPU=true`.

## Configuration

### Python Service Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `EMEANS_HOST` | `127.0.0.1` | Bind address when running `python app.py` (non-loopback requires `EMEANS_API_KEY`) |
| `EMEANS_PORT` | `8090` | Listen port when running `python app.py` |
| `EMEANS_API_KEY` | *(unset)* | Optional bearer / `X-API-Key` shared secret enforced on all clustering/session endpoints |
| `EMEANS_ALLOW_UNAUTHENTICATED_REMOTE` | `false` | Explicit opt-in allowing non-loopback `EMEANS_HOST` binds without `EMEANS_API_KEY` (default refuses startup) |
| `EMEANS_USE_GPU` | `false` | Enable PyTorch CUDA `faiss.contrib.e_means.Emeans` when CUDA is available |
| `EMEANS_MAX_VECTORS_PER_SESSION` | `2000000` | Maximum vectors accepted in a single session or `/cluster` request |
| `EMEANS_MAX_CONCURRENT_SESSIONS` | `32` | Maximum simultaneous active streaming sessions |
| `EMEANS_SESSION_TTL_SECONDS` | `900` | Idle TTL (seconds) before unfinalized sessions are evicted |
| `EMEANS_MAX_CHUNK_BYTES` | `67108864` | Maximum byte size per chunk upload (`64 MiB`) |

### Wiring into MJAPI / `@memberjunction/clustering-engine`

Set the service URL (and optional API key) in the Node process environment:

```bash
export MJ_EMEANS_SERVICE_URL=http://emeans-service.internal:8090
export MJ_EMEANS_API_KEY=your-shared-secret
# Optional comma-separated host allowlist if dynamic ClusterConfig.DriverOptions.ServiceUrl overrides are used:
export MJ_EMEANS_ALLOWED_HOSTS=emeans-service.internal:8090
```

When `MJ_EMEANS_SERVICE_URL` or constructor `ServiceUrl` is configured (or when `MJ_EMEANS_ALLOWED_HOSTS` / constructor `AllowedHosts` / constructor `AllowServiceUrlOverride` permits a caller-supplied `ClusterConfig.DriverOptions.ServiceUrl`), `ClusteringEngine.ResolveDriver()` automatically routes K-Means runs exceeding `LargeScaleThreshold` (`50,000` by default) to `RemoteEMeansClusterDriver`. When no server-side URL/allowlist/override is configured, `IsConfigured()` returns `false` (caller-supplied `ClusterConfig.DriverOptions.ServiceUrl` fails closed) and `ClusteringEngine` falls back seamlessly to `InProcessClusterDriver`.

## HTTP API Reference

| Method & Path | Alias(es) | Purpose |
|---|---|---|
| `GET /v1/health` | `GET /health` | Service status, Faiss version, active backend (`faiss-cpu` / `faiss-gpu`), active session count, and limits |
| `POST /v1/sessions` | `POST /sessions`, `POST /v1/sessions/start` | Initialize a streaming clustering session (`k`, `metric`, optional `seed`, `nepochs`, `batch_law`, `dimensions`) |
| `POST /v1/sessions/{id}/chunks` | `POST /sessions/{id}/chunks`, `POST /v1/sessions/{id}/append` | Append a binary Float32 frame (`application/octet-stream`) or JSON vector batch (`application/json`) |
| `POST /v1/sessions/{id}/finalize` | `POST /v1/sessions/{id}/run`, `POST /sessions/{id}/finalize` | Run Faiss e-means, return `centroids`, `assignments`, `distances`, `inertia`, and free session buffers |
| `DELETE /v1/sessions/{id}` | `DELETE /sessions/{id}` | Abort an in-progress session and release buffered chunks |
| `POST /v1/cluster` | `POST /cluster` | Single-shot JSON clustering endpoint for smaller payloads |

## Running Tests

```bash
pytest -v packages/AI/Clustering/services/emeans/test_app.py
```
