"""Unit tests for the standalone MemberJunction Python Faiss e-means HTTP service."""

from __future__ import annotations

import math
import struct
import time

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("faiss")
pytest.importorskip("httpx")

from fastapi.testclient import TestClient  # noqa: E402
import numpy as np  # noqa: E402

from app import ServiceSettings, create_app  # noqa: E402


def _encode_binary_chunk(vectors: list[list[float]]) -> bytes:
    count = len(vectors)
    dims = len(vectors[0]) if count > 0 else 0
    header = struct.pack("<II", count, dims)
    flat = np.asarray(vectors, dtype="<f4").tobytes()
    return header + flat


def _make_clustered_dataset(seed: int = 123) -> list[list[float]]:
    rng = np.random.default_rng(seed)
    centers = [
        [8.0, 0.0, 0.0, 0.0],
        [0.0, 8.0, 0.0, 0.0],
        [0.0, 0.0, 8.0, 0.0],
    ]
    rows: list[list[float]] = []
    for c in centers:
        for _ in range(15):
            pt = (np.asarray(c) + rng.normal(0.0, 0.15, size=4)).tolist()
            rows.append([float(x) for x in pt])
    return rows


def test_health() -> None:
    app = create_app(ServiceSettings(max_vectors_per_session=500, max_concurrent_sessions=4, session_ttl_seconds=60.0))
    client = TestClient(app)

    for path in ("/health", "/v1/health"):
        resp = client.get(path)
        assert resp.status_code == 200
        payload = resp.json()
        assert payload["status"] == "ok"
        assert payload["service"] == "mj-emeans"
        assert payload["backend"] in ("faiss-cpu", "faiss-gpu")
        assert "faiss_version" in payload
        assert payload["active_sessions"] == 0
        assert payload["limits"]["max_vectors_per_session"] == 500
        assert payload["limits"]["max_concurrent_sessions"] == 4


def test_streaming_session() -> None:
    """Verify chunked binary/JSON streaming session upload, idempotent retry, cosine centroid normalization, and cleanup."""
    app = create_app(ServiceSettings())
    client = TestClient(app)
    vectors = _make_clustered_dataset(seed=7)

    # Start session
    start_resp = client.post(
        "/v1/sessions",
        json={"k": 3, "metric": "cosine", "seed": 42, "nepochs": 5, "dimensions": 4},
    )
    assert start_resp.status_code == 201
    session_id = start_resp.json()["session_id"]

    # Chunk 0 via binary Float32 frame + idempotent retry check
    chunk0 = vectors[:20]
    bin_payload = _encode_binary_chunk(chunk0)
    c0_resp = client.post(
        f"/v1/sessions/{session_id}/chunks",
        content=bin_payload,
        headers={"Content-Type": "application/octet-stream", "X-Chunk-Index": "0"},
    )
    assert c0_resp.status_code == 200
    assert c0_resp.json()["total_vectors"] == 20

    # Retrying same X-Chunk-Index=0 must be idempotent (must not double-count vectors)
    c0_retry = client.post(
        f"/v1/sessions/{session_id}/chunks",
        content=bin_payload,
        headers={"Content-Type": "application/octet-stream", "X-Chunk-Index": "0"},
    )
    assert c0_retry.status_code == 200
    assert c0_retry.json()["total_vectors"] == 20

    # Chunk 1 via JSON
    chunk1 = vectors[20:]
    c1_resp = client.post(
        f"/v1/sessions/{session_id}/chunks",
        json={"vectors": chunk1},
        headers={"X-Chunk-Index": "1"},
    )
    assert c1_resp.status_code == 200
    assert c1_resp.json()["total_vectors"] == len(vectors)

    # Finalize and validate unit centroids, assignments, and session cleanup
    fin_resp = client.post(f"/v1/sessions/{session_id}/finalize", json={"seed": 42})
    assert fin_resp.status_code == 200
    result = fin_resp.json()
    assert len(result["centroids"]) == 3
    assert len(result["assignments"]) == len(vectors)
    assert len(result["distances"]) == len(vectors)
    assert result["vector_count"] == len(vectors)
    assert result["seed"] == 42

    for centroid in result["centroids"]:
        norm = math.sqrt(sum(v * v for v in centroid))
        assert abs(norm - 1.0) < 1e-5

    # Session must have been freed after finalize
    health_resp = client.get("/v1/health")
    assert health_resp.json()["active_sessions"] == 0


