# MemberJunction Metadata Guidelines

## Critical Rules for Metadata Creation

### 1. `primaryKey` on Every Record; `sync` Never
When creating or editing metadata JSON files, **NEVER** include the following fields - they are automatically managed by the MetadataSync tool:

- **sync**: This object (containing lastModified and checksum) is auto-managed — populated when the build engineer runs `mj sync push` at release time (see "Release-Time Metadata Sync" below). Never author or hand-compute it.
- **__mj_CreatedAt**: System timestamp
- **__mj_UpdatedAt**: System timestamp
- **CreatedAt**: System timestamp
- **UpdatedAt**: System timestamp

- **primaryKey**: **Every record MUST have a `primaryKey`**, at the top level and on every nested `relatedEntities` child. `mj sync push` creates a new row for any record without one, so an omitted `primaryKey` inserts a duplicate (or, when the table already holds the row, fails). It takes one of two forms:
  - **A row this file creates**: a hardcoded UUID **generated at the CLI with `uuidgen`** (`uuidgen | tr '[:lower:]' '[:upper:]'` for uppercase), so the record gets the same ID in every environment. Never invent or infer a UUID by hand.
  - **A row that already exists**, created by the migration stack or by CodeGen (an `MJ: Entities` or `MJ: Entity Fields` row, whose ID differs per database): an `@lookup` that resolves to it, e.g. `"ID": "@lookup:MJ: Entity Fields.EntityID=@lookup:MJ: Entities.Name=<Entity>&Name=<Field>"`.

The `sync` blocks will be automatically added/updated when `mj sync push` runs.

### 1b. Declarative Metadata Over SQL Migrations — NO Per-PR Metadata_Sync Migrations
**Prefer declarative `metadata/*.json` for almost all metadata inserts and updates** — including updating rows that were originally created by migrations or CodeGen (by targeting them with an `@lookup` `primaryKey`, such as disabling a generated schema application or updating `EntityField` properties).

- **Why declarative JSON is the preferred route:**
  1. `metadata/*.json` is the **persistent, human-readable "current state" in git** — you always know the exact latest desired state at a glance and can tweak it in one place instead of piecing together append-only SQL migration history.
  2. Our release pipeline has the build engineer generate **one consolidated SQL Server + PostgreSQL metadata-sync migration** per release via `mj sync push` — zero per-PR metadata migrations and zero SQL/PG drift.
- **The only exception (when SQL in a migration IS appropriate):** Put a metadata/seed row directly in a SQL migration **only when that migration itself requires the row to already exist** before the release-time metadata sync runs — for example, a seed/lookup row needed to satisfy a foreign key (`FK`) constraint or backfill inside the same migration.

**Installs receive metadata only through migrations, and individual PRs never ship metadata migration SQL** (so reviewers should not flag its absence). The model, where each package's recipe lives (core: [`DEPLOYMENT.md`](../DEPLOYMENT.md) Step 3), and how to diagnose rows missing after a fresh install: [Release Metadata Migrations](../guides/RELEASE_METADATA_MIGRATIONS_GUIDE.md).

**Do NOT hand-author `*__Metadata_Sync.sql` migrations for metadata changes** (new AI models, prompts, agents, etc.). The release workflow is:

1. PRs contribute ONLY the declarative metadata JSON changes (fields + `@lookup` refs + a `primaryKey` on every record, no `sync`).
2. At build time, the build engineer starts from a clean DB at the last released version, runs `mj migrate` to apply every migration merged to `next` since that release, then runs `mj sync push`. CodeGen is not needed to generate the seed: `mj migrate` on a fresh database already replays every `CodeGen_Run_*.sql`. Running `mj codegen` afterwards is an optional drift check that should produce nothing. Full steps: [`DEPLOYMENT.md`](../DEPLOYMENT.md) Step 3.
3. That push generates ONE consolidated metadata-sync migration for the release (SQL Server + PostgreSQL) and writes the `sync` blocks back into the JSON files.
4. **Post-Sync Verification**: After applying a new `Metadata_Sync` migration to a from-nothing database, verify that `SELECT COUNT(*) FROM [__mj].[EntityField] WHERE ID IN (<ids in file>)` matches the count of `-- Save MJ: Entity Fields` blocks. `spUpdateEntityField` is a full-row procedure that silently no-ops when an ID is absent rather than throwing a SQL error.

