# MemberJunction Open Apps

Open Apps is MemberJunction's extension and distribution system. **An Open App is its manifest** (`mj-app.json`) — the single source of truth for the app — plus whatever it optionally bundles: a database schema, migrations, metadata, server-side logic, and/or client-side UI components. Every one of those is an additive, optional block; an app declares only the blocks it needs (a manifest-only app is valid), and the whole thing installs, upgrades, and removes through the MJ CLI.

## Table of Contents

- [Overview](#overview)
- [Architecture](#architecture)
- [What You Need to Build an Open App](#what-you-need-to-build-an-open-app)
  - [1. The App Manifest (`mj-app.json`)](#1-the-app-manifest-mj-appjson)
  - [2. Database Migrations](#2-database-migrations)
  - [3. Metadata (Optional)](#3-metadata-optional)
  - [4. npm Packages](#4-npm-packages)
  - [5. GitHub Repository with Releases](#5-github-repository-with-releases)
- [Repository Structure](#repository-structure)
- [Building Server-Side Packages](#building-server-side-packages)
- [Building Client-Side Packages](#building-client-side-packages)
- [App Manifest Reference](#app-manifest-reference)
- [Installation Lifecycle](#installation-lifecycle)
- [CLI Commands](#cli-commands)
- [How It All Connects](#how-it-all-connects)
- [Configuring Your Project Layout](#configuring-your-project-layout)
- [Package Manager Support](#package-manager-support)
- [Worked Example: Acme CRM](#worked-example-acme-crm)
- [Key Concepts](#key-concepts)
- [Troubleshooting](#troubleshooting)

---

## Overview

An Open App is a **versioned, installable extension** for MemberJunction. Its manifest is the source of truth; every capability below is **optional and additive** — an app uses only what it needs:

- **Uses semantic versioning** — versions come from GitHub release tags
- **Has a full lifecycle** — install, upgrade, disable, enable, and remove via the `mj` CLI
- **Optionally owns a dedicated database schema** — when it ships database objects, preventing collisions with MJ core (`__mj`) or other apps
- **Optionally manages its own migrations** — Skyway (Flyway-compatible) runs SQL migrations scoped to the app's schema
- **Optionally extends shared metadata** — entities, actions, prompts, integration catalogs, and UI configurations pushed via `mj-sync` (and symmetrically retired on remove)
- **Optionally ships as npm packages** — server packages load into MJAPI, client packages load into MJExplorer
- **Optionally depends on other Open Apps** — with semver ranges, resolved and installed automatically
- **Works with any package manager** — npm, pnpm, and yarn are all supported with automatic detection

The "form" of an app is just which optional blocks it declares: **manifest-only**, **metadata-extending** (e.g. an integration connector seeding `__mj`), **schema-backed** (its own schema + migrations, like `bizapps-common`), **packages-only** (code/providers), or any combination.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    GitHub Repository                         │
│  mj-app.json  │  migrations/  │  metadata/  │  packages/    │
└───────┬─────────────────────────────────────────────────────┘
        │  mj app install https://github.com/acme/mj-crm
        ▼
┌─────────────────────────────────────────────────────────────┐
│                    MJ CLI (Orchestrator)                      │
│                                                               │
│  1. Fetch manifest from GitHub                                │
│  2. Validate manifest (Zod schema)                            │
│  3. Check MJ version compatibility                            │
│  4. Resolve + install dependencies                            │
│  5. Create database schema                                    │
│  6. Run Skyway migrations                                     │
│  7. Add npm packages to MJAPI/MJExplorer package.json         │
│  8. Run package install (npm/pnpm/yarn — auto-detected)       │
│  9. Update mj.config.cjs (server dynamic packages)            │
│  10. Regenerate open-app-bootstrap.generated.ts (client)      │
│  11. Execute lifecycle hooks                                  │
│  12. Record installation in MJ: Open Apps entity              │
└─────────────────────────────────────────────────────────────┘
        │
        ▼
┌─────────────────────┐     ┌─────────────────────────┐
│  MJAPI (Server)      │     │  MJExplorer (Client)     │
│                      │     │                          │
│  mj.config.cjs       │     │  open-app-bootstrap      │
│  dynamicPackages: {  │     │  .generated.ts           │
│    server: [         │     │                          │
│      @acme/mj-crm-   │     │  import '@acme/mj-crm-  │
│       server          │     │   ng-bootstrap';         │
│    ]                  │     │                          │
│  }                   │     │  // Triggers              │
│                      │     │  // @RegisterClass        │
│  Loads on startup ──►│     │  // decorators            │
│  Calls startup export│     │                          │
└─────────────────────┘     └─────────────────────────┘
```

---

## What You Need to Build an Open App

### 1. The App Manifest (`mj-app.json`)

Every Open App has a `mj-app.json` file at the repository root. This is the single source of truth for the app's identity, packages, schema, and configuration.

```json
{
  "manifestVersion": 1,
  "name": "acme-crm",
  "displayName": "Acme CRM",
  "description": "Customer relationship management for MemberJunction",
  "version": "1.0.0",
  "license": "MIT",
  "icon": "fa-solid fa-handshake",
  "color": "#2196f3",

  "publisher": {
    "name": "Acme Corporation",
    "email": "dev@acme.com",
    "url": "https://acme.com"
  },

  "repository": "https://github.com/acme/mj-crm",
  "mjVersionRange": ">=5.0.0 <6.0.0",

  "schema": {
    "name": "acme_crm",
    "createIfNotExists": true
  },

  "migrations": {
    "directory": "migrations",
    "engine": "skyway"
  },

  "metadata": {
    "directory": "metadata"
  },

  "packages": {
    "server": [
      {
        "name": "@acme/mj-crm-server",
        "role": "bootstrap",
        "startupExport": "LoadAcmeCRM"
      }
    ],
    "client": [
      {
        "name": "@acme/mj-crm-ng-bootstrap",
        "role": "bootstrap",
        "startupExport": "LoadAcmeCRMComponents"
      }
    ],
    "shared": [
      {
        "name": "@acme/mj-crm-core",
        "role": "library"
      }
    ]
  },

  "dependencies": {
    "some-other-app": ">=1.0.0"
  },

  "hooks": {
    "postInstall": "node scripts/post-install.js",
    "postUpgrade": "node scripts/post-upgrade.js",
    "preRemove": "node scripts/pre-remove.js"
  },

  "categories": ["crm", "sales"],
  "tags": ["customer-management", "contacts", "deals"]
}
```

#### Manifest Field Rules

| Field | Required | Description |
|-------|----------|-------------|
| `manifestVersion` | Yes | Must be `1` |
| `name` | Yes | Lowercase alphanumeric + hyphens, 3-64 chars (e.g., `acme-crm`) |
| `displayName` | Yes | Human-readable name, max 200 chars |
| `description` | Yes | 10-500 chars |
| `version` | Yes | Valid semver (e.g., `1.0.0`, `2.1.0-beta.1`) |
| `publisher` | Yes | Object with `name` (required), `email` and `url` (optional) |
| `repository` | Yes | GitHub URL (e.g., `https://github.com/acme/mj-crm`) |
| `mjVersionRange` | Yes | Semver range for MJ compatibility (e.g., `>=5.0.0 <6.0.0`) |
| `schema` | No | Database schema config (`name` must be alphanumeric + underscores, 3-128 chars) |
| `migrations` | No | Migration config (default engine: `skyway`, default directory: `migrations`) |
| `metadata` | No | Dev-time metadata directory (not processed at install) |
| `packages` | Yes | npm packages grouped by `server`, `client`, `shared` |
| `dependencies` | No | Other Open Apps this app depends on (semver ranges) |
| `hooks` | No | Lifecycle shell commands (`postInstall`, `postUpgrade`, `preRemove`) |
| `categories` | No | Up to 5 discovery categories |
| `tags` | No | Up to 20 discovery tags (lowercase + hyphens) |

#### Package Roles

Each package entry has a `role` that describes its purpose:

| Role | Description | `startupExport` Required? |
|------|-------------|---------------------------|
| `bootstrap` | Entry point loaded at startup; triggers `@RegisterClass` decorators | **Yes** |
| `actions` | MJ Action implementations | No |
| `engine` | Business logic engine classes | No |
| `provider` | Data providers or integrations | No |
| `module` | Angular modules | No |
| `components` | Angular components | No |
| `library` | Shared utilities and types | No |

> **Important**: Packages with `role: "bootstrap"` **must** have a `startupExport` — the named export that the MJ runtime calls to initialize the package and trigger `@RegisterClass` decorators.

---

### 2. Database Migrations

If your app needs its own database tables, place SQL migration files in the `migrations/` directory (or wherever `migrations.directory` points in your manifest).

#### Migration File Naming

Skyway uses Flyway-compatible versioned migration naming:

```
V1__Initial_schema.sql
V2__Add_contacts_table.sql
V3__Add_deals_pipeline.sql
V1.1__Add_contact_notes.sql
```

Rules:
- Prefix with `V` followed by a version number
- Double underscore (`__`) separates version from description
- Underscores in the description replace spaces
- Files are applied in version order
- Once applied, a migration is **never re-run** (tracked in `flyway_schema_history`)
- Each SQL request may run for 30 minutes, as with `mj migrate`. Set `MJ_MIGRATION_REQUEST_TIMEOUT` (milliseconds) or `dbRequestTimeout` in `mj.config.cjs` for a longer data migration

#### Migration Content

All migrations run against the app's own schema. Use `${flyway:defaultSchema}` as a placeholder for portability:

```sql
-- V1__Initial_schema.sql
CREATE TABLE ${flyway:defaultSchema}.Contact (
    ID UNIQUEIDENTIFIER NOT NULL DEFAULT NEWSEQUENTIALID(),
    FirstName NVARCHAR(100) NOT NULL,
    LastName NVARCHAR(100) NOT NULL,
    Email NVARCHAR(255),
    Phone NVARCHAR(50),
    CompanyName NVARCHAR(200),
    Status NVARCHAR(20) NOT NULL DEFAULT 'Active',
    CONSTRAINT PK_Contact PRIMARY KEY (ID),
    CONSTRAINT CK_Contact_Status CHECK (Status IN ('Active', 'Inactive', 'Lead'))
);

CREATE TABLE ${flyway:defaultSchema}.Deal (
    ID UNIQUEIDENTIFIER NOT NULL DEFAULT NEWSEQUENTIALID(),
    Name NVARCHAR(200) NOT NULL,
    ContactID UNIQUEIDENTIFIER NOT NULL,
    Amount DECIMAL(18,2),
    Stage NVARCHAR(50) NOT NULL DEFAULT 'Prospecting',
    CONSTRAINT PK_Deal PRIMARY KEY (ID),
    CONSTRAINT FK_Deal_Contact FOREIGN KEY (ContactID)
        REFERENCES ${flyway:defaultSchema}.Contact(ID)
);
```

> **Note**: Do NOT include `__mj_CreatedAt`/`__mj_UpdatedAt` columns or foreign key indexes — MJ's CodeGen handles those automatically after entity registration.

---

### 3. Metadata (Optional)

The `metadata/` directory holds declarative JSON files that define MJ entities, actions, prompts, and other records managed by `mj-sync`. This is a development-time concern — `mj-sync push` is used during development to push metadata into the database, and the install orchestrator does **not** process this directory at install time (it relies on migrations for DDL and seed data).

Typical structure:

```
metadata/
├── actions/
│   └── .acme-crm-actions.json
├── applications/
│   └── .acme-crm-application.json
├── prompts/
│   └── .acme-crm-prompts.json
└── queries/
    └── .acme-crm-queries.json
```

---

### 4. npm Packages

Your app ships as one or more npm packages. At minimum, you typically need:

#### Server Bootstrap Package

This package contains server-side logic (actions, providers, engine classes) and a bootstrap export that triggers `@RegisterClass` decorators:

```typescript
// packages/server/src/index.ts
import { RegisterClass } from '@memberjunction/global';
import { BaseAction } from '@memberjunction/actions';

@RegisterClass(BaseAction, 'Acme CRM: Create Contact')
export class CreateContactAction extends BaseAction {
    // ... implementation
}

@RegisterClass(BaseAction, 'Acme CRM: Create Deal')
export class CreateDealAction extends BaseAction {
    // ... implementation
}

/**
 * Bootstrap export called by MJAPI at startup.
 * Simply importing this module triggers the @RegisterClass decorators above.
 */
export function LoadAcmeCRM(): void {
    // No-op — the import side-effects register everything
}
```

The `startupExport` in the manifest (`"LoadAcmeCRM"`) tells MJAPI which named export to call after dynamically importing the package.

#### Client Bootstrap Package

This package contains Angular components and a bootstrap export:

```typescript
// packages/ng-bootstrap/src/index.ts
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { AcmeCRMDashboardComponent } from './dashboard/dashboard.component';
import { AcmeCRMContactsComponent } from './contacts/contacts.component';

// Register components with MJ's class factory
@RegisterClass(BaseResourceComponent, 'AcmeCRMDashboard')
export class AcmeCRMDashboardResource extends AcmeCRMDashboardComponent {}

@RegisterClass(BaseResourceComponent, 'AcmeCRMContacts')
export class AcmeCRMContactsResource extends AcmeCRMContactsComponent {}

/**
 * Tree-shaking prevention + bootstrap export.
 * Called via the static import in open-app-bootstrap.generated.ts.
 */
export function LoadAcmeCRMComponents(): void {
    // No-op — the import side-effects register everything
}
```

#### Shared Library Package (Optional)

Types, utilities, and business logic shared between server and client:

```typescript
// packages/core/src/index.ts
export interface AcmeContact {
    ID: string;
    FirstName: string;
    LastName: string;
    Email?: string;
    Phone?: string;
    CompanyName?: string;
    Status: 'Active' | 'Inactive' | 'Lead';
}

export interface AcmeDeal {
    ID: string;
    Name: string;
    ContactID: string;
    Amount?: number;
    Stage: string;
}
```

---

### 5. GitHub Repository with Releases

The CLI fetches your app manifest and migrations from GitHub. Your repository must:

1. **Have a `mj-app.json` at the root**
2. **Use GitHub Releases** with semver tags (e.g., `v1.0.0`, `v1.1.0`)
3. **Publish npm packages** to a registry (npmjs.com or a private registry)

The version in `mj-app.json` should match the GitHub release tag (minus the `v` prefix).

---

## Repository Structure

Here's the recommended directory layout for an Open App repository:

```
acme-mj-crm/
├── mj-app.json                          # App manifest (REQUIRED)
├── package.json                         # Root package.json for npm workspace
├── tsconfig.json                        # Root TypeScript config
│
├── migrations/                          # Database migrations
│   ├── V1__Initial_schema.sql
│   ├── V2__Add_notes_table.sql
│   └── V3__Add_pipeline_stages.sql
│
├── metadata/                            # MJ metadata (dev-time, mj-sync)
│   ├── actions/
│   │   └── .acme-crm-actions.json
│   ├── applications/
│   │   └── .acme-crm-application.json
│   └── prompts/
│       └── .acme-crm-prompts.json
│
├── packages/
│   ├── core/                            # Shared library (@acme/mj-crm-core)
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   └── src/
│   │       └── index.ts
│   │
│   ├── server/                          # Server package (@acme/mj-crm-server)
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   └── src/
│   │       ├── index.ts                 # Exports LoadAcmeCRM()
│   │       └── actions/
│   │           ├── create-contact.ts
│   │           └── create-deal.ts
│   │
│   └── ng-bootstrap/                    # Client package (@acme/mj-crm-ng-bootstrap)
│       ├── package.json
│       ├── tsconfig.json
│       └── src/
│           ├── index.ts                 # Exports LoadAcmeCRMComponents()
│           ├── dashboard/
│           │   ├── dashboard.component.ts
│           │   └── dashboard.component.html
│           └── contacts/
│               ├── contacts.component.ts
│               └── contacts.component.html
│
└── scripts/                             # Lifecycle hooks (optional)
    ├── post-install.js
    └── post-upgrade.js
```

---

## Building Server-Side Packages

Server packages are loaded through the `dynamicPackages.server` array in `mj.config.cjs` — by MJAPI at startup, and by every other MJ server-side process (the `mj` CLI's heavy commands such as `mj sync push`, the MCP and A2A servers, the integration-test bootstrap) via [`@memberjunction/dynamic-packages`](../DynamicPackages/README.md). When installed, the CLI adds entries like:

```javascript
// mj.config.cjs (auto-managed by CLI)
module.exports = {
  // ... existing config ...
  dynamicPackages: {
    server: [
      {
        PackageName: '@acme/mj-crm-server',
        StartupExport: 'LoadAcmeCRM',
        AppName: 'acme-crm',
        Enabled: true
      }
    ]
  }
};
```

In each of those processes, after its own class-registration manifest and before it opens a database:
1. The loader reads `dynamicPackages.server` (plus the host's `codeGeneration.packages`, plus an `mj-app.json` beside the config when running inside an app repo)
2. For each enabled entry scoped to the process, it imports `PackageName` from the host's resolution context
3. It then calls the `StartupExport` function (e.g., `LoadAcmeCRM()`) — once per process
4. This triggers all `@RegisterClass` decorators in the package, so the app's entity/action/provider subclasses win by load order

Entries can be scoped per process (`Processes: ['cli:sync']`, `ExcludeProcesses: ['mjapi']`, `policy: { 'cli:codegen': 'none' }`) and skipped for one run with `MJ_DYNAMIC_PACKAGES=none` / `mj … --no-app-packages`. The full model, process IDs and troubleshooting: [Dynamic Package Loading Guide](../../guides/DYNAMIC_PACKAGE_LOADING_GUIDE.md).

### Server Package Requirements

Your server package should:
- Export a named function matching `startupExport` in the manifest
- Use `@RegisterClass` decorators for all classes that need to be discoverable (actions, providers, etc.)
- Depend on `@memberjunction/global` (for `RegisterClass`) and any MJ packages it needs
- Be published to npm (or a private registry specified in `packages.registry`)

### HTTP Routes: the API Path Isn't Always at `/`

MJAPI does not know where it is exposed, so an app never hard-codes its own paths. A server extension's `RootPath` is **relative to `MJAPI_BASE_PATH`**: core composes the real mount path and passes it back as `context.config.RootPath`, so mount on it as-is. `GRAPHQL_ROOT_PATH` is only Apollo's path, never a base for app routes. Build browser, email and webhook URLs from `context.publicUrl` (where the world reaches MJAPI, prefix included) plus a path relative to the base path. Give browser bundles the MJAPI URL explicitly; never let them work it out from `window.location` or by stripping `/graphql`. Never mount at a root-relative literal (`app.use('/forms', …)`); CI fails on it. The full rule is in the [Open App spec](../../plans/open-app-spec.md#http-routes-and-mjapis-base-path).

---

## Building Client-Side Packages

Client packages are loaded by MJExplorer through static imports in the auto-generated `open-app-bootstrap.generated.ts` file. When installed, the CLI adds:

```typescript
// packages/MJExplorer/src/app/generated/open-app-bootstrap.generated.ts
// AUTO-GENERATED — do not edit

// acme-crm (v1.0.0)
import '@acme/mj-crm-ng-bootstrap';
```

This static import ensures ESBuild includes your package in the bundle and triggers `@RegisterClass` decorators at module evaluation time.

### Creating Resource Components

Resource components are Angular components that render as tabs within MJ Explorer applications. Each component:

1. **Extends `BaseResourceComponent`** from `@memberjunction/ng-shared`
2. **Registers with `@RegisterClass`** using a unique driver class name
3. **Implements required abstract methods** for display name and icon

```typescript
import { Component } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent, ResourceData } from '@memberjunction/ng-shared';

@RegisterClass(BaseResourceComponent, 'AcmeCRMDashboard')
@Component({
  selector: 'acme-crm-dashboard',
  template: `
    <div class="dashboard-container">
      <h2>CRM Dashboard</h2>
      <!-- Your dashboard content -->
    </div>
  `
})
export class AcmeCRMDashboardComponent extends BaseResourceComponent {
  async GetResourceDisplayName(data: ResourceData): Promise<string> {
    return 'CRM Dashboard';
  }

  async GetResourceIconClass(data: ResourceData): Promise<string> {
    return 'fa-solid fa-chart-line';
  }

  ngOnInit(): void {
    // Access context via this.Data (ResourceData)
    const config = this.Data.Configuration;

    // Load your data, then signal completion
    this.LoadData().then(() => this.NotifyLoadComplete());
  }

  private async LoadData(): Promise<void> {
    // Your data loading logic
  }
}
```

### Defining Application Nav Items

To make your resource components appear in MJ Explorer as navigable tabs, define an application in your metadata:

```json
{
  "fields": {
    "Name": "Acme CRM",
    "Description": "Customer relationship management",
    "Icon": "fa-solid fa-handshake",
    "Color": "#2196f3",
    "DefaultForNewUser": false,
    "DefaultSequence": 100,
    "Status": "Active",
    "NavigationStyle": "Both",
    "DefaultNavItems": [
      {
        "Label": "Dashboard",
        "Icon": "fa-solid fa-chart-line",
        "ResourceType": "Custom",
        "DriverClass": "AcmeCRMDashboard",
        "isDefault": true
      },
      {
        "Label": "Contacts",
        "Icon": "fa-solid fa-address-book",
        "ResourceType": "Custom",
        "DriverClass": "AcmeCRMContacts",
        "isDefault": false
      },
      {
        "Label": "Deals",
        "Icon": "fa-solid fa-money-bill-trend-up",
        "ResourceType": "Custom",
        "DriverClass": "AcmeCRMDeals",
        "isDefault": false
      }
    ]
  }
}
```

The `DriverClass` value must exactly match the second argument of `@RegisterClass(BaseResourceComponent, 'DriverClass')`.

### Nav Item Types

| Pattern | `ResourceType` | `DriverClass` | `RecordID` | Use Case |
|---------|---------------|---------------|------------|----------|
| Custom Component | `"Custom"` | Required | Optional | Your own Angular component |
| Dashboard | `"Dashboards"` | Not needed | Required | Load an MJ Dashboard record |
| Route | N/A | N/A | N/A | Navigate to a URL route (use `Route` field) |

### Desktop / Electron Compatibility (Zero-Rewrite)

MemberJunction Desktop hosts the connected MJ Explorer SPA directly (Option C Hybrid Dual-Mode), so OpenApps work inside the desktop app with **zero per-app rewrites** as long as their client packages follow MJ's standard UI layering contract:

- **Follow L0–L3 layering:** Navigate exclusively through `NavigationService` (never `@angular/router` below L3), call `NotifyLoadComplete()`, and round-trip restorable tab state via query parameters so `mj://` deep links, OS Back/Forward, Tab Tear-Off (`?mjWindowMode=tearoff`), and update-restart restore work automatically.
- **Persist preferences with `UserInfoEngine`:** Store user settings in `UserInfoEngine.Instance` (`MJ: User Settings`), never `localStorage` or `sessionStorage`.
- **Safe links and printing:** Use `window.open(url, '_blank', 'noopener,noreferrer')` for external links. Avoid `window.open('', '_blank')` blank popups (blocked by Electron); render printable reports into a hidden off-screen `0×0` `visibility: hidden` `<iframe srcdoc>` with a `script-src 'none'` CSP instead.
- **Custom top bars:** Apps defining a custom top region via `BaseApplication.GetShellLayout()` (`TopRegionType`) inherit `--mj-desktop-titlebar-inset-left` (`84px` macOS), `--mj-desktop-titlebar-inset-right` (`140px` Windows/Linux), and `.mj-desktop-drag-region` automatically.
- **No Electron imports:** Never import `electron` in an OpenApp. For optional desktop-only enhancements, feature-detect via `DesktopBridgeService` (`@memberjunction/ng-auth-services`) or `DesktopShellIntegrationService` (`IsDesktopHost`, `@memberjunction/ng-explorer-core`).

See the full contract and security boundaries in the [UI Layering Guide — Desktop & Electron Unified Shell Compatibility](../../guides/UI_LAYERING_GUIDE.md#12-desktop--electron-unified-shell-compatibility).

---

## App Manifest Reference

> See **[`Engine/manifest.reference.jsonc`](./Engine/manifest.reference.jsonc)** for the authoritative, fully-annotated reference manifest — every block documented, with the minimal manifest-only form at the top. It's kept schema-valid by a unit test, so it never drifts from the validator. The identity fields are the only required ones; every capability block below is optional and additive.

### Identity Fields

| Field | Type | Validation |
|-------|------|------------|
| `name` | string | `/^[a-z][a-z0-9-]{1,62}[a-z0-9]$/` (3-64 chars, lowercase + hyphens) |
| `displayName` | string | 1-200 chars |
| `description` | string | 10-500 chars |
| `version` | string | Valid semver (supports pre-release + build metadata) |
| `icon` | string | Font Awesome class (optional) |
| `color` | string | Hex color `#RRGGBB` (optional) |

### Schema Configuration

```json
{
  "schema": {
    "name": "acme_crm",
    "createIfNotExists": true
  }
}
```

- `name`: Alphanumeric + underscores, 3-128 chars (`/^_{0,2}[a-zA-Z][a-zA-Z0-9_]{1,126}[a-zA-Z0-9]$/`)
- `createIfNotExists`: If `true` (default), the CLI creates the schema during install

### Package Configuration

```json
{
  "packages": {
    "registry": "https://npm.acme.com",
    "server": [
      { "name": "@acme/mj-crm-server", "role": "bootstrap", "startupExport": "LoadAcmeCRM" }
    ],
    "client": [
      { "name": "@acme/mj-crm-ng-bootstrap", "role": "bootstrap", "startupExport": "LoadAcmeCRMComponents" }
    ],
    "shared": [
      { "name": "@acme/mj-crm-core", "role": "library" }
    ]
  }
}
```

- `registry`: Optional custom npm registry URL (defaults to npmjs.com)
- `server`: Packages added to server workspace `package.json`
- `client`: Packages added to client workspace `package.json`
- `shared`: Packages added to **both** server and client workspaces

### Dependencies

Dependencies can be a simple semver range string or an object with version and repository:

```json
{
  "dependencies": {
    "some-app": ">=1.0.0",
    "another-app": {
      "version": ">=2.0.0",
      "repository": "https://github.com/org/another-app"
    }
  }
}
```

When the dependency includes a `repository`, the CLI will automatically install it if it's not already present.

---

## Installation Lifecycle

### Install Flow (`mj app install`)

| Step | Phase | What Happens |
|------|-------|-------------|
| 1 | Fetch | Download `mj-app.json` from GitHub at the specified (or latest) tag |
| 2 | Validate | Parse and validate manifest against Zod schema |
| 3 | Compatibility | Check `mjVersionRange` against the running MJ version |
| 4 | Dependencies | Resolve dependency graph with topological sort |
| 5 | Dependencies | Recursively install any missing dependency apps |
| 6 | Schema | Check for schema name collisions |
| 7 | Schema | Create the database schema (`CREATE SCHEMA acme_crm`; on both platforms `CREATE SCHEMA acme_crm AUTHORIZATION <core schema owner>` when the installer may assign it — see [Schema ownership on SQL Server](#schema-ownership-on-sql-server) and [Schema ownership on PostgreSQL](#schema-ownership-on-postgresql)) |
| 8 | Migrations | Download and run Skyway migrations against the app's schema |
| 9 | Record | Create `MJ: Open Apps` record with status `Installing` |
| 10 | Packages | Add npm packages to server/client workspace `package.json` files |
| 11 | Packages | Run package install (auto-detects npm/pnpm/yarn from lockfile) |
| 12 | Config | Add entries to `dynamicPackages.server` in `mj.config.cjs` |
| 13 | Config | Regenerate `open-app-bootstrap.generated.ts` for client imports |
| 14 | Hooks | Execute `postInstall` hook (if defined) |
| 15 | Finalize | Set app status to `Active` and record install history |

If any step fails, the orchestrator attempts compensating actions (e.g., dropping a newly created schema) and records the failure in the install history.

### Two-Step Install (Docker)

A Docker image is built where no database exists, and the database is only reachable when the container starts. Split the install into its two halves for that case:

| Flag | Engine call | Steps | Changes |
|------|-------------|-------|---------|
| `--packages-only` | `InstallAppPackages(options, context)` (or `InstallApp` with `PackagesOnly: true`) | 1-5, 10-13 | `package.json` files, the lockfile, `mj.config.cjs`, `angular.json`. Opens **no** database connection. |
| `--database-only` | `InstallApp` with `DatabaseOnly: true` | 1-9, 14-15 (incl. the template-user step) | The app schema, its migrations and the `MJ: Open Apps` records. Changes **no** file and runs no package install. |

Both run for the app and every dependency app. The two flags cannot be used together; with neither, the install runs every step as before.

- **`--packages-only`** — run in the Dockerfile. There is no "already installed" check (that needs the database), so every app is treated as a fresh install of its packages. A failed package install fails the command (the full install only warns and leaves the app `Disabled`). No hooks and no template-user step run. `InstallAppPackages` takes a `PackageStepContext`, which is `OrchestratorContext` without `ContextUser`, `DatabaseProvider` and `DatabaseConfig`.
- **`--database-only`** — run at container start, with the same source and `--version`. It skips the npm registry check, because it installs no packages. It does the same "already installed" check as a full install, so it fails for an app that is already `Active` or `Disabled`.

```dockerfile
# Build time: no database
RUN mj app install https://github.com/acme/mj-crm --version 1.2.0 --packages-only
```

```bash
# Container start: database available
mj app install https://github.com/acme/mj-crm --version 1.2.0 --database-only --non-interactive
```

### Upgrade Flow (`mj app upgrade`)

Similar to install, but:
- Validates that the target version is newer than the installed version
- Reuses the existing schema (Skyway only applies new migrations)
- Updates the existing `MJ: Open Apps` record
- Runs `postUpgrade` hook instead of `postInstall`

Like `mj app install`, `mj app upgrade` supports `--packages-only` and `--database-only` for Docker workflows:

| Flag | Engine call | Changes |
|------|-------------|---------|
| `--packages-only` | `UpgradeAppPackages(options, context)` (or `UpgradeApp` with `PackagesOnly: true`) | `package.json` files, the lockfile, `mj.config.cjs`, `angular.json` for the app and any new dependencies. Opens **no** database connection; pass the app's repository URL or local folder (or `--source <url|folder>` alongside the app name). |
| `--database-only` | `UpgradeApp` with `DatabaseOnly: true` | Migrations, `MJ: Open Apps` record and dependency records, post-upgrade hooks, and upgrade history for the app and any new dependencies. Changes **no** file and runs no package install. |

The two flags cannot be used together; with neither, `mj app upgrade` runs every step.

### Remove Flow (`mj app remove`)

1. Check for dependent apps (fails unless `--force`)
2. Run `preRemove` hook
3. Remove config entries, client bootstrap imports, and npm package references (in parallel)
4. Run package install to clean up
5. Remove entity metadata for the app's schema
6. Drop the database schema (unless `--keep-data`)
7. Set app status to `Removed`

---

## CLI Commands

```bash
# Install an app from GitHub
mj app install https://github.com/acme/mj-crm
mj app install https://github.com/acme/mj-crm --version 1.2.0

# Two-step install: packages in a Docker build, database at container start
mj app install https://github.com/acme/mj-crm --version 1.2.0 --packages-only
mj app install https://github.com/acme/mj-crm --version 1.2.0 --database-only

# Upgrade an installed app
mj app upgrade acme-crm
mj app upgrade acme-crm --version 2.0.0

# Two-step upgrade: packages in a Docker build, database at container start
mj app upgrade https://github.com/acme/mj-crm --version 2.0.0 --packages-only
mj app upgrade acme-crm --version 2.0.0 --database-only --non-interactive

# Development only: check installed apps against their default branches
mj app install https://github.com/acme/mj-crm --dependencies-from-head mj-common
mj app upgrade acme-crm --dependencies-from-head all

# Remove an installed app
mj app remove acme-crm
mj app remove acme-crm --keep-data    # Preserve database schema
mj app remove acme-crm --force         # Remove even if other apps depend on it

# List installed apps
mj app list

# Show app details
mj app info acme-crm

# Disable/enable without removing
mj app disable acme-crm
mj app enable acme-crm

# Check for available updates
mj app check-updates
```

After install/upgrade/remove, you must:
1. **Restart MJAPI** to pick up server-side package changes
2. **Rebuild MJExplorer** to bundle the new client-side imports

---

## How It All Connects

### Server Side

1. **`mj.config.cjs`** gets a new entry in `dynamicPackages.server`:
   ```javascript
   { PackageName: '@acme/mj-crm-server', StartupExport: 'LoadAcmeCRM', AppName: 'acme-crm', Enabled: true }
   ```
2. **MJAPI startup** reads this config and dynamically imports the package
3. The import triggers `@RegisterClass` decorators, registering your actions/providers with MJ's `ClassFactory`
4. MJ's runtime can now discover and execute your registered classes

### Client Side

1. **`open-app-bootstrap.generated.ts`** gets a static import:
   ```typescript
   import '@acme/mj-crm-ng-bootstrap';
   ```
2. **ESBuild** includes your package in the MJExplorer bundle
3. The import triggers `@RegisterClass(BaseResourceComponent, 'AcmeCRMDashboard')` decorators
4. When a user navigates to your app, MJ Explorer:
   - Reads the application's `DefaultNavItems` JSON
   - Finds `DriverClass: "AcmeCRMDashboard"`
   - Looks up the component via `ClassFactory.GetRegistration(BaseResourceComponent, 'AcmeCRMDashboard')`
   - Instantiates and renders your component in a tab

### Database

1. Your app's schema (e.g., `acme_crm`) is created automatically
2. Skyway runs your migrations against that schema
3. A `flyway_schema_history` table tracks applied migrations within the schema
4. MJ CodeGen can register your tables as MJ entities for full CRUD support

### Schema ownership on SQL Server

**Why it matters.** App views routinely read core tables (e.g. a view in `acme_crm` joining `__mj.Task`). SQL Server's *ownership chaining* skips the permission check on a table a view references only when the view and the table have the same owner — and an object's owner is its schema's owner. If the app schema is owned by the login that ran the install while `__mj` is owned by `dbo`, the chain breaks: the API login is then asked for `SELECT` on `__mj.Task` itself, and reads through the app view fail with `The SELECT permission was denied on the object 'Task', database '…', schema '__mj'.`

**What install does.** On SQL Server the engine reads the owner of the MJ core schema (`MJCoreSchema`, default `__mj`) and creates the app schema with `CREATE SCHEMA [acme_crm] AUTHORIZATION [<that owner>]` (usually `dbo`). Granting the API role `SELECT` on the app's views is then enough.

**Fallback.** Two permissions are needed, and the engine checks both before it creates anything:

- `IMPERSONATE` on the owner — required to name another user in `CREATE SCHEMA … AUTHORIZATION` (`HAS_PERMS_BY_NAME(QUOTENAME(<owner>), 'USER', 'IMPERSONATE')`).
- `CONTROL` on the database — once the schema belongs to `dbo`, the installer no longer owns the objects its migrations create, and the migrations' own `GRANT … ON <app view>` statements need `CONTROL` on those objects (`HAS_PERMS_BY_NAME(QUOTENAME(DB_NAME()), 'DATABASE', 'CONTROL')`).

Members of `db_owner` have both. When the installer lacks either one — or cannot see the core schema — the install still succeeds with a plain `CREATE SCHEMA` (owned by the installer, so its migrations can still grant), and a `Schema` warning is printed naming the cause and the consequence. If a permission was missing, either remove the app without `--keep-data` (**this drops its schema and all of its data**) and install it again as a member of `db_owner`, or keep the data and retrofit the schema as below. Any install that finds the schema already there never changes its owner. That covers a reinstall after `mj app remove --keep-data` and adopting an existing schema through `createIfNotExists`. For those, only the retrofit changes ownership. If the core schema was not found, check the configured core schema (`coreSchema` in `mj.config.cjs`) and that the installing login can see it.

> Granting `IMPERSONATE ON USER::[dbo]` alone is **not** enough. Verified on SQL Server 2022: a `db_ddladmin` login with that grant creates the `dbo`-owned schema and its views, then fails the migration's `GRANT SELECT` with *Cannot find the object '…', because it does not exist or you do not have permission* — which is why the engine requires `CONTROL` on the database as well.

**What a grant on an app object now reaches.** With the app schema owned by `dbo`, a grant on an app view or procedure also reaches every `dbo`-owned table it reads, `__mj` tables included, without a grant on those tables. That is the point of the fix, but it means granting an app object grants whatever that object reads. Review third-party app views and procedures before you grant them to a role.

**PostgreSQL** has no ownership chaining through schemas (a view checks its base tables' privileges as the *view's* owner, not the schema's), but it assigns the same owner for a different reason; see [Schema ownership on PostgreSQL](#schema-ownership-on-postgresql).

**Retrofitting an existing install.** An app schema created before this change is owned by whichever login installed it. Look up the core schema's owner, then transfer the app schema to that owner:

```sql
SELECT USER_NAME(principal_id) AS CoreOwner FROM sys.schemas WHERE name = N'__mj'; -- your MJ core schema
ALTER AUTHORIZATION ON SCHEMA::[acme_crm] TO [dbo]; -- replace [dbo] with CoreOwner
```

> **After the retrofit, installs and upgrades of that app need `CONTROL` on its schema.** The installing login no longer owns the schema. Its migrations then cannot write the schema's migration history (the `flyway_schema_history` table lives in the app schema) or grant on the objects they create. Verified on SQL Server 2022: a `db_ddladmin` login's history `INSERT` was denied and its `GRANT` failed. From then on, run `mj app install` and `mj app upgrade` for that app as a member of `db_owner`, or `GRANT CONTROL ON SCHEMA::[acme_crm] TO [<installer>]`. Upgrades, and installs that reuse an existing schema, check this before they change anything. Without it they stop with an error that names the owner and the login.

> **Caution — this drops permissions.** `ALTER AUTHORIZATION` removes every explicit permission on the schema **and** on the objects in it that are owned through the schema (verified on SQL Server 2022: a `GRANT EXECUTE ON SCHEMA::`, object- and column-level `GRANT SELECT`s, a `GRANT EXECUTE ON TYPE::` on a table type, and a `GRANT REFERENCES ON XML SCHEMA COLLECTION::` all disappeared). Script the grants out **first**, run the `ALTER AUTHORIZATION`, then run the scripted statements:

```sql
DECLARE @app sysname = N'acme_crm';
SELECT
    -- COLLATE: the sys.database_permissions columns use a fixed catalog collation; without it,
    -- concatenating them with the schema name fails on most databases ("Cannot resolve collation conflict").
    CASE p.state WHEN 'W' THEN N'GRANT' ELSE p.state_desc COLLATE DATABASE_DEFAULT END
    + N' ' + p.permission_name COLLATE DATABASE_DEFAULT
    + N' ON ' + CASE p.class
                  WHEN 3  THEN N'SCHEMA::' + QUOTENAME(s.name)
                  -- OBJECT_NAME returns NULL for types and XML schema collections, so name them from their own catalogs.
                  WHEN 6  THEN N'TYPE::' + QUOTENAME(SCHEMA_NAME(t.schema_id)) + N'.' + QUOTENAME(t.name)
                  WHEN 10 THEN N'XML SCHEMA COLLECTION::' + QUOTENAME(SCHEMA_NAME(x.schema_id)) + N'.' + QUOTENAME(x.name)
                  ELSE N'OBJECT::' + QUOTENAME(OBJECT_SCHEMA_NAME(p.major_id)) + N'.' + QUOTENAME(OBJECT_NAME(p.major_id))
                END
    + CASE WHEN p.class = 1 AND p.minor_id > 0 THEN N' (' + QUOTENAME(COL_NAME(p.major_id, p.minor_id)) + N')' ELSE N'' END
    + N' TO ' + QUOTENAME(USER_NAME(p.grantee_principal_id))
    + CASE p.state WHEN 'W' THEN N' WITH GRANT OPTION' ELSE N'' END
    + N';' AS ReapplyStatement
FROM sys.database_permissions p
LEFT JOIN sys.schemas s                ON p.class = 3  AND s.schema_id = p.major_id
LEFT JOIN sys.types t                  ON p.class = 6  AND t.user_type_id = p.major_id
LEFT JOIN sys.xml_schema_collections x ON p.class = 10 AND x.xml_collection_id = p.major_id
WHERE (p.class = 3  AND s.name = @app)
   OR (p.class = 1  AND OBJECT_SCHEMA_NAME(p.major_id) = @app)
   OR (p.class = 6  AND SCHEMA_NAME(t.schema_id) = @app)
   OR (p.class = 10 AND SCHEMA_NAME(x.schema_id) = @app);
```

### Schema ownership on PostgreSQL

**Why it matters.** CodeGen runs as the owner of the MJ core schema and creates and replaces the app's generated views and functions. PostgreSQL lets only a schema's owner (or a member of the owning role) do that, so an app schema owned by the login that ran the install fails CodeGen with `must be owner of schema acme_crm`.

**What install does.** The engine reads the owner of the core schema (`pg_get_userbyid(nspowner)` from `pg_namespace`) and whether the installing login can act as that role: `pg_has_role(current_user, <owner>, 'USAGE')` and, on PostgreSQL 16 and later, `pg_has_role(current_user, <owner>, 'SET')`; both are true for the owner itself and for superusers. A membership with `ADMIN` alone (the PostgreSQL 16 default for a `CREATEROLE` login that created the role) or without `INHERIT` does not count, because `CREATE SCHEMA … AUTHORIZATION` or the migrations' `CREATE TABLE` would then be refused. If it can, the app schema is created with `CREATE SCHEMA "acme_crm" AUTHORIZATION "<owner>"`. If not, or if the core schema is not visible, the schema is created plain (owned by the installer) and a `Schema` warning names the remedy below. The tables and views the app's migrations create stay owned by the login that ran them, as before; if CodeGen later has to replace one of those, transfer them with `REASSIGN OWNED` as below.

**Fixing an existing install.** As a superuser (or the schema's current owner, if it is also a member of the core owner role):

```sql
SELECT pg_get_userbyid(nspowner) AS core_owner FROM pg_namespace WHERE nspname = '__mj'; -- your MJ core schema
ALTER SCHEMA "acme_crm" OWNER TO "<core_owner>";
-- Objects already created by the app's migrations, if CodeGen must replace them.
-- REASSIGN OWNED moves EVERY object the login owns in this database, so use it only for a login used solely for installs:
REASSIGN OWNED BY "<installing_login>" TO "<core_owner>";
```

---

## Configuring Your Project Layout

By default, the engine expects the standard MJ monorepo layout:
- Server workspace: `packages/MJAPI`
- Client workspace: `packages/MJExplorer`

If your project uses a different layout (e.g., an `apps/` directory), configure the `openApps` section in `mj.config.cjs`:

```javascript
// mj.config.cjs
module.exports = {
  // ... database config ...

  openApps: {
    // Custom workspace paths (relative to repo root)
    serverPackagePath: 'apps/MJAPI',
    clientPackagePath: 'apps/MJExplorer',

    // Override auto-detected package manager
    packageManager: 'pnpm',  // 'npm' | 'pnpm' | 'yarn'

    // Version strategy for writing dependencies
    versionStrategy: 'catalog',  // 'semver' | 'catalog' | 'workspace' | 'auto'

    // Custom bootstrap file location within client workspace
    clientBootstrapSubpath: 'src/app/generated/open-app-bootstrap.generated.ts',

    // Additional workspace targets (for multi-app monorepos)
    additionalTargets: [
      { Path: 'apps/AdminPortal', Role: 'client' },
      { Path: 'services/Background', Role: 'server' }
    ],

    // GitHub token for private app repos
    github: {
      token: process.env.GITHUB_TOKEN
    }
  }
};
```

### Configuration Fields

| Field | Default | Description |
|-------|---------|-------------|
| `serverPackagePath` | `'packages/MJAPI'` | Path to server workspace relative to repo root |
| `clientPackagePath` | `'packages/MJExplorer'` | Path to client workspace relative to repo root |
| `packageManager` | Auto-detected | Force a specific package manager (`'npm'`, `'pnpm'`, or `'yarn'`) |
| `versionStrategy` | `'auto'` | How dependency versions are written (see below) |
| `clientBootstrapSubpath` | `'src/app/generated/open-app-bootstrap.generated.ts'` | Path to bootstrap file within client workspace |
| `additionalTargets` | `[]` | Extra workspaces for packages to be installed into |
| `github.token` | `$GITHUB_TOKEN` | GitHub token for fetching manifests from private repos |

---

## Package Manager Support

The engine auto-detects which package manager to use by checking for lockfiles in this order:

| Lockfile | Package Manager |
|----------|----------------|
| `pnpm-lock.yaml` | pnpm |
| `yarn.lock` | yarn |
| `package-lock.json` (or none) | npm |

You can override auto-detection by setting `packageManager` in `mj.config.cjs` (see above).

### Version Strategies

When the engine adds a dependency to `package.json`, it uses a **version strategy** to determine the version string:

| Strategy | Version Written | When to Use |
|----------|----------------|-------------|
| `semver` | `^1.2.0` | Standard semver range (works with any package manager) |
| `catalog` | `catalog:` | pnpm catalog protocol — versions managed centrally in `pnpm-workspace.yaml` |
| `workspace` | `workspace:*` | pnpm/yarn workspace protocol — for local packages |
| `auto` (default) | Depends | Uses `catalog:` if pnpm + `pnpm-workspace.yaml` has a `catalog:` section; otherwise `^version` |

#### pnpm Catalog Example

If your project uses pnpm with a catalog, the engine writes `catalog:` as the version and you manage the actual version centrally:

```yaml
# pnpm-workspace.yaml
packages:
  - 'apps/*'
  - 'packages/*'

catalog:
  '@acme/mj-crm-server': '^1.0.0'
  '@acme/mj-crm-ng-bootstrap': '^1.0.0'
  '@acme/mj-crm-core': '^1.0.0'
```

```json
// apps/MJAPI/package.json (auto-managed by CLI)
{
  "dependencies": {
    "@acme/mj-crm-server": "catalog:",
    "@acme/mj-crm-core": "catalog:"
  }
}
```

#### yarn Example

For yarn workspaces, the engine runs `yarn install` instead of `npm install`. No special configuration is needed beyond having a `yarn.lock` in your repo root.

### Host MemberJunction Version Pinning (Overrides)

When a host repository pins an exact MemberJunction version (for example, `6.3.0-edge.6` or `6.2.8` rather than `workspace:*`, `catalog:`, or a semver range), `mj app install` and `mj app upgrade` automatically write explicit `@memberjunction/<pkg>` pins into the host's package-manager override map so Open Apps with wider dependency ranges do not install a second copy of `@memberjunction/core`, `@memberjunction/global`, or other host MJ packages:

- **pnpm 11+**: always written to `overrides:` in `pnpm-workspace.yaml`
- **pnpm 10 and earlier**: written to `overrides:` in `pnpm-workspace.yaml` if that file already defines `overrides:` (and `package.json` does not), otherwise to `pnpm.overrides` in root `package.json`
- **npm**: written to top-level `overrides` in root `package.json` (skipping any package that root `package.json` itself declares with a different spec, which would fail `npm install` with `EOVERRIDE`)
- **yarn**: written to top-level `resolutions` in root `package.json`

Whenever pins are written or updated, the CLI logs the target file and pinned version. Independently-versioned packages (such as `@memberjunction/skyway-*`) and host-authored non-exact overrides (`link:`, `npm:`, semver ranges) are left untouched (non-exact overrides emit a warning).

> **Upgrading MemberJunction after installing an Open App:** Because override pins take precedence over workspace `package.json` versions, use **`mj bump -r`** when upgrading the host's MemberJunction version — `mj bump` updates both `package.json` files and `pnpm-workspace.yaml` overrides. If you edit MemberJunction versions in `package.json` by hand instead, you must also update the matching `@memberjunction/*` pins in `package.json` (`pnpm.overrides` / `overrides` / `resolutions`) or `pnpm-workspace.yaml` (`overrides:`), or your package manager will keep resolving the previous version (or fail with `EOVERRIDE` on npm).
>
> **On npm:** `npm install` does not re-resolve packages already in `package-lock.json` when only `overrides` change (leaving the old version or installing duplicate copies on npm 10.x and 11.x). After running `mj bump -r` (or editing versions and overrides by hand), run `npm update <pinned-packages>` with the pinned `@memberjunction/*` package names instead of `npm install` (`mj bump` prints the exact `npm update` command when it updates root `package.json` overrides).

### Azure SQL Auto-Detection

When connecting to Azure SQL Database (host ending in `.database.windows.net`), the engine automatically enables `encrypt: true` on the database connection. No manual configuration is needed.

### MJ Version Detection

The engine detects the running MJ version for compatibility checking in this order:
1. `@memberjunction/core` package.json (works for all project layouts)
2. `packages/MJGlobal/package.json` (fallback for the MJ monorepo itself)

---

## Worked Example: Acme CRM

### Step 1: Create the manifest

```json
// mj-app.json
{
  "manifestVersion": 1,
  "name": "acme-crm",
  "displayName": "Acme CRM",
  "description": "Simple CRM with contacts and deals management",
  "version": "1.0.0",
  "license": "MIT",
  "icon": "fa-solid fa-handshake",
  "color": "#4caf50",
  "publisher": { "name": "Acme Corp" },
  "repository": "https://github.com/acme/mj-crm",
  "mjVersionRange": ">=5.0.0 <6.0.0",
  "schema": { "name": "acme_crm" },
  "migrations": { "directory": "migrations" },
  "packages": {
    "server": [
      { "name": "@acme/mj-crm-server", "role": "bootstrap", "startupExport": "LoadAcmeCRM" }
    ],
    "client": [
      { "name": "@acme/mj-crm-ng-bootstrap", "role": "bootstrap", "startupExport": "LoadAcmeCRMComponents" }
    ]
  }
}
```

### Step 2: Write migrations

```sql
-- migrations/V1__Initial_schema.sql
CREATE TABLE ${flyway:defaultSchema}.Contact (
    ID UNIQUEIDENTIFIER NOT NULL DEFAULT NEWSEQUENTIALID(),
    FirstName NVARCHAR(100) NOT NULL,
    LastName NVARCHAR(100) NOT NULL,
    Email NVARCHAR(255),
    CompanyName NVARCHAR(200),
    CONSTRAINT PK_Contact PRIMARY KEY (ID)
);

CREATE TABLE ${flyway:defaultSchema}.Deal (
    ID UNIQUEIDENTIFIER NOT NULL DEFAULT NEWSEQUENTIALID(),
    Name NVARCHAR(200) NOT NULL,
    ContactID UNIQUEIDENTIFIER NOT NULL,
    Amount DECIMAL(18,2),
    Stage NVARCHAR(50) NOT NULL DEFAULT 'Prospecting',
    CONSTRAINT PK_Deal PRIMARY KEY (ID),
    CONSTRAINT FK_Deal_Contact FOREIGN KEY (ContactID)
        REFERENCES ${flyway:defaultSchema}.Contact(ID)
);
```

### Step 3: Build server package

```typescript
// packages/server/src/index.ts
import { RegisterClass } from '@memberjunction/global';
import { BaseAction, RunActionParams } from '@memberjunction/actions';
import { UserInfo } from '@memberjunction/core';

@RegisterClass(BaseAction, 'Acme CRM: Create Contact')
export class CreateContactAction extends BaseAction {
    async Run(params: RunActionParams, contextUser: UserInfo): Promise<void> {
        // Implementation
    }
}

export function LoadAcmeCRM(): void { /* triggers @RegisterClass */ }
```

### Step 4: Build client package

```typescript
// packages/ng-bootstrap/src/index.ts
import { Component } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent, ResourceData } from '@memberjunction/ng-shared';

@RegisterClass(BaseResourceComponent, 'AcmeCRMDashboard')
@Component({
  selector: 'acme-crm-dashboard',
  template: '<div><h2>CRM Dashboard</h2><p>Welcome to Acme CRM</p></div>'
})
export class AcmeCRMDashboardComponent extends BaseResourceComponent {
  async GetResourceDisplayName(data: ResourceData): Promise<string> { return 'Dashboard'; }
  async GetResourceIconClass(data: ResourceData): Promise<string> { return 'fa-solid fa-chart-line'; }
}

export function LoadAcmeCRMComponents(): void { /* triggers @RegisterClass */ }
```

### Step 5: Publish and install

```bash
# Publish packages to npm
cd packages/server && npm publish
cd packages/ng-bootstrap && npm publish

# Create a GitHub release tagged v1.0.0

# Install into a MemberJunction instance
mj app install https://github.com/acme/mj-crm

# Restart MJAPI and rebuild MJExplorer
```

---

## Key Concepts

### Schema Isolation

An app **that ships database objects** owns a dedicated SQL Server schema (e.g., `acme_crm`); apps that extend MJ purely via metadata or code declare no schema. When a schema is present, this ensures:
- No table name collisions between apps or with MJ core (`__mj` schema)
- Clean removal — `DROP SCHEMA CASCADE` removes all app tables (metadata-extending apps are retired symmetrically via mj-sync deletion instead)
- Clear ownership — every table belongs to exactly one app

### Dependency Resolution

When app A depends on app B:
1. The CLI performs a topological sort of the dependency graph
2. Dependencies are installed depth-first before the dependent app
3. Dependency versions are checked with semver satisfaction. An installed app is held to the dependencies of the version that is installed (the manifest recorded for it), not to the `mj-app.json` on its default branch. When that record cannot be read, the manifest at the installed version is used; when neither can be read, the CLI warns that the app's dependencies are not checked. A developer whose apps follow their default branches can pass `--dependencies-from-head <app>` (repeatable, or `all`) to `mj app install` or `mj app upgrade`: for that run, the dependencies of those installed apps are read from their default branches, and the record is used (with a warning) when a branch cannot be read. The flag installs dependencies that are missing; it does not update the installed apps or their records
4. Removal of a depended-upon app is blocked unless `--force` is used

### Version Compatibility

- `mjVersionRange` uses standard semver range syntax (e.g., `>=5.0.0 <6.0.0`)
- The CLI checks this against the running MJ version before installation
- Upgrades must target a version newer than the currently installed version

### Dynamic Package Loading

**Server side**: every server-side MJ process (MJAPI, the `mj` CLI, MCP/A2A, test bootstraps) reads `mj.config.cjs` → `dynamicPackages.server[]` through `@memberjunction/dynamic-packages` and imports each enabled, in-scope package, calling its `StartupExport` function — see the [Dynamic Package Loading Guide](../../guides/DYNAMIC_PACKAGE_LOADING_GUIDE.md).

**Client side**: Static imports in `open-app-bootstrap.generated.ts` are resolved by ESBuild at build time. The file is regenerated whenever apps are installed/removed/toggled.

### App Status Lifecycle

```
                    ┌──────────┐
         install    │Installing│
         ────────►  └────┬─────┘
                         │ success
                         ▼
                    ┌──────────┐     disable     ┌──────────┐
                    │  Active  │ ──────────────► │ Disabled │
                    └────┬─────┘ ◄────────────── └──────────┘
                         │              enable
                    upgrade│
                         ▼
                    ┌──────────┐
                    │Upgrading │
                    └────┬─────┘
                         │ success
                         ▼
                    ┌──────────┐
                    │  Active  │
                    └────┬─────┘
                         │ remove
                         ▼
                    ┌──────────┐
                    │ Removing │
                    └────┬─────┘
                         │ success
                         ▼
                    ┌──────────┐
                    │ Removed  │
                    └──────────┘

     Any phase failure ──────► ┌──────────┐
                               │  Error   │
                               └──────────┘
```

---

## Troubleshooting

### "Schema already exists"

The app's schema name collides with an existing schema. Either:
- The app was previously installed and removed with `--keep-data`
- Another app or manual process created the schema

To reinstall over a kept schema, the CLI automatically detects and reuses it.

### "Incompatible MJ version"

Your `mjVersionRange` doesn't match the running MJ version. Update the manifest to support the installed MJ version, or upgrade MJ.

### "Dependency not installed and no repository URL"

A dependency is declared as a simple version string (e.g., `"some-app": ">=1.0.0"`) but is not already installed. Either:
- Install the dependency first: `mj app install https://github.com/org/some-app`
- Use the object form with a repository URL so the CLI can auto-install it:
  ```json
  { "some-app": { "version": ">=1.0.0", "repository": "https://github.com/org/some-app" } }
  ```

### Components not appearing after install

1. Verify you restarted MJAPI and rebuilt MJExplorer
2. Check `open-app-bootstrap.generated.ts` contains your import (not commented out)
3. Check `mj.config.cjs` has your server package entry with `Enabled: true`
4. Verify your `@RegisterClass` decorator names match the `DriverClass` values in your application's `DefaultNavItems`

### Migration failures

- Check that migration files follow Flyway naming conventions (`V{version}__{description}.sql`)
- Verify SQL uses `${flyway:defaultSchema}` instead of hardcoded schema names
- Check the Skyway `flyway_schema_history` table in your app's schema for applied migration records

### pnpm catalog issues

If you see `ERR_PNPM_CATALOG_ENTRY_NOT_FOUND` after installing an app:
- The engine wrote `catalog:` as the version but the package isn't in your `pnpm-workspace.yaml` catalog section
- Add the package to your catalog manually, or set `versionStrategy: 'semver'` in `mj.config.cjs` to use standard version ranges instead

### yarn install failures

If yarn install fails after app installation:
- Ensure your `yarn.lock` is committed and up to date
- Try running `yarn install` manually from the repo root to see detailed errors
- Check that the app's packages are published to the registry configured in `.yarnrc.yml`
