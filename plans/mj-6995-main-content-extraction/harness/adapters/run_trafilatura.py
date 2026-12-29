#!/usr/bin/env python3
"""
Offline Python trafilatura reference adapter for the MJ #6995 main-content extraction bake-off.

Invokes `trafilatura.bare_extraction` (with `trafilatura.extract` fallback check when needed)
on pre-fetched HTML strings with zero network calls in both:
  - standard mode (`favor_precision=False`)
  - precision mode (`favor_precision=True`)

Input protocols:
  1. Single request via stdin JSON:
     {"html": "...", "url": "https://...", "mode": "standard"|"precision"|"both"}
  2. Single file via CLI args:
     python run_trafilatura.py --file page.html --url https://... --mode both
  3. Batch mode via stdin JSON array or JSONL (or --batch-file <path>):
     [{"id": "...", "htmlPath": "...", "url": "..."}, ...]
     (supports either inline `html` or `htmlPath` on disk)
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import warnings
from pathlib import Path
from typing import Any

# Suppress optional dependency warnings (e.g., urllib3 SOCKS) so stdout/stderr stay clean.
warnings.filterwarnings("ignore")

import trafilatura  # noqa: E402


def _clean_str(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text if text else None


def extract_single(
    html: str,
    url: str = "https://example.com/",
    mode: str = "standard",
    page_id: str | None = None,
    include_comments: bool = True,
) -> dict[str, Any]:
    """Run offline trafilatura extraction on an HTML string in `standard` or `precision` mode."""
    if mode not in ("standard", "precision"):
        return {
            "id": page_id,
            "extractorId": f"trafilatura-{mode}",
            "mode": mode,
            "url": url,
            "success": False,
            "error": f"Unsupported mode '{mode}'; expected 'standard' or 'precision'.",
            "elapsedMs": 0.0,
            "domParseMs": 0.0,
            "text": "",
            "textLength": 0,
            "metadata": {
                "title": None,
                "author": None,
                "date": None,
                "siteName": None,
                "excerpt": None,
            },
        }

    extractor_id = "trafilatura-precision" if mode == "precision" else "trafilatura-standard"
    favor_precision = mode == "precision"
    start_ns = time.perf_counter_ns()

    if not isinstance(html, str) or not html.strip():
        elapsed_ms = round((time.perf_counter_ns() - start_ns) / 1_000_000.0, 4)
        return {
            "id": page_id,
            "extractorId": extractor_id,
            "mode": mode,
            "url": url,
            "success": False,
            "error": "Empty HTML input",
            "elapsedMs": elapsed_ms,
            "domParseMs": 0.0,
            "text": "",
            "textLength": 0,
            "metadata": {
                "title": None,
                "author": None,
                "date": None,
                "siteName": None,
                "excerpt": None,
            },
        }

    try:
        doc = trafilatura.bare_extraction(
            html,
            url=url,
            favor_precision=favor_precision,
            with_metadata=True,
            include_comments=include_comments,
        )

        text = ""
        title = None
        author = None
        date = None
        site_name = None
        excerpt = None

        if doc is not None:
            text = (getattr(doc, "text", None) or "").strip()
            title = _clean_str(getattr(doc, "title", None))
            author = _clean_str(getattr(doc, "author", None))
            date = _clean_str(getattr(doc, "date", None))
            site_name = _clean_str(getattr(doc, "sitename", None))
            excerpt = _clean_str(getattr(doc, "description", None))

        if not text:
            fallback_text = trafilatura.extract(
                html,
                url=url,
                favor_precision=favor_precision,
                include_comments=include_comments,
            )
            if fallback_text:
                text = fallback_text.strip()

        elapsed_ms = round((time.perf_counter_ns() - start_ns) / 1_000_000.0, 4)
        success = len(text) > 0
        return {
            "id": page_id,
            "extractorId": extractor_id,
            "mode": mode,
            "url": url,
            "success": success,
            "error": None if success else "Trafilatura returned empty content",
            "elapsedMs": elapsed_ms,
            "domParseMs": 0.0,
            "text": text,
            "textLength": len(text),
            "metadata": {
                "title": title,
                "author": author,
                "date": date,
                "siteName": site_name,
                "excerpt": excerpt,
            },
        }
    except Exception as exc:  # pragma: no cover - defensive structured error boundary
        elapsed_ms = round((time.perf_counter_ns() - start_ns) / 1_000_000.0, 4)
        return {
            "id": page_id,
            "extractorId": extractor_id,
            "mode": mode,
            "url": url,
            "success": False,
            "error": f"{type(exc).__name__}: {exc}",
            "elapsedMs": elapsed_ms,
            "domParseMs": 0.0,
            "text": "",
            "textLength": 0,
            "metadata": {
                "title": None,
                "author": None,
                "date": None,
                "siteName": None,
                "excerpt": None,
            },
        }


def run_modes(
    html: str,
    url: str,
    mode: str,
    page_id: str | None = None,
    include_comments: bool = True,
) -> dict[str, Any] | list[dict[str, Any]]:
    if mode == "both":
        return [
            extract_single(html, url=url, mode="standard", page_id=page_id, include_comments=include_comments),
            extract_single(html, url=url, mode="precision", page_id=page_id, include_comments=include_comments),
        ]
    return extract_single(html, url=url, mode=mode, page_id=page_id, include_comments=include_comments)


def _load_item_html(item: dict[str, Any]) -> tuple[str, str | None]:
    if "html" in item and item["html"] is not None:
        return str(item["html"]), None
    html_path = item.get("htmlPath")
    if html_path:
        try:
            return Path(str(html_path)).read_text(encoding="utf-8", errors="replace"), None
        except Exception as exc:
            return "", f"Failed to read htmlPath '{html_path}': {exc}"
    return "", "Missing both 'html' and 'htmlPath'"


def main() -> int:
    parser = argparse.ArgumentParser(description="Run offline trafilatura extraction")
    parser.add_argument("--file", help="Path to HTML file for single-page mode")
    parser.add_argument("--url", default="https://example.com/", help="Page URL for metadata resolution")
    parser.add_argument("--mode", default="both", choices=["standard", "precision", "both"])
    parser.add_argument("--batch", action="store_true", help="Read JSON array of items from stdin")
    parser.add_argument("--batch-file", help="Path to JSON file containing batch items")
    args = parser.parse_args()

    try:
        if args.batch or args.batch_file:
            raw = Path(args.batch_file).read_text(encoding="utf-8") if args.batch_file else sys.stdin.read()
            items = json.loads(raw)
            if not isinstance(items, list):
                raise ValueError("Batch input must be a JSON array")

            results: list[dict[str, Any]] = []
            for item in items:
                page_id = item.get("id")
                item_url = item.get("url") or args.url
                item_mode = item.get("mode") or args.mode
                html, load_err = _load_item_html(item)
                if load_err is not None:
                    modes = ["standard", "precision"] if item_mode == "both" else [item_mode]
                    for m in modes:
                        results.append(
                            {
                                "id": page_id,
                                "extractorId": f"trafilatura-{m}",
                                "mode": m,
                                "url": item_url,
                                "success": False,
                                "error": load_err,
                                "elapsedMs": 0.0,
                                "domParseMs": 0.0,
                                "text": "",
                                "textLength": 0,
                                "metadata": {
                                    "title": None,
                                    "author": None,
                                    "date": None,
                                    "siteName": None,
                                    "excerpt": None,
                                },
                            }
                        )
                else:
                    out = run_modes(html, item_url, item_mode, page_id=page_id)
                    if isinstance(out, list):
                        results.extend(out)
                    else:
                        results.append(out)

            sys.stdout.write(json.dumps(results))
            return 0

        if args.file:
            html = Path(args.file).read_text(encoding="utf-8", errors="replace")
            out = run_modes(html, args.url, args.mode)
            sys.stdout.write(json.dumps(out))
            return 0

        stdin_raw = sys.stdin.read()
        if not stdin_raw.strip():
            raise ValueError("Empty stdin; expected JSON payload or --file / --batch")
        payload = json.loads(stdin_raw)
        html = payload.get("html", "")
        url = payload.get("url") or args.url
        mode = payload.get("mode") or args.mode
        page_id = payload.get("id")
        out = run_modes(html, url, mode, page_id=page_id)
        sys.stdout.write(json.dumps(out))
        return 0
    except Exception as exc:
        sys.stdout.write(json.dumps({"success": False, "error": f"{type(exc).__name__}: {exc}"}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
