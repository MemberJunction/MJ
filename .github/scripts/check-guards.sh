#!/usr/bin/env bash
# check:guards — the repo-wide source scanners, run locally the way CI runs them.
#
#   UUIDCompliance + MultiProviderCompliance
#     + FieldSecurityEgressCompliance
#     + PlatformStringCompliance
#     + StaticNumericLiteralCompliance
#     + RawSqlPoolCompliance
#     + PromptRunWriterCompliance             (packages/MJGlobal; the "Source guards" job)
#   PrimaryKeyCompliance                      (packages/MJCore; the "Source guards" job)
#   check:manifest-registrations              (an entity subclass missing from the committed manifests)
#   check-migration-validator-seeds           (two migrations seeding one validator with different text)
#   check:dynamic-imports                     (import() of a package the importer does not declare)
#   check:requires-subclass                   (an abstract ClassFactory base that does not say what a missing key means)
#   check-isomorphic-node-imports           (Node built-in or server-only package in browser/isomorphic code)
#   check-turbo-root-inputs                   (a test reads repo-root data its turbo.json does not declare)
#   check-explorer-prebundle-exclude          (a joined workspace's scopes in a committed angular.json)
#   check:regression-suite                    (regression test files ↔ suite members, replay-script references)
#
# All of them read source text off disk: no build, no database. Each is run even if an earlier one
# fails, so one invocation reports every violation. Exits non-zero if any scanner fails.
#
# The MJGlobal scanners use the shared vitest config on purpose (MJGlobal's own config excludes
# them), and --passWithNoTests=false so a renamed test file fails loudly instead of passing with zero tests.
set -uo pipefail

cd "$(dirname "$0")/../.." || exit 1

status=0

pnpm --filter @memberjunction/global exec vitest run \
  --config ../../vitest.shared.ts --passWithNoTests=false \
  src/__tests__/UUIDCompliance.test.ts \
  src/__tests__/MultiProviderCompliance.test.ts \
  src/__tests__/FieldSecurityEgressCompliance.test.ts \
  src/__tests__/PlatformStringCompliance.test.ts \
  src/__tests__/StaticNumericLiteralCompliance.test.ts \
  src/__tests__/RawSqlPoolCompliance.test.ts \
  src/__tests__/PromptRunWriterCompliance.test.ts \
  src/__tests__/NotificationWriterCompliance.test.ts \
  src/__tests__/RemoteOperationSurfaceCompliance.test.ts || status=1

# MJCore's own config: the shared one finds no project from inside MJCore, and MJCore's config
# does not exclude this scanner.
pnpm --filter @memberjunction/core exec vitest run --passWithNoTests=false \
  src/__tests__/PrimaryKeyCompliance.test.ts || status=1

# Entity manifest completeness. Here rather than only in CI because the pre-push hook runs this
# script: a `@RegisterClass(BaseEntity, …)` subclass missing from the committed manifests is caught
# before the PR exists. Pure file reads, like its neighbours above.
node .github/scripts/check-manifest-registrations.mjs || status=1

# Competing GeneratedCode validator seeds across migrations (MJ#4673). Pure file reads.
node .github/scripts/check-migration-validator-seeds.mjs || status=1
# Dynamic import() of a package the importing package does not declare (#3741). Parses source with
# the TypeScript compiler from the root node_modules; no build.
node .github/scripts/check-dynamic-imports.mjs || status=1

# Abstract ClassFactory bases without @RequiresSubclass() (#7922). Parses source with the TypeScript
# compiler from the root node_modules; no build.
node .github/scripts/check-requires-subclass.mjs || status=1

# Isomorphic / browser Node built-in & server-package import guard. Walks browser + core isomorphic
# roots transitively and parses runtime source ASTs with TypeScript; no build.
node .github/scripts/check-isomorphic-node-imports.mjs || status=1

# Repo-root data a package's tests read must be in that package's turbo test inputs, or the
# cached pass replays after the data changes. Pure file reads.
node .github/scripts/check-turbo-root-inputs.mjs || status=1

