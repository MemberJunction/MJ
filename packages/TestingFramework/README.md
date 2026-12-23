# Testing Framework

Metadata-driven testing framework for MemberJunction supporting agent evals, workflow scenarios, browser regression, Harbor sandboxes, MJ Bench, and multi-oracle evaluation.

> **Start here:** Read the flagship **[Testing Framework Guide](../../guides/testing-framework/README.md)** for the full architecture diagram, [Workbench & UI Tour](../../guides/testing-framework/workbench-and-ui.md), [Agent Evals & MJ Bench](../../guides/testing-framework/agent-evals-and-mj-bench.md), [Computer Use & Regression Testing](../../guides/testing-framework/computer-use-and-regression-testing.md), and [Plugin Architecture & Custom Drivers](../../guides/testing-framework/plugin-architecture-and-custom-drivers.md).

## Packages

| Package | npm | Description |
|---------|-----|-------------|
| [EngineBase](./EngineBase/README.md) | `@memberjunction/testing-engine-base` | Metadata cache for test types, suites, and tests (UI-safe, no execution logic) |
| [Engine](./Engine/README.md) | `@memberjunction/testing-engine` | Core test execution and evaluation engine supporting multiple test types |
| [CLI](./CLI/README.md) | `@memberjunction/testing-cli` | Command-line interface for test execution and management |
