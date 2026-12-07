# syntax=docker/dockerfile:1
FROM golang:1.24-alpine AS builder
WORKDIR /src
COPY go.mod main.go ./
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/mj-exec-daemon .

FROM node:24-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    bash ca-certificates curl git jq python3 \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /workspace
COPY --from=builder /out/mj-exec-daemon /usr/local/bin/mj-exec-daemon
WORKDIR /workspace
EXPOSE 80
ENTRYPOINT ["/usr/local/bin/mj-exec-daemon"]