Hand-authoring per-PR sync migrations duplicates this step, creates many small migrations instead of one per build, and risks drift from the real push output.

### 1c. JSON-Type Fields: Author as Native JSON Objects (Never Escaped Strings)
When setting JSON-type values (such as `Configuration`, `DisplayComponentConfiguration`, `RelatedRecordCollection`, etc.) in metadata JSON files:
- **Format as clean, nested JSON objects** directly in the metadata file (e.g. `"Configuration": { "Hierarchy": { "IsHierarchy": true } }`).
- **Do NOT escape as strings** (`"Configuration": "{\"Hierarchy\":...}"`).
- `mj sync` automatically serializes nested JSON objects to string values when pushing to the database, keeping the metadata source files readable and easy to diff.

### 2. File Naming Conventions
- **Metadata files**: Must match the filePattern in `.mj-sync.json` (typically `.*.json` for dot-prefixed files)
- **Configuration files**: Always start with dot (`.mj-sync.json`, `.mj-folder.json`)
- **Template files**: Use descriptive names with `.template.md` extension
- **Example output files**: Use `.example.json` extension

### 3. Agent Type Consistency
All agents in MemberJunction currently use the "Loop" agent type, which provides:
- Iterative task execution
- Decision-making about next steps
- Support for sub-agents and actions
- Structured JSON response format

### 4. Required Fields for Common Entities

#### AI Agents
- **Name**: Unique agent name
- **Description**: Clear description of agent's purpose
- **TypeID**: Use `@lookup:MJ: AI Agent Types.Name=Loop`
- **Status**: Typically "Active"
- **ExecutionOrder**: Integer for execution priority
- **ExposeAsAction**: Boolean for whether agent appears as an action

#### AI Agent Prompts
- **AgentID**: Use `@parent:ID` when nested under agent
- **PromptID**: Reference to prompt using `@lookup:`
- **ExecutionOrder**: Integer for prompt execution order
- **Status**: Typically "Active"

#### AI Agent Actions
- **AgentID**: Use `@parent:ID` when nested under agent
- **ActionID**: Reference to action using `@lookup:`
- **Status**: Typically "Active"

#### AI Agent Rubrics
Nest under the agent as `relatedEntities["MJ: AI Agent Rubrics"]`.
- **AgentID**: `@parent:ID`
- **RubricID**: `@lookup:MJ: Rubrics.Name=...` for a rubric authored under `metadata/rubrics/`
- **Purpose**: `Evaluation`, `SelfCheck`, or `ProductionSampling`
- **IsDefault**: true for the rubric used when a caller does not name one
- **Status**: `Active` or `Disabled`
- **PassThreshold**, **SampleRate**, **MaxSelfCheckAttempts**, **EvaluatorConfig**: optional overrides
- **primaryKey**: a UUID from `uuidgen`. Do not add a `sync` block.

#### AI Prompts
- **Name**: Unique prompt name
- **Description**: Purpose of the prompt
- **TypeID**: Use `@lookup:MJ: AI Prompt Types.Name=Chat`
- **TemplateText**: Use `@file:` reference to template file
- **Status**: Typically "Active"
- **ResponseFormat**: Typically "JSON" for agent prompts
- **PromptRole**: "System" for agent system prompts
- **PromptPosition**: "First" for primary prompts

