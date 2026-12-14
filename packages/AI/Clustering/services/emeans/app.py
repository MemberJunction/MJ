"""Standalone FastAPI HTTP service wrapping Meta FAIR's official Faiss e-means library.

Supports:
- ``GET /health`` and ``GET /v1/health``: Service readiness, Faiss/backend info, and limits.
- ``POST /cluster`` and ``POST /v1/cluster``: Single-shot clustering for smaller payloads.
- Streaming session protocol (chunked binary Float32 or JSON upload):
  - ``POST /v1/sessions`` (and ``/sessions``, ``/sessions/start``, ``/v1/sessions/start``)
  - ``POST /v1/sessions/{session_id}/chunks`` (and ``/append``, unversioned aliases)
  - ``POST /v1/sessions/{session_id}/finalize`` (and ``/run``, unversioned aliases)
  - ``DELETE /v1/sessions/{session_id}`` (and unversioned alias)
"""

from __future__ import annotations

import hmac
import logging
import os
import struct
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Literal, Optional

import faiss
from faiss.contrib.e_means import NumpyEmeans
from fastapi import Depends, FastAPI, Header, HTTPException, Request, status
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool
import numpy as np

logger = logging.getLogger("mj.emeans")

SERVICE_VERSION = "1.0.0"
BINARY_HEADER_FORMAT = "<II"  # little-endian uint32 vector count + uint32 dims
BINARY_HEADER_SIZE = struct.calcsize(BINARY_HEADER_FORMAT)

HTTP_413_TOO_LARGE = getattr(status, "HTTP_413_CONTENT_TOO_LARGE", 413)
DEFAULT_MAX_VECTORS_PER_SESSION = 2_000_000
DEFAULT_MAX_CONCURRENT_SESSIONS = 32
DEFAULT_SESSION_TTL_SECONDS = 900.0
DEFAULT_MAX_CHUNK_BYTES = 64 * 1024 * 1024  # 64 MiB


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
        return value if value > 0 else default
    except ValueError:
        return default


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
        return value if value > 0 else default
    except ValueError:
        return default


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.environ.get(name, "").strip().lower()
    if not raw:
        return default
    return raw in ("1", "true", "yes", "on")


@dataclass(frozen=True)
class ServiceSettings:
    """Runtime limits and backend configuration loaded from environment variables."""

    max_vectors_per_session: int = field(
        default_factory=lambda: _env_int("EMEANS_MAX_VECTORS_PER_SESSION", DEFAULT_MAX_VECTORS_PER_SESSION)
    )
    max_concurrent_sessions: int = field(
        default_factory=lambda: _env_int("EMEANS_MAX_CONCURRENT_SESSIONS", DEFAULT_MAX_CONCURRENT_SESSIONS)
    )
    session_ttl_seconds: float = field(
        default_factory=lambda: _env_float("EMEANS_SESSION_TTL_SECONDS", DEFAULT_SESSION_TTL_SECONDS)
    )
    max_chunk_bytes: int = field(
        default_factory=lambda: _env_int("EMEANS_MAX_CHUNK_BYTES", DEFAULT_MAX_CHUNK_BYTES)
    )
    use_gpu: bool = field(default_factory=lambda: _env_bool("EMEANS_USE_GPU", False))
    api_key: Optional[str] = field(default_factory=lambda: os.environ.get("EMEANS_API_KEY", "").strip() or None)


def _detect_gpu_support() -> tuple[bool, Optional[Any]]:
    """Return `(gpu_available, torch_emeans_cls)` when PyTorch CUDA is available."""
    try:
        import torch  # type: ignore[import-not-found]
        from faiss.contrib.e_means import Emeans  # type: ignore[attr-defined]

        return bool(torch.cuda.is_available()), Emeans
    except Exception:
        return False, None


def _normalize_seed(seed: Optional[int | float]) -> Optional[int]:
    """Normalize an optional numeric seed into uint32 [0, 2**32 - 1] matching SeededRandom.ts."""
    if seed is None:
        return None
    if isinstance(seed, float):
        if not np.isfinite(seed):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Seed must be a finite number.")
        seed = int(seed)
    return int(seed) & 0xFFFFFFFF