def test_deterministic_seed_across_cluster_and_sessions() -> None:
    app = create_app(ServiceSettings())
    client = TestClient(app)
    vectors = _make_clustered_dataset(seed=99)

    r1 = client.post("/v1/cluster", json={"vectors": vectors, "k": 3, "metric": "euclidean", "seed": 42, "nepochs": 5})
    r2 = client.post("/cluster", json={"vectors": vectors, "k": 3, "metric": "euclidean", "seed": 42, "nepochs": 5})
    assert r1.status_code == 200
    assert r2.status_code == 200
    assert r1.json()["assignments"] == r2.json()["assignments"]
    assert r1.json()["centroids"] == r2.json()["centroids"]

    # Streamed session with same seed must match one-shot /cluster
    s = client.post("/sessions", json={"k": 3, "metric": "euclidean", "seed": 42, "nepochs": 5})
    sid = s.json()["session_id"]
    client.post(f"/sessions/{sid}/append", content=_encode_binary_chunk(vectors[:22]), headers={"Content-Type": "application/octet-stream"})
    client.post(f"/sessions/{sid}/append", content=_encode_binary_chunk(vectors[22:]), headers={"Content-Type": "application/octet-stream"})
    r3 = client.post(f"/sessions/{sid}/run", json={})
    assert r3.status_code == 200
    assert r3.json()["assignments"] == r1.json()["assignments"]
    assert r3.json()["centroids"] == r1.json()["centroids"]


def test_session_limits_ttl_eviction_delete_and_auth() -> None:
    app = create_app(
        ServiceSettings(
            max_vectors_per_session=5,
            max_concurrent_sessions=1,
            session_ttl_seconds=0.05,
            api_key="test-secret-key",
        )
    )
    client = TestClient(app)

    # Unauthenticated request rejected while /health remains reachable
    assert client.get("/health").status_code == 200
    assert client.post("/v1/sessions", json={"k": 2}).status_code == 401

    headers = {"Authorization": "Bearer test-secret-key"}
    s1 = client.post("/v1/sessions", json={"k": 2, "metric": "cosine"}, headers=headers)
    assert s1.status_code == 201
    sid1 = s1.json()["session_id"]

    # Exceeding concurrent session limit fails with 429
    s2 = client.post("/v1/sessions", json={"k": 2}, headers=headers)
    assert s2.status_code == 429

    # Exceeding max_vectors_per_session fails with 413
    too_many = [[1.0, 0.0]] * 6
    over = client.post(
        f"/v1/sessions/{sid1}/chunks",
        content=_encode_binary_chunk(too_many),
        headers={**headers, "Content-Type": "application/octet-stream"},
    )
    assert over.status_code == 413

    # Wait past TTL -> expired session evicted automatically so new session succeeds
    time.sleep(0.08)
    s3 = client.post("/v1/sessions", json={"k": 2}, headers=headers)
    assert s3.status_code == 201
    sid3 = s3.json()["session_id"]

    # Explicit DELETE frees session immediately
    del_resp = client.delete(f"/v1/sessions/{sid3}", headers=headers)
    assert del_resp.status_code == 200
    assert client.get("/v1/health").json()["active_sessions"] == 0


def test_edge_cases_empty_dimension_mismatch_k_gt_n() -> None:
    app = create_app(ServiceSettings())
    client = TestClient(app)

    # Empty one-shot /cluster
    empty_resp = client.post("/v1/cluster", json={"vectors": [], "k": 3, "metric": "cosine", "seed": 11})
    assert empty_resp.status_code == 200
    assert empty_resp.json()["vector_count"] == 0
    assert empty_resp.json()["centroids"] == []

    # k > n clamps cleanly without failing
    small_resp = client.post("/v1/cluster", json={"vectors": [[1.0, 0.0], [0.0, 1.0]], "k": 5, "metric": "euclidean", "seed": 11})
    assert small_resp.status_code == 200
    assert len(small_resp.json()["centroids"]) == 2
    assert len(small_resp.json()["assignments"]) == 2

    # Dimension mismatch across chunks returns 400
    s = client.post("/v1/sessions", json={"k": 2, "metric": "cosine", "dimensions": 3})
    sid = s.json()["session_id"]
    bad_dim = client.post(
        f"/v1/sessions/{sid}/chunks",
        content=_encode_binary_chunk([[1.0, 0.0]]),
        headers={"Content-Type": "application/octet-stream"},
    )
    assert bad_dim.status_code == 400
    client.delete(f"/v1/sessions/{sid}")


def test_seed_normalization_negative_large_and_float() -> None:
    """Negative, >= 2**32, and float seeds normalize to uint32 without HTTP 422/500."""
    app = create_app(ServiceSettings())
    client = TestClient(app)
    vecs = [[1.0, 0.0], [0.0, 1.0], [1.0, 0.1], [0.1, 1.0]]

    for raw_seed, expected in [(-42, (-42) & 0xFFFFFFFF), (5_000_000_000, 5_000_000_000 & 0xFFFFFFFF), (42.7, 42)]:
        r_one = client.post("/v1/cluster", json={"vectors": vecs, "k": 2, "metric": "cosine", "seed": raw_seed})
        assert r_one.status_code == 200
        assert r_one.json()["seed"] == expected

        s = client.post("/v1/sessions", json={"k": 2, "metric": "cosine", "seed": raw_seed})
        assert s.status_code == 201
        assert s.json()["seed"] == expected
        sid = s.json()["session_id"]
        client.post(f"/v1/sessions/{sid}/chunks", json={"vectors": vecs})
        fin = client.post(f"/v1/sessions/{sid}/finalize", json={"seed": raw_seed})
        assert fin.status_code == 200
        assert fin.json()["seed"] == expected