#### Deprecating an AI Model Vendor
`Status` values differ per entity — always check the target entity's allowed values, they are not interchangeable.
- Vendor row (`MJ: AI Model Vendors`): `Status: "Inactive"`.
- Its paired cost row (`MJ: AI Model Costs`): `Status: "Expired"` plus an `EndedAt` ISO timestamp.
- `"Inactive"` is **not** a valid cost `Status` — the CHECK constraint allows only `Active`, `Pending`, `Expired`, `Invalid`, and a bad value fails `mj sync push` in CI.
- Run `mj sync validate --dir=metadata` before opening a PR.

#### Polymorphic Foreign Keys (`EntityField.EntityIDFieldName`)
Whenever an entity has a polymorphic foreign-key pair (a column storing a record ID paired with a sibling column on the same table that identifies the target entity by `EntityID` or entity name — e.g., `EntityID` + `RecordID`, `SourceEntityID` + `SourceRecordID`, `TargetEntityID` + `TargetRecordID`, `AssigneeEntityID` + `AssigneeRecordID`), you **MUST** set `EntityIDFieldName` on the record-ID field's `MJ: Entity Fields` metadata record in `metadata/entities/.polymorphic-fk-entity-fields.json`:
```json
{
  "fields": {
    "Name": "MJ: Tagged Items"
  },
  "relatedEntities": {
    "MJ: Entity Fields": [
      {
        "fields": {
          "EntityIDFieldName": "EntityID"
        },
        "primaryKey": {
          "ID": "@lookup:MJ: Entity Fields.EntityID=@lookup:MJ: Entities.Name=MJ: Tagged Items&Name=RecordID"
        }
      }
    ]
  },
  "primaryKey": {
    "ID": "@lookup:MJ: Entities.Name=MJ: Tagged Items"
  }
}
```
- **Why**: Forms (`<mj-form-field>`), grids (`<mj-entity-data-grid>`), cards (`<mj-entity-cards>`), and record detail panels (`<mj-entity-record-detail-panel>`) rely strictly on the hard metadata link `EntityField.EntityIDFieldName` (never heuristics) to resolve target record names, render clickable record links, and scope edit-mode FK search pickers.
- **Remember**: CodeGen already created both rows, so each record's `primaryKey` is an `@lookup` to it (rule 1): the entity by `Name`, the field by `EntityID` + `Name`. Without the field's `primaryKey`, push tries to insert a second `RecordID` field instead of updating this one. Do not add `sync` blocks.