class StartSessionRequest(BaseModel):
    k: int = Field(..., ge=1, description="Target cluster count (>= 1).")
    metric: Literal["cosine", "euclidean"] = "cosine"
    seed: Optional[int | float] = Field(default=None, description="Optional deterministic random seed.")
    nepochs: float = Field(default=5.0, gt=0.0, description="Training epoch budget.")
    batch_law: Literal["auto", "quality", "throughput"] = "auto"
    dimensions: Optional[int] = Field(default=None, ge=1, description="Optional expected vector dimensionality.")


class StartSessionResponse(BaseModel):
    session_id: str
    k: int
    metric: Literal["cosine", "euclidean"]
    seed: Optional[int] = None
    nepochs: float
    batch_law: Literal["auto", "quality", "throughput"]
    expires_at: float


class AppendChunkJsonRequest(BaseModel):
    vectors: list[list[float]]


class AppendChunkResponse(BaseModel):
    session_id: str
    chunk_count: int
    chunk_vectors: int
    total_vectors: int
    dimensions: int


class FinalizeSessionRequest(BaseModel):
    nepochs: Optional[float] = Field(default=None, gt=0.0)
    batch_law: Optional[Literal["auto", "quality", "throughput"]] = None
    seed: Optional[int | float] = None


class ClusterRequest(BaseModel):
    vectors: list[list[float]]
    k: int = Field(..., ge=1)
    metric: Literal["cosine", "euclidean"] = "cosine"
    seed: Optional[int | float] = None
    nepochs: float = Field(default=5.0, gt=0.0)
    batch_law: Literal["auto", "quality", "throughput"] = "auto"


class ClusterResponse(BaseModel):
    session_id: Optional[str] = None
    centroids: list[list[float]]
    assignments: list[int]
    distances: list[float]
    iterations: int
    inertia: float
    metric: Literal["cosine", "euclidean"]
    seed: Optional[int] = None
    vector_count: int
    dimensions: int
    cluster_duration_ms: float
    backend: str


@dataclass
class StreamingSession:
    session_id: str
    k: int
    metric: Literal["cosine", "euclidean"]
    seed: Optional[int]
    nepochs: float
    batch_law: Literal["auto", "quality", "throughput"]
    dimensions: Optional[int]
    created_at: float
    last_activity: float
    chunks: list[np.ndarray] = field(default_factory=list)
    total_vectors: int = 0
    received_chunk_indices: set[int] = field(default_factory=set)
    finalizing: bool = False


