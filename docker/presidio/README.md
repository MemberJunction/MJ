# Local Presidio Analyzer

Run from this directory with Docker Compose. The [pinned distroless image](https://github.com/data-privacy-stack/presidio/blob/2.2.366/presidio-analyzer/Dockerfile.distroless) runs as UID 65532 with a read-only filesystem, temporary scratch space and a loopback-only port. The English enterprise registry enables spaCy names, organizations, dates and locations plus common financial, contact and US identifiers.

```sh
docker compose up -d --wait
curl -fsS http://127.0.0.1:5002/health
curl -fsS 'http://127.0.0.1:5002/supportedentities?language=en'
curl -fsS http://127.0.0.1:5002/analyze -H 'Content-Type: application/json' \
    -d '{"language":"en","text":"Call Ada Lovelace","entities":["PERSON"]}'
docker compose down
```

The [Presidio driver](../../packages/PIIProtection/Presidio/README.md) defaults to this URL. The service accepts raw text without authentication. Keep the loopback binding. For a remote deployment use an approved private gateway with authentication and TLS.

## Clinical recognizers

`config/mj-hipaa.yaml` adds US Medicare beneficiary and provider IDs, member and medical record numbers, conditions and medications. The stock image lacks the [transformers extra required by MedicalNERRecognizer](https://microsoft.github.io/presidio/supported_entities/). Supply an extended image built against the same release with the extra, its CPU backend and an offline `blaze999/Medical-NER` cache under `/opt/mj-models`, readable by UID 65532. The service disables Hugging Face network downloads.

```sh
MJ_PRESIDIO_IMAGE=my-registry/presidio-clinical:2.2.366 MJ_PRESIDIO_PROFILE=mj-hipaa docker compose up -d --wait
```

Confirm supported labels and test representative synthetic records at your actual score thresholds. Adapt the labeled ID patterns to local formats. A healthy endpoint alone cannot verify coverage or compliance.
