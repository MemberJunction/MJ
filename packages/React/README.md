# React

React component infrastructure for the MemberJunction platform, providing runtime compilation (`jsx`, `tsx`, and pure-TS `ts` utility parts), static linting/type-checking, and automated testing.

## Packages

| Package | npm | Description |
|---------|-----|-------------|
| [runtime](./runtime/README.md) | `@memberjunction/react-runtime` | Platform-agnostic component runtime with Babel compilation (`jsx`/`tsx`/`ts`), `utilities.views`, registry, and error boundaries |
| [linter](./linter/README.md) | `@memberjunction/react-linter` | AST rules, `.d.ts` contract synthesis, and strict TSX/TS type-checking |
| [test-harness](./test-harness/README.md) | `@memberjunction/react-test-harness` | Playwright-based test harness for validating React components |