#### Entity Alternate Base Views (`metadata/entities/.alternate-base-views.json`)
When an entity defines one or more **Alternate Base Views** (`MJ: Entity Alternate Base Views` — governed SQL views that maintain 100% column parity with the entity's canonical `BaseView` while returning a curated row subset), create the physical `CREATE OR ALTER VIEW` in a SQL migration and register the metadata in `metadata/entities/.alternate-base-views.json` under `relatedEntities["MJ: Entity Alternate Base Views"]` (never inline `INSERT INTO EntityAlternateBaseView` in a migration):
```json
{
  "fields": {
    "Name": "MJ: Users"
  },
  "relatedEntities": {
    "MJ: Entity Alternate Base Views": [
      {
        "fields": {
          "EntityID": "@parent:ID",
          "Name": "Active",
          "DisplayName": "Active Users",
          "Description": "Users with IsActive = 1. Excludes deactivated user accounts from pickers, assignments, notifications, and active user queries.",
          "ViewName": "vwUsersActive",
          "CachePolicy": "Default",
          "Status": "Active",
          "Sequence": 1
        },
        "primaryKey": {
          "ID": "8D1544F7-988A-4450-9A26-40513B71F329"
        }
      }
    ]
  },
  "primaryKey": {
    "ID": "@lookup:MJ: Entities.Name=MJ: Users"
  }
}
```
- **Primary keys**: The parent `MJ: Entities` record already exists (created by CodeGen), so its `primaryKey` is `"ID": "@lookup:MJ: Entities.Name=..."`. Each `MJ: Entity Alternate Base Views` child is created by this file, so its `primaryKey` is a hardcoded UUID from CLI `uuidgen`. Do not add `sync` blocks.
- **Derivation (`ParentID`) & `CachePolicy`**: If a view selects from another alternate base view on the same entity (e.g., `DueNow` selecting from `Active`), set `ParentID` to the parent alternate base view's UUID (or let `MJEntityAlternateBaseViewEntityServer` auto-link it via SQL AST inspection on save). Set `"CachePolicy": "Bypass"` whenever the view's predicate depends on wall-clock functions (`GETUTCDATE()`) or joins external tables. Full guide: [`guides/ALTERNATE_BASE_VIEWS_GUIDE.md`](../guides/ALTERNATE_BASE_VIEWS_GUIDE.md).

### 5. Template Variable Conventions
Agent prompt templates receive these standard variables:
- `{{ agentName }}`: The agent's name
- `{{ agentDescription }}`: The agent's description
- `{{ agentSpecificPrompt }}`: Content from the agent's specific prompt
- `{{ subAgentCount }}`: Number of available sub-agents
- `{{ subAgentDetails }}`: Formatted list of sub-agents
- `{{ actionCount }}`: Number of available actions
- `{{ actionDetails }}`: Formatted list of actions
- `{{ _OUTPUT_EXAMPLE }}`: The expected JSON response format

### 6. Prompt Template Best Practices
- Start with role definition
- List capabilities (sub-agents and actions)
- Provide clear instructions
- Include response format with examples
- Use the provided variables for dynamic content
- Keep specialization instructions in the agent-specific prompt

### 7. Using References

#### String Field References
- **@lookup**: For entity relationships
  - Single field: `@lookup:MJ: Actions.Name=Web Search`
  - Multi-field: `@lookup:MJ: AI Prompt Categories.Name=Actions&Status=Active`
  - With creation: `@lookup:Categories.Name=New Category?create&Description=Auto-created`
- **@file**: For external file content (e.g., `@file:templates/agent-prompt.md`)
- **@parent**: For parent entity fields in nested structures (e.g., `@parent:ID`)
- **@root**: For root entity fields in deeply nested structures

#### JSON Object Fields with References (POWERFUL!)

For fields that store JSON (like `Configuration`, `Settings`, `Metadata`), use **JSON objects** instead of stringified JSON. MetadataSync will:
1. Recursively process `@lookup:`, `@file:`, `@parent:` references inside the object
2. Resolve all references to actual UUIDs
3. Stringify the resolved object for database storage

**Example - Scheduled Job Configuration:**
```json
{
  "fields": {
    "Name": "Memory Manager Job",
    "Configuration": {
      "AgentID": "@lookup:MJ: AI Agents.Name=Memory Manager",
      "InitialMessage": "Analyze conversations",
      "Settings": {
        "MaxItems": 100,
        "TargetAgent": "@lookup:MJ: AI Agents.Name=Sage"
      }
    }
  }
}
```

**Benefits:**
- ✅ Human-readable: Use names, not UUIDs
- ✅ Maintainable: Entity name changes don't break references
- ✅ Nested: Works at any depth
- ✅ Type-safe: Structured in source, stringified for DB

**Before this feature, you had to write:**
```json
"Configuration": "{\"AgentID\":\"@lookup:MJ: AI Agents.Name=Memory Manager\"}"
```

**Now you write:**
```json
"Configuration": {
  "AgentID": "@lookup:MJ: AI Agents.Name=Memory Manager"
}
```

Much cleaner and the @lookup actually gets resolved!

### 8. Directory Structure Best Practices
```
metadata/
├── actions/           # Action definitions (usually pre-existing)
├── prompts/          # Prompt definitions
│   ├── templates/    # Prompt template files (.template.md)
│   └── output/       # Example output files (.example.json)
├── agent-types/      # Agent type definitions (usually pre-existing)
└── agents/           # Agent instances
```

### 9. Workflow for Creating New Agents
1. Create prompt templates in `prompts/templates/`
2. Create prompt records in `prompts/.prompts.json`
3. Create agent records in `agents/.agents.json` with related entities
4. Use `mj sync push` to sync to database
5. Test the agent through the MJ system

### 10. Common Pitfalls to Avoid
- Don't hardcode IDs - use @lookup references
- Don't include timestamp fields - they're auto-managed
- Don't forget to set Status fields to "Active"
- Don't create agent types - use existing "Loop" type
- Don't include `sync` objects in any records, and don't leave any record (nested ones included) without a `primaryKey`: CLI `uuidgen` for a new row, an `@lookup` for an existing one (see rule 1)
- Don't hand-author `*__Metadata_Sync.sql` migrations — one consolidated sync migration is generated per release by the build engineer (see rule 1b)
- `metadata/scheduled-jobs/.memory-cleanup-job.json` is **deprecated as of v5.30.x** — Memory Cleanup Agent has been folded into Memory Manager's consolidation pipeline. Don't author new scheduled jobs that reference it; trigger memory maintenance through the Memory Manager agent instead. See `packages/AI/Agents/README.md` and `specs/001-memory-consolidation/spec.md`.

### 11. Pushing Metadata with `mj sync push`

#### Command Syntax
Run from the **repository root** (not from inside `metadata/`):
```bash
# Push all metadata
pnpm mj sync push --dir=metadata

# Push only specific entity directories (use --include)
pnpm mj sync push --dir=metadata --include="prompts"

# Exclude problematic directories (use --exclude)
pnpm mj sync push --dir=metadata --exclude="api-application-scopes"

# Multiple patterns (comma-separated)
pnpm mj sync push --dir=metadata --include="prompts,agents"
```

**Important:**
- The CLI command is `mj sync` (space-separated). NOT `mj-sync` or `mjsync`.
- `--include` and `--exclude` cannot be used together — pick one.
- Patterns match on directory basename only (e.g., `"prompts"` matches `metadata/prompts/`).
- Validation errors in **any** entity directory cause a full rollback. Use `--include` to push only the directories you changed when other directories have pre-existing errors.

#### How `@file:` References Work
- `@file:` references are **resolved at push time** — the full file content is stored in the database, not the reference string.
- This means editing a template `.md` file requires a `mj sync push` to update the database. A server restart alone will NOT pick up template file changes.
- Template files referenced via `@file:` are convenience for version control — the database always holds the resolved content.

### 12. Testing and Validation
- Always run `mj sync push --dry-run` first to preview changes
- Check for lookup resolution errors
- Verify all @file references point to existing files
- Ensure all required fields are present

### 13. Agent Hierarchy Best Practices
- Top-level agents orchestrate workflows
- Sub-agents handle specialized tasks
- Actions are tools for specific operations
- Keep clear separation of concerns
- Document each agent's purpose clearly

### 13b. The MetadataSync Validation System

Validation runs **automatically before push operations**. It:

- **Detects fields intelligently**: recognizes virtual properties (getter/setter methods) on `BaseEntity` subclasses
- **Checks required fields sensibly**: skips fields with defaults, computed fields, and virtual relationships
- **Validates references**: `@file`, `@lookup`, `@template`, `@parent`, and `@root`
- **Analyzes dependencies**: topological sort ensures correct processing order

```bash
# Validate metadata
npx mj-sync validate --dir=./metadata

# Push with validation (default)
npx mj-sync push

# Skip validation (use with caution)
npx mj-sync push --no-validate

# Generate a markdown report
npx mj-sync validate --save-report
```

**Virtual properties**: some entities have virtual properties that manage complex relationships —
e.g. `TemplateText` on the Templates entity manages both `Template` and `TemplateContent` records.
These exist as getters/setters on the entity class but **not** in database metadata. The validation
system detects them automatically by instantiating the entity, so a "missing required field" error
on one of these usually means the property name is wrong, not that data is absent.

### 14. Externalize Complex JSON with `@file:`

**Complex JSON values** (schemas, templates, etc.) should be stored in separate files and referenced using `@file:` syntax. This improves readability and maintainability over escaped JSON strings.

```json
// ❌ BAD - Escaped JSON in main file is hard to read
{
  "fields": {
    "Name": "API Key",
    "FieldSchema": "{\"$schema\":\"http://json-schema.org/draft-07/schema#\",\"type\":\"object\",\"properties\":{\"apiKey\":{\"type\":\"string\"}}}"
  }
}

// ✅ GOOD - Reference external file
{
  "fields": {
    "Name": "API Key",
    "FieldSchema": "@file:schemas/api-key.schema.json"
  }
}
```

**Directory structure for schemas/templates** — when metadata records contain JSON blobs:
1. Create a subdirectory named for the content type (e.g., `schemas/`, `templates/`)
2. Name files descriptively with an appropriate extension (e.g., `api-key.schema.json`)
3. Use the `@file:relative/path.json` syntax in the main metadata file

### 15. Seeding New Lookup/Reference Tables

When a migration creates a new lookup or reference table (e.g., `AIAgentRequestType`, `ResourceType`), **never seed it with SQL INSERT statements in the migration**. Use the metadata file system instead.

1. Create a new directory under `/metadata/` named for the entity (e.g., `agent-request-types/`)
2. Create `.mj-sync.json` with the entity configuration:
   ```json
   {
     "entity": "MJ: AI Agent Request Types",
     "filePattern": "**/.*.json",
     "defaults": {},
     "pull": {
       "createNewFileIfNotFound": true,
       "newFileName": ".agent-request-types.json",
       "appendRecordsToExistingFile": true,
       "updateExistingRecords": true,
       "preserveFields": [],
       "excludeFields": [],
       "mergeStrategy": "merge",
       "backupBeforeUpdate": true,
       "backupDirectory": ".backups",
       "filter": "",
       "externalizeFields": [],
       "ignoreNullFields": true,
       "ignoreVirtualFields": true,
       "lookupFields": {},
       "relatedEntities": {}
     }
   }
   ```
3. Create the seed data file (e.g., `.agent-request-types.json`) as a JSON array of records. Each record has a `"fields"` object with the column values and a `primaryKey` UUID from CLI `uuidgen`; omit `sync` — see rule 1.
4. Push with: `pnpm mj sync push --dir=metadata --include="agent-request-types"`

**Why metadata files over SQL INSERTs:**
- Version-controlled, declarative, and human-readable
- `@lookup:` references resolve entity names to IDs automatically
- `mj sync push` handles upsert semantics — safe to re-run
- Consistent with how all other MJ reference data is managed

See `/metadata/resource-types/` for a clean example of a seeded lookup table.

### 16. Application Metadata and Custom Dashboards

When creating new applications with custom dashboards:

1. Create `.{app-name}-application.json` in `/metadata/applications/`
2. Set `DefaultForNewUser: false` unless it should appear for all users
3. Define a `DefaultNavItems` array with:
   - `Label`: Display name for the nav item
   - `Icon`: Font Awesome icon class
   - `ResourceType`: Usually `"Custom"` for dashboard resources
   - `DriverClass`: Class name registered with `@RegisterClass(BaseResourceComponent, 'ClassName')`
   - `isDefault`: Set to `true` for the default tab (only one per app)
4. For new apps, include a `primaryKey` from CLI `uuidgen` and omit `sync` (see rule 1)
5. Include `"relatedEntities": { "MJ: Application Entities": [] }` for the sync structure

**Resource components for custom dashboards** — each nav item with `ResourceType: "Custom"` requires a corresponding Angular component:

1. Create a component extending `BaseResourceComponent`
2. Add the `@RegisterClass(BaseResourceComponent, 'YourDriverClassName')` decorator
3. Add a tree-shaking prevention function: `export function LoadYourResource() {}`
4. Call the load function from the module's `public-api.ts`
5. Register the component in the module's declarations and exports

> **Note**: every `BaseResourceComponent` subclass must call `this.NotifyLoadComplete()` when its initial load finishes, or direct URL navigation hangs on the loading screen. See [`packages/Angular/CLAUDE.md`](../packages/Angular/CLAUDE.md).

### 17. Clone Configurations (`entities/.clone-configurations.json`)

`metadata/entities/.clone-configurations.json` seeds each entity's `Configuration.Clone` bag, which the record-cloning engine reads.

- **It is the only file that may set `Configuration` on the entities it covers.** `mj sync push` writes the whole `Configuration` field, so a second file setting it on the same entity would overwrite this one, depending on push order. `packages/RecordCloning/base/src/__tests__/ShippedCloneConfigurations.test.ts` fails if any entity's `Configuration` is set in more than one `metadata/entities` file. To add another bag (for example `Hierarchy`) to one of these entities, add it here.
- **Relationship keys:** a bare child entity name matches every FK from that child. When the child has more than one FK to the root, use the qualified `"<Child>.<JoinField>"` form so each edge gets its own policy. For example, `MJ: AI Agent Relationships` has both `AgentID` and `SubAgentID`, so the `MJ: AI Agents` bag uses `"MJ: AI Agent Relationships.AgentID"`. A bare key applies only to edges from the root's own entity; below it (rows of a copied prompt or step), only relationship-ID and `"<Child>.<JoinField>"` keys match, so a child that hangs from a deeper entity, such as step paths from steps, is keyed by its join column.
- The same test also checks that every enabled root skips relationships it doesn't list, that `NotCloneable` entities are never listed as `Deep`, and that agent credentials, company integrations, clone logs and agent runs stay `NotCloneable`.

### 18. Shipped Workflow Visual Quality SOP (`TypeConfiguration.diagram`)
Every shipped Flow agent in `metadata/agents/` MUST ship a validated `TypeConfiguration.diagram` overlay (`SchemaVersion: 1`) with mirrored step geometry (`PositionX`/`PositionY`/`Width`/`Height`) and zero execution drift:

- **Top-to-bottom (`TB`) vertical spine**: Set `"Direction": "TB"` with `>= 120px` vertical rank gap and `>= 100px` horizontal branch separation — zero overlapping cards, ports, or labels.
- **Shaded phase / zone boxes (`GroupsByID`)**: Group related stages into named numbered zones (e.g., `1. Load & Policy Rules`, `2. Tiered AI Triage`, `3. Persist Outcomes & VIP Escalation`) tinted strictly with semantic MJ tokens (`var(--mj-brand-primary)`, `var(--mj-status-info)`, `var(--mj-status-warning)`, `var(--mj-status-success)`, `var(--mj-status-error)`). Never hardcode hex/rgb colors.
- **Semantic shapes & right-column annotations (`AnnotationsByID`)**: Use `start-end` pills for entry/terminal steps, `decision` diamonds for branching steps, `subprocess` for loops/AI stages, `manual-operation` for human/steward gates, and place concise `callout`/`sticky` notes in a collision-free margin column (`>= 60px` clear of all groups/nodes).
- **Crisp 2–5 word connector pills (`EdgesByPathID[*].Label`)**: Keep every edge label short (`<= 32` chars, e.g., `High Confidence`, `Escalate to LLM`, `Urgent / VIP`, `Fallback`) — **never** paragraph prose on edge pills; full technical conditions and prose belong in `Path.Description` (hover tooltip).
- **Strict lowercase keys & live visual proof**: All UUID keys in `NodesByStepID`, `EdgesByPathID`, and `Anchor.ElementID` MUST be lowercase and pass `ValidateWorkflowDiagramOverlay(..., { StrictReferences: true })` + `diagram-flow-equivalence.test.ts` with 0 errors. Verify rendered output via live MJExplorer `@2x` screenshots before merging. See [Workflows for Business Users](../guides/WORKFLOWS_FOR_BUSINESS_USERS.md#shipped-workflow-visual-quality-sop).

## Remember
The metadata system is designed to be declarative and version-controlled. Let the MetadataSync tool handle all the system-level bookkeeping while you focus on defining the business logic and behavior of your agents.