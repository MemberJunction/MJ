# @memberjunction/react-linter

Static analysis, TypeScript declaration synthesis, and Gate G8 strict server type-checking for MemberJunction interactive React components (JSX and TSX).

## Key Capabilities

- **JSX & TSX Component Linting (`ComponentLinter`)**: Enforces 58 AST lint rules covering MJ runtime isolation, data access (`RunView`, `RunQuery`, `utilities.ops`), React hooks, component dependencies, and DOM/eval security (`no-unsafe-eval-or-dom`).
- **TSX Mode**: When `ComponentSpec.codeLanguage === 'tsx'`, `ComponentLinter` skips the 20 legacy AST type-inference rules and validates types through the TypeScript compiler API instead, while permitting top-level TypeScript `interface` and `type` declarations.
- **Declaration Synthesis (`GenerateComponentSpecDeclarations`)**: Builds deterministic `.d.ts` ambient contracts from any `ComponentSpec`, supporting server entity metadata fallback (`entityMetadataResolver`), `RunView` (`Date`) vs `RunQuery` (`string`) wire date types, dedicated `props.primitives: UIPrimitiveRegistry`, `utilities.ops` remote operation signatures, non-TS property types, and prop/event collision detection.
- **Server Type-Check Gate G8 (`TypeCheckTsxComponentSpec`)**: Type-checks TSX components in memory under `strict: true` and `erasableSyntaxOnly: true`, producing structured diagnostics and a deterministic SHA-256 `contractHash`.

## Usage

### TSX Declaration Synthesis & Gate G8 Type-Check

```typescript
import {
  GenerateComponentSpecDeclarations,
  TypeCheckTsxComponentSpec,
} from '@memberjunction/react-linter';

const declResult = GenerateComponentSpecDeclarations(componentSpec, {
  entityMetadataResolver: (entityName) => metadataLookup(entityName),
});

const typeCheck = TypeCheckTsxComponentSpec(componentSpec, {
  declarationResult: declResult,
});

if (!typeCheck.valid) {
  for (const diag of typeCheck.diagnostics) {
    console.error(`[${diag.code}] line ${diag.line}:${diag.column}: ${diag.message}`);
  }
}
```

### Linting a Component

```typescript
import { ComponentLinter } from '@memberjunction/react-linter';

const result = await ComponentLinter.LintComponent(
  componentSpec.code,
  componentSpec.name,
  componentSpec,
  true
);
```

## Build & Test

```bash
pnpm --filter @memberjunction/react-linter build
pnpm --filter @memberjunction/react-linter test
```

## License

Business Source License 1.1 — see [LICENSE](../../../LICENSE) for details.
