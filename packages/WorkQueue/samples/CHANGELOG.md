# @memberjunction/work-queue-samples

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [ff750f8]
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/work-queue-engine@6.3.0-edge.9
  - @memberjunction/work-queue-azure@6.3.0-edge.9
  - @memberjunction/work-queue-core@6.3.0-edge.9
  - @memberjunction/work-queue-gcp@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- Updated dependencies [d0ba4d4]
- Updated dependencies [e778978]
- Updated dependencies [077e75d]
- Updated dependencies [78100ae]
- Updated dependencies [40bc8ae]
- Updated dependencies [bdff0b8]
- Updated dependencies [71607a5]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [fd45e9d]
- Updated dependencies [b801051]
- Updated dependencies [9400d64]
- Updated dependencies [a9aeb09]
- Updated dependencies [df60adf]
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/work-queue-azure@6.3.0-edge.8
  - @memberjunction/work-queue-core@6.3.0-edge.8
  - @memberjunction/work-queue-engine@6.3.0-edge.8
  - @memberjunction/work-queue-gcp@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- Updated dependencies [1e799b1]
- Updated dependencies [19cfc3a]
- Updated dependencies [15b8d88]
- Updated dependencies [3c97651]
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/work-queue-engine@6.3.0-edge.7
  - @memberjunction/work-queue-azure@6.3.0-edge.7
  - @memberjunction/work-queue-core@6.3.0-edge.7
  - @memberjunction/work-queue-gcp@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [83a7e6a]
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/work-queue-azure@6.3.0-edge.6
  - @memberjunction/work-queue-gcp@6.3.0-edge.6
  - @memberjunction/work-queue-engine@6.3.0-edge.6
  - @memberjunction/work-queue-core@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- Updated dependencies [0d6674c]
- Updated dependencies [7bb2acf]
- Updated dependencies [30e7f45]
- Updated dependencies [7ef1ce4]
- Updated dependencies [7ba0ca6]
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/work-queue-engine@6.3.0-edge.5
  - @memberjunction/work-queue-azure@6.3.0-edge.5
  - @memberjunction/work-queue-core@6.3.0-edge.5
  - @memberjunction/work-queue-gcp@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- @memberjunction/work-queue-engine@6.3.0-edge.4
- @memberjunction/global@6.3.0-edge.4
- @memberjunction/work-queue-azure@6.3.0-edge.4
- @memberjunction/work-queue-core@6.3.0-edge.4
- @memberjunction/work-queue-gcp@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- Updated dependencies [00cb061]
- Updated dependencies [09041a8]
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/work-queue-engine@6.3.0-edge.3
  - @memberjunction/work-queue-azure@6.3.0-edge.3
  - @memberjunction/work-queue-core@6.3.0-edge.3
  - @memberjunction/work-queue-gcp@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- 0507590: Add Azure Service Bus WorkQueue transport (`@memberjunction/work-queue-azure`), `@memberjunction/work-queue-engine/azure` driver factory and SQL filter manifest enricher, `ServiceBusMessagePump`, `@memberjunction/work-queue-azure/functions` Azure Functions serverless adapter, full Azure samples suite, and opt-in live-cloud integration tests.
- 8626f1c: Add Google Cloud Pub/Sub WorkQueue transport (`@memberjunction/work-queue-gcp`), `@memberjunction/work-queue-engine/gcp` driver factory and Pub/Sub filter manifest enricher, `PubSubMessagePump`, `@memberjunction/work-queue-gcp/cloudrun` Cloud Run HTTP Push adapter, full GCP samples suite, and opt-in live-cloud integration tests.
- Updated dependencies [0507590]
- Updated dependencies [8626f1c]
- Updated dependencies [d635ec5]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
- Updated dependencies [9920c0b]
  - @memberjunction/work-queue-azure@6.3.0-edge.2
  - @memberjunction/work-queue-engine@6.3.0-edge.2
  - @memberjunction/work-queue-gcp@6.3.0-edge.2
  - @memberjunction/global@6.3.0-edge.2
  - @memberjunction/work-queue-core@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- Updated dependencies [13a71da]
- Updated dependencies [2d938cf]
- Updated dependencies [2b4969f]
- Updated dependencies [6ea73e6]
- Updated dependencies [ce32cbf]
  - @memberjunction/work-queue-engine@6.3.0-edge.1
  - @memberjunction/global@6.3.0-edge.1
  - @memberjunction/work-queue-core@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

- Updated dependencies [03bb8b6]
- Updated dependencies [31cc053]
- Updated dependencies [6fd9fb7]
- Updated dependencies [5c4fa7c]
- Updated dependencies [7ace3ee]
- Updated dependencies [d87bb40]
- Updated dependencies [c889b72]
  - @memberjunction/global@6.3.0-edge.0
  - @memberjunction/work-queue-engine@6.3.0-edge.0
  - @memberjunction/work-queue-core@6.3.0-edge.0

## 6.2.0

### Minor Changes