class SessionStore:
    """Thread-safe in-memory streaming session registry with idle TTL eviction."""

    def __init__(self, settings: ServiceSettings) -> None:
        self._settings = settings
        self._lock = threading.Lock()
        self._sessions: dict[str, StreamingSession] = {}

    def evict_expired(self, now: Optional[float] = None) -> int:
        current = now if now is not None else time.monotonic()
        with self._lock:
            expired_ids = [
                sid
                for sid, sess in self._sessions.items()
                if not sess.finalizing and (current - sess.last_activity) > self._settings.session_ttl_seconds
            ]
            for sid in expired_ids:
                sess = self._sessions.pop(sid)
                sess.chunks.clear()
            return len(expired_ids)

    def active_count(self) -> int:
        with self._lock:
            return len(self._sessions)

    def create(self, req: StartSessionRequest) -> StreamingSession:
        self.evict_expired()
        now = time.monotonic()
        with self._lock:
            if len(self._sessions) >= self._settings.max_concurrent_sessions:
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail=f"Maximum concurrent sessions ({self._settings.max_concurrent_sessions}) reached.",
                )
            sid = str(uuid.uuid4())
            session = StreamingSession(
                session_id=sid,
                k=req.k,
                metric=req.metric,
                seed=_normalize_seed(req.seed),
                nepochs=req.nepochs,
                batch_law=req.batch_law,
                dimensions=req.dimensions,
                created_at=now,
                last_activity=now,
            )
            self._sessions[sid] = session
            return session

    def append_chunk(
        self,
        session_id: str,
        matrix: np.ndarray,
        chunk_index: Optional[int] = None,
    ) -> AppendChunkResponse:
        self.evict_expired()
        with self._lock:
            session = self._sessions.get(session_id)
            if session is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Session '{session_id}' not found.")
            if session.finalizing:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Session '{session_id}' is already finalizing.",
                )

            session.last_activity = time.monotonic()
            if chunk_index is not None and chunk_index in session.received_chunk_indices:
                return AppendChunkResponse(
                    session_id=session_id,
                    chunk_count=len(session.chunks),
                    chunk_vectors=int(matrix.shape[0]),
                    total_vectors=session.total_vectors,
                    dimensions=session.dimensions or int(matrix.shape[1]),
                )

            if matrix.ndim != 2 or matrix.shape[1] < 1:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Chunk must be a 2D non-empty vector matrix.")
            if not np.all(np.isfinite(matrix)):
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Vectors must contain only finite numeric values.")

            dims = int(matrix.shape[1])
            if session.dimensions is None:
                session.dimensions = dims
            elif session.dimensions != dims:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Vector dimensionality mismatch: expected {session.dimensions}, got {dims}.",
                )

            new_total = session.total_vectors + int(matrix.shape[0])
            if new_total > self._settings.max_vectors_per_session:
                raise HTTPException(
                    status_code=HTTP_413_TOO_LARGE,
                    detail=f"Session vector count ({new_total}) exceeds limit ({self._settings.max_vectors_per_session}).",
                )

            if matrix.shape[0] > 0:
                session.chunks.append(np.ascontiguousarray(matrix, dtype=np.float32))
                session.total_vectors = new_total
            if chunk_index is not None:
                session.received_chunk_indices.add(chunk_index)

            return AppendChunkResponse(
                session_id=session_id,
                chunk_count=len(session.chunks),
                chunk_vectors=int(matrix.shape[0]),
                total_vectors=session.total_vectors,
                dimensions=session.dimensions,
            )

    def acquire_for_finalize(self, session_id: str) -> StreamingSession:
        self.evict_expired()
        with self._lock:
            session = self._sessions.get(session_id)
            if session is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Session '{session_id}' not found.")
            if session.finalizing:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Session '{session_id}' is already finalizing.",
                )
            session.finalizing = True
            return session

    def remove(self, session_id: str) -> bool:
        with self._lock:
            session = self._sessions.pop(session_id, None)
            if session is not None:
                session.chunks.clear()
                return True
            return False


def _normalize_rows_l2(matrix: np.ndarray, *, in_place: bool = False) -> np.ndarray:
    """L2-normalize rows safely (zero rows stay zero without NaN)."""
    if in_place and matrix.dtype == np.float32 and matrix.flags.writeable and matrix.flags.c_contiguous:
        out = matrix
    else:
        out = np.array(matrix, dtype=np.float32, copy=True)
    if out.size == 0:
        return out
    norms = np.linalg.norm(out, axis=1, keepdims=True)
    nonzero = norms[:, 0] > 0.0
    out[nonzero] /= norms[nonzero]
    return out


def _assemble_chunks_inplace(chunks: list[np.ndarray]) -> np.ndarray:
    """Assemble session chunks into one contiguous float32 buffer while releasing chunk references."""
    if len(chunks) == 1:
        single = chunks.pop()
        return np.ascontiguousarray(single, dtype=np.float32)
    total_rows = sum(int(c.shape[0]) for c in chunks)
    dims = int(chunks[0].shape[1])
    out = np.empty((total_rows, dims), dtype=np.float32)
    offset = 0
    while chunks:
        chunk = chunks.pop(0)
        rows = int(chunk.shape[0])
        out[offset : offset + rows] = chunk
        offset += rows
    return out


def _decode_binary_float32_frame(raw_body: bytes) -> np.ndarray:
    if len(raw_body) < BINARY_HEADER_SIZE:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Binary chunk payload shorter than 8-byte header.",
        )
    count, dims = struct.unpack(BINARY_HEADER_FORMAT, raw_body[:BINARY_HEADER_SIZE])
    if dims < 1:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Binary chunk dimensions must be >= 1.")
    expected_bytes = BINARY_HEADER_SIZE + count * dims * 4
    if len(raw_body) != expected_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Binary chunk byte length mismatch: expected {expected_bytes}, got {len(raw_body)}.",
        )
    if count == 0:
        return np.empty((0, dims), dtype=np.float32)
    view = np.frombuffer(raw_body, dtype="<f4", offset=BINARY_HEADER_SIZE)
    return view.reshape((count, dims)).copy()


def _parse_json_vectors(vectors: list[list[float]]) -> np.ndarray:
    if len(vectors) == 0:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="JSON vectors array cannot be empty.")
    first_len = len(vectors[0])
    if first_len < 1:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Vector dimensionality must be >= 1.")
    for idx, row in enumerate(vectors):
        if len(row) != first_len:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Inconsistent vector dimensionality at row {idx}: expected {first_len}, got {len(row)}.",
            )
    arr = np.asarray(vectors, dtype=np.float32)
    if not np.all(np.isfinite(arr)):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Vectors must contain only finite numeric values.")
    return arr


def _run_emeans_clustering(
    matrix: np.ndarray,
    k: int,
    metric: Literal["cosine", "euclidean"],
    seed: Optional[int],
    nepochs: float,
    batch_law: Literal["auto", "quality", "throughput"],
    settings: ServiceSettings,
    session_id: Optional[str] = None,
) -> ClusterResponse:
    """Execute Faiss e-means over `matrix` and return centroids, assignments, and distances."""
    start_ns = time.perf_counter_ns()
    n, dims = int(matrix.shape[0]), int(matrix.shape[1]) if matrix.ndim == 2 else 0
    if n == 0:
        return ClusterResponse(
            session_id=session_id,
            centroids=[],
            assignments=[],
            distances=[],
            iterations=0,
            inertia=0.0,
            metric=metric,
            seed=seed,
            vector_count=0,
            dimensions=dims,
            cluster_duration_ms=0.0,
            backend="faiss-cpu",
        )

    effective_k = min(k, n)
    spherical = metric == "cosine"
    work = _normalize_rows_l2(matrix, in_place=True) if spherical else np.ascontiguousarray(matrix, dtype=np.float32)
    normalized_seed = _normalize_seed(seed)
    effective_seed = normalized_seed if normalized_seed is not None else 1234

    gpu_available, torch_emeans_cls = _detect_gpu_support()
    use_gpu_backend = settings.use_gpu and gpu_available and torch_emeans_cls is not None

    if use_gpu_backend:
        import torch  # type: ignore[import-not-found]

        backend_name = "faiss-gpu"
        tensor_x = torch.from_numpy(work).to("cuda")
        solver = torch_emeans_cls(
            d=dims,
            k=effective_k,
            nepochs=float(nepochs),
            batch_law=batch_law,
            seed=effective_seed,
            spherical=spherical,
            capture_assignments=True,
        )
        centroids_raw, _ = solver.train(tensor_x)
        dists_raw, labels_raw = solver.assign(tensor_x)
        centroids_np = centroids_raw.detach().cpu().numpy().astype(np.float32, copy=False)
        labels_np = labels_raw.detach().cpu().numpy()
        dists_np = dists_raw.detach().cpu().numpy().astype(np.float64, copy=False)
    else:
        backend_name = "faiss-cpu"
        solver = NumpyEmeans(
            d=dims,
            k=effective_k,
            nepochs=float(nepochs),
            batch_law=batch_law,
            seed=effective_seed,
            spherical=spherical,
            capture_assignments=True,
        )
        centroids_np, _ = solver.train(work)
        dists_np, labels_np = solver.assign(work)

    if spherical:
        centroids_np = _normalize_rows_l2(centroids_np)
        # For spherical=True, NumpyEmeans.assign returns inner-product similarity in [-1, 1].
        cosine_dists = np.maximum(0.0, 1.0 - dists_np.astype(np.float64, copy=False))
        distances_list = cosine_dists.tolist()
        inertia = float(np.sum(2.0 * cosine_dists))
    else:
        sq_l2 = np.maximum(0.0, dists_np.astype(np.float64, copy=False))
        inertia = float(np.sum(sq_l2))
        distances_list = np.sqrt(sq_l2).tolist()

    elapsed_ms = max(0.0, (time.perf_counter_ns() - start_ns) / 1_000_000.0)
    iterations = max(1, int(round(float(nepochs))))

    return ClusterResponse(
        session_id=session_id,
        centroids=centroids_np.astype(np.float64).tolist(),
        assignments=[int(label) for label in labels_np.tolist()],
        distances=distances_list,
        iterations=iterations,
        inertia=inertia,
        metric=metric,
        seed=seed,
        vector_count=n,
        dimensions=dims,
        cluster_duration_ms=round(elapsed_ms, 3),
        backend=backend_name,
    )


def create_app(settings: Optional[ServiceSettings] = None) -> FastAPI:
    """Create a configured FastAPI application instance."""
    resolved_settings = settings or ServiceSettings()
    store = SessionStore(resolved_settings)

    app = FastAPI(title="MemberJunction Faiss E-Means Service", version=SERVICE_VERSION)
    app.state.settings = resolved_settings
    app.state.session_store = store

    def verify_auth(
        authorization: Optional[str] = Header(default=None),
        x_api_key: Optional[str] = Header(default=None),
    ) -> None:
        expected = resolved_settings.api_key
        if not expected:
            return
        token: Optional[str] = None
        if authorization:
            parts = authorization.split(" ", 1)
            token = parts[1].strip() if len(parts) == 2 and parts[0].lower() == "bearer" else authorization.strip()
        elif x_api_key:
            token = x_api_key.strip()
        if not token or not hmac.compare_digest(token, expected):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or missing API key.")

    @app.get("/health")
    @app.get("/v1/health")
    async def health() -> dict[str, Any]:
        store.evict_expired()
        gpu_available, _ = _detect_gpu_support()
        backend = "faiss-gpu" if (resolved_settings.use_gpu and gpu_available) else "faiss-cpu"
        return {
            "status": "ok",
            "service": "mj-emeans",
            "version": SERVICE_VERSION,
            "faiss_version": getattr(faiss, "__version__", "unknown"),
            "backend": backend,
            "gpu_available": gpu_available,
            "active_sessions": store.active_count(),
            "limits": {
                "max_vectors_per_session": resolved_settings.max_vectors_per_session,
                "max_concurrent_sessions": resolved_settings.max_concurrent_sessions,
                "session_ttl_seconds": resolved_settings.session_ttl_seconds,
                "max_chunk_bytes": resolved_settings.max_chunk_bytes,
            },
        }

    @app.post("/sessions", response_model=StartSessionResponse, status_code=status.HTTP_201_CREATED)
    @app.post("/sessions/start", response_model=StartSessionResponse, status_code=status.HTTP_201_CREATED)
    @app.post("/v1/sessions", response_model=StartSessionResponse, status_code=status.HTTP_201_CREATED)
    @app.post("/v1/sessions/start", response_model=StartSessionResponse, status_code=status.HTTP_201_CREATED)
    async def start_session(
        payload: StartSessionRequest,
        _: None = Depends(verify_auth),
    ) -> StartSessionResponse:
        session = store.create(payload)
        return StartSessionResponse(
            session_id=session.session_id,
            k=session.k,
            metric=session.metric,
            seed=session.seed,
            nepochs=session.nepochs,
            batch_law=session.batch_law,
            expires_at=time.time() + resolved_settings.session_ttl_seconds,
        )

    @app.post("/sessions/{session_id}/chunks", response_model=AppendChunkResponse)
    @app.post("/sessions/{session_id}/append", response_model=AppendChunkResponse)
    @app.post("/v1/sessions/{session_id}/chunks", response_model=AppendChunkResponse)
    @app.post("/v1/sessions/{session_id}/append", response_model=AppendChunkResponse)
    async def append_chunk(
        session_id: str,
        request: Request,
        x_chunk_index: Optional[str] = Header(default=None),
        _: None = Depends(verify_auth),
    ) -> AppendChunkResponse:
        raw_body = await request.body()
        if len(raw_body) > resolved_settings.max_chunk_bytes:
            raise HTTPException(
                status_code=HTTP_413_TOO_LARGE,
                detail=f"Chunk payload ({len(raw_body)} bytes) exceeds max_chunk_bytes ({resolved_settings.max_chunk_bytes}).",
            )

        parsed_chunk_idx: Optional[int] = None
        if x_chunk_index is not None and x_chunk_index.strip():
            try:
                parsed_chunk_idx = int(x_chunk_index.strip())
            except ValueError as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Invalid X-Chunk-Index header '{x_chunk_index}'.",
                ) from exc

        content_type = request.headers.get("content-type", "").lower()
        if "application/octet-stream" in content_type:
            matrix = _decode_binary_float32_frame(raw_body)
        else:
            try:
                body_obj = await request.json()
                req = AppendChunkJsonRequest.model_validate(body_obj)
            except Exception as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Invalid JSON chunk payload: {exc}",
                ) from exc
            matrix = _parse_json_vectors(req.vectors)

        return store.append_chunk(session_id, matrix, parsed_chunk_idx)

    @app.post("/sessions/{session_id}/finalize", response_model=ClusterResponse)
    @app.post("/sessions/{session_id}/run", response_model=ClusterResponse)
    @app.post("/v1/sessions/{session_id}/finalize", response_model=ClusterResponse)
    @app.post("/v1/sessions/{session_id}/run", response_model=ClusterResponse)
    async def finalize_session(
        session_id: str,
        payload: Optional[FinalizeSessionRequest] = None,
        _: None = Depends(verify_auth),
    ) -> ClusterResponse:
        session = store.acquire_for_finalize(session_id)
        try:
            nepochs = payload.nepochs if payload and payload.nepochs is not None else session.nepochs
            batch_law = payload.batch_law if payload and payload.batch_law is not None else session.batch_law
            seed = payload.seed if payload and payload.seed is not None else session.seed

            if not session.chunks:
                empty_matrix = np.empty((0, session.dimensions or 0), dtype=np.float32)
                return await run_in_threadpool(
                    _run_emeans_clustering,
                    empty_matrix,
                    session.k,
                    session.metric,
                    _normalize_seed(seed),
                    nepochs,
                    batch_law,
                    resolved_settings,
                    session_id=session_id,
                )

            matrix = _assemble_chunks_inplace(session.chunks)
            return await run_in_threadpool(
                _run_emeans_clustering,
                matrix,
                session.k,
                session.metric,
                _normalize_seed(seed),
                nepochs,
                batch_law,
                resolved_settings,
                session_id=session_id,
            )
        finally:
            store.remove(session_id)

    @app.delete("/sessions/{session_id}")
    @app.delete("/v1/sessions/{session_id}")
    async def delete_session(
        session_id: str,
        _: None = Depends(verify_auth),
    ) -> dict[str, Any]:
        deleted = store.remove(session_id)
        if not deleted:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Session '{session_id}' not found.")
        return {"deleted": True, "session_id": session_id}

    @app.post("/cluster", response_model=ClusterResponse)
    @app.post("/v1/cluster", response_model=ClusterResponse)
    async def cluster_oneshot(
        payload: ClusterRequest,
        _: None = Depends(verify_auth),
    ) -> ClusterResponse:
        if len(payload.vectors) == 0:
            empty = np.empty((0, 0), dtype=np.float32)
            return await run_in_threadpool(
                _run_emeans_clustering,
                empty,
                payload.k,
                payload.metric,
                _normalize_seed(payload.seed),
                payload.nepochs,
                payload.batch_law,
                resolved_settings,
            )
        if len(payload.vectors) > resolved_settings.max_vectors_per_session:
            raise HTTPException(
                status_code=HTTP_413_TOO_LARGE,
                detail=f"Vector count ({len(payload.vectors)}) exceeds limit ({resolved_settings.max_vectors_per_session}).",
            )
        matrix = _parse_json_vectors(payload.vectors)
        return await run_in_threadpool(
            _run_emeans_clustering,
            matrix,
            payload.k,
            payload.metric,
            _normalize_seed(payload.seed),
            payload.nepochs,
            payload.batch_law,
            resolved_settings,
        )

    return app


app = create_app()


if __name__ == "__main__":
    import uvicorn

    host = os.environ.get("EMEANS_HOST", "127.0.0.1")
    port = _env_int("EMEANS_PORT", 8090)
    if (
        host not in ("127.0.0.1", "localhost", "::1")
        and not os.environ.get("EMEANS_API_KEY", "").strip()
        and not _env_bool("EMEANS_ALLOW_UNAUTHENTICATED_REMOTE", False)
    ):
        raise SystemExit(
            f"Refusing to bind e-means service to non-loopback address {host}:{port} without EMEANS_API_KEY "
            "(set EMEANS_API_KEY, bind 127.0.0.1, or explicitly opt in with EMEANS_ALLOW_UNAUTHENTICATED_REMOTE=true)."
        )
    uvicorn.run("app:app", host=host, port=port, reload=False)
