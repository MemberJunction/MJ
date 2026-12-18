# @memberjunction/ai-nvidia

MemberJunction AI provider for NVIDIA hosted APIs (`integrate.api.nvidia.com`) and self-hosted NVIDIA NIM containers.

## Drivers

- **`NvidiaNimDocumentParser`** (`BaseDocumentParser`): Calls NVIDIA Nemotron Parse (2.0, 3.5, v1.1/v1.2) over either NIM's `POST /v1/chat/completions` (`markdown_bbox` / `markdown_no_bbox` tool mode) or `POST /v1/parse`, normalizing layout classes, Markdown tables, and `0..1` bounding boxes.

## Data Egress

- **Hosted NVIDIA API** (`https://integrate.api.nvidia.com/v1`): Sends page images off-box to NVIDIA's cloud endpoint.
- **Self-hosted NIM container** (configured via an `API Key with Endpoint` credential or `endpoint` / `baseUrl` setting): Keeps all document pages inside your own network boundary.