- 49e0bd8: Add the MemberJunction Durable Work Queue and Messaging Framework:
  - **Core & Data Layer**: Transport-neutral queue contracts, database schema and entities for transports, topics, subscriptions, messages, deliveries, and deduplication ledger, backed by guarded-write stored procedures (`spWorkQueue*`) with SQL Server and PostgreSQL support.
  - **Transports**: Native Database transport driver, consumer, and operator; AWS transport (`@memberjunction/work-queue-aws` with SNS topic publishing, SQS FIFO consumer, visibility-timeout leases, dead-letter redrive, binding validation, and LocalStack conformance); and in-memory reference transport.
  - **Runtime & Host**: Competing-consumer `WorkQueueHost` (supporting continuous daemon and one-shot `RunOnce` container modes), `WorkQueueSweeper` (handling lease expiry and retention purging under a distributed sweep lock), REST publish endpoint (`POST /work-queue/topics/{topic}/messages` with API-key and scope authorization), and seven Remote Operations for operator control (`WorkQueue.GetSubscriptionStats`, `ReplayDeadLetter`, `DiscardDelivery`, `ValidateBindings`, etc.).
  - **Operator Surface**: Explorer `WorkQueueDashboard` with Overview, Dead Letters (envelope/payload inspection and replay/discard), Partitions (blocked, in-flight, and idle keys), and Bindings validation tabs, plus a new "Work Queue" application record.
  - **Tooling & Samples**: `mj queue` CLI commands (stats, dead-letters, partitions, replay, discard, backlog, work, export-topology, import-bindings, validate-bindings) and `@memberjunction/work-queue-samples` (`HelloWorldHandler` with sample topologies).

### Patch Changes

- Updated dependencies [1419ba7]
- Updated dependencies [709de1a]
- Updated dependencies [dfe40a4]
- Updated dependencies [29b16ee]
- Updated dependencies [81aea34]
- Updated dependencies [59e32e0]
- Updated dependencies [4283a82]
- Updated dependencies [f65fec7]
- Updated dependencies [914e6ff]
- Updated dependencies [2274f42]
- Updated dependencies [80905a1]
- Updated dependencies [4ef13d6]
- Updated dependencies [25f7b82]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [4d647e6]
- Updated dependencies [9a2d7cc]
- Updated dependencies [17a4137]
- Updated dependencies [36a3f9e]
- Updated dependencies [5b41d48]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [49e0bd8]
  - @memberjunction/global@6.2.0
  - @memberjunction/work-queue-core@6.2.0
  - @memberjunction/work-queue-engine@6.2.0

## 6.2.0-edge.8

### Patch Changes

- Updated dependencies [59e32e0]
  - @memberjunction/global@6.2.0-edge.8
  - @memberjunction/work-queue-engine@6.2.0-edge.8
  - @memberjunction/work-queue-core@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- Updated dependencies [1419ba7]
- Updated dependencies [29b16ee]
- Updated dependencies [4283a82]
- Updated dependencies [f65fec7]
- Updated dependencies [4ef13d6]
- Updated dependencies [9a2d7cc]
- Updated dependencies [36a3f9e]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
  - @memberjunction/global@6.2.0-edge.7
  - @memberjunction/work-queue-core@6.2.0-edge.7
  - @memberjunction/work-queue-engine@6.2.0-edge.7

## 6.2.0-edge.6

### Patch Changes

- Updated dependencies [709de1a]
- Updated dependencies [914e6ff]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [5b41d48]
  - @memberjunction/global@6.2.0-edge.6
  - @memberjunction/work-queue-engine@6.2.0-edge.6
  - @memberjunction/work-queue-core@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- Updated dependencies [81aea34]
- Updated dependencies [2274f42]
- Updated dependencies [17a4137]
  - @memberjunction/global@6.2.0-edge.5
  - @memberjunction/work-queue-engine@6.2.0-edge.5
  - @memberjunction/work-queue-core@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- Updated dependencies [25f7b82]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
  - @memberjunction/global@6.2.0-edge.4
  - @memberjunction/work-queue-engine@6.2.0-edge.4
  - @memberjunction/work-queue-core@6.2.0-edge.4

## 6.2.0-edge.3

### Minor Changes

- 49e0bd8: Add the MemberJunction Durable Work Queue and Messaging Framework:
  - **Core & Data Layer**: Transport-neutral queue contracts, database schema and entities for transports, topics, subscriptions, messages, deliveries, and deduplication ledger, backed by guarded-write stored procedures (`spWorkQueue*`) with SQL Server and PostgreSQL support.
  - **Transports**: Native Database transport driver, consumer, and operator; AWS transport (`@memberjunction/work-queue-aws` with SNS topic publishing, SQS FIFO consumer, visibility-timeout leases, dead-letter redrive, binding validation, and LocalStack conformance); and in-memory reference transport.
  - **Runtime & Host**: Competing-consumer `WorkQueueHost` (supporting continuous daemon and one-shot `RunOnce` container modes), `WorkQueueSweeper` (handling lease expiry and retention purging under a distributed sweep lock), REST publish endpoint (`POST /work-queue/topics/{topic}/messages` with API-key and scope authorization), and seven Remote Operations for operator control (`WorkQueue.GetSubscriptionStats`, `ReplayDeadLetter`, `DiscardDelivery`, `ValidateBindings`, etc.).
  - **Operator Surface**: Explorer `WorkQueueDashboard` with Overview, Dead Letters (envelope/payload inspection and replay/discard), Partitions (blocked, in-flight, and idle keys), and Bindings validation tabs, plus a new "Work Queue" application record.
  - **Tooling & Samples**: `mj queue` CLI commands (stats, dead-letters, partitions, replay, discard, backlog, work, export-topology, import-bindings, validate-bindings) and `@memberjunction/work-queue-samples` (`HelloWorldHandler` with sample topologies).

### Patch Changes

- Updated dependencies [dfe40a4]
- Updated dependencies [49e0bd8]
  - @memberjunction/global@6.2.0-edge.3
  - @memberjunction/work-queue-core@6.2.0-edge.3
  - @memberjunction/work-queue-engine@6.2.0-edge.3