# A committed angular.json prebundle exclude holds only "@memberjunction/*" (#3875): a joined
# workspace's linked scopes are added by `mj dev workspace` and must not be committed.
node .github/scripts/check-explorer-prebundle-exclude.mjs || status=1

# Shipped Entity Documents fit their type (MJ#7923). Pure file reads.
node .github/scripts/check-entity-documents.mjs || status=1

# Regression suite parity: every test file is a suite member, numbers and sequences are unique, and
# replay-script references resolve. Pure file reads.
node .github/scripts/check-regression-suite.mjs || status=1

# RunawayGuard numeric literal guard: ensures no unapproved RunawayGuard literal exists outside
# packages/MJCore/src/generic/limitsConfig.ts (LimitsConfigResolver). Pure AST scan.
node .github/scripts/sweep-limits-literals.mjs --check-standards || status=1

# GraphPermissionProvider seam guard: ensures production code resolves via GetGraphPermissionProvider().
node .github/scripts/check-graph-permission-provider-seam.mjs || status=1

# Orphaned *.check.mjs integration check guard: ensures every check file is registered in test-harnesses/integration.mjs and wired in CI.
node .github/scripts/check-unwired-integration-checks.mjs || status=1

if [ "$status" -ne 0 ]; then
  echo ""
  echo "check:guards failed. The rules behind each scanner:"
  echo "  UUID comparisons / nested scans -> .claude/rules/typescript-style.md (COMPARE UUIDs WITH THE @memberjunction/global HELPERS)"
  echo "  static numeric literals / caps  -> .claude/rules/typescript-style.md (NO ARBITRARY HARD CAPS OR UNEXPLAINED STATIC NUMERIC LITERALS)"
  echo "  global Metadata provider        -> .claude/rules/data-access.md (Don't Reach for the Global Metadata Provider)"
  echo "  primary-key assumptions         -> .claude/rules/data-access.md (Primary keys: never assume a column named ID)"
  echo "  entity serialization at egress  -> guides/FIELD_LEVEL_SECURITY_GUIDE.md (Building on field-level security)"
  echo "  AI Prompt Run written as a user -> build it with GetPromptRunLogEntityObject (@memberjunction/ai-core-plus), MJ#7634"
  echo "  direct MJ: User Notifications   -> route through NotificationEngine.Instance.SendNotification (@memberjunction/notifications)"
  echo "  raw SQL Server pool.request()   -> route SQL through SQLServerDataProvider.ExecuteSQL / ExecuteSQLWithPool (never bypass executeSQLCore)"
  echo "  platform-name branch (SQL path) -> read the fact from the dialect's facets (@memberjunction/sql-dialect)"
  echo "  entity class not in a manifest  -> regenerate with the pnpm run mj:manifest:* script the failure names"
  echo "  competing validator seeds       -> use the earlier migration's wording (.github/scripts/check-migration-validator-seeds.mjs)"
  echo "  undeclared dynamic import       -> declare the package, or load a configured name with ImportFromHost (@memberjunction/dynamic-packages)"
  echo "  unmarked ClassFactory base      -> add @RequiresSubclass() or @OptionalKeyedSpecialization() (.github/scripts/check-requires-subclass.mjs)"
  echo "  node built-in / server pkg leak -> remove Node built-in or server-only @memberjunction/* import/dep from browser/isomorphic package (.github/scripts/check-isomorphic-node-imports.mjs)"
  echo "  root data not a turbo input     -> add \$TURBO_ROOT\$/<dir>/** to the package turbo.json (see the script header)"
  echo "  angular.json prebundle exclude  -> run mj dev workspace clean, or revert the file's prebundle change"
  echo "  shipped Entity Document unfit   -> give it an index, or its own type (metadata/entity-document-types); see .github/scripts/check-entity-documents.mjs"
  echo "  regression suite parity         -> metadata-optional/regression-test/README.md (Adding a New Test)"
  echo "  direct GraphPermissionProvider  -> use GetGraphPermissionProvider() from @memberjunction/core-entities"
  echo "  orphaned *.check.mjs file       -> register in test-harnesses/integration.mjs CHECK_REGISTRY (.github/scripts/check-unwired-integration-checks.mjs)"
fi

exit "$status"
