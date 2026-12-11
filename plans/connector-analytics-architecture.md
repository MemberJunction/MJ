# Connector Analytics Architecture

- **Status:** Draft for review
- **Date:** December 1, 2026
- **Depends on:** the telemetry share layer in `@memberjunction/health` ([mj-health-signals-and-openapp-live-probes.md](mj-health-signals-and-openapp-live-probes.md))
- **Repos:** MJ (recorder, share layer payload), Integrations (connector catalog, change records, docs generator), MJ Central (consent step, setup wizard), the telemetry receiver

Each connector records how it works while it runs. The record stays in the install. When an admin agrees, the MJ share layer sends a typed copy to the MJ telemetry receiver. The connector documentation is built from that data, from the change records of developers and from setup results.

This plan adds a connector payload to the telemetry system that MemberJunction already has in `@memberjunction/health`. It does not add a second sender, a second consent model or a second address.

## The problem

We do not know how connectors work in the field. The sync engine writes one row for each run and one row for each entity map, but these rows have only a status, an error log and a record count. The structured event for each step of a run goes to the console log of the install and stays there. The numbers in the connector docs are written by hand and go out of date.

| Question | Today | With this plan |
|---|---|---|
| Is a connector reliable? | Known only from support cases and manual checks | Run outcomes and failure causes from each install that shares |
| How does the vendor API behave? | Not recorded | Status codes, rate limits and response times for each run |
| Which objects are in use? | Counted by hand from test runs | Record counts for each object, from real use |
| Is the connector metadata behind the vendor? | Found when a customer reports it | Counts of undeclared fields and missing declared fields |
| What changed in a version, and why? | Prose in a changelog, written for developers | A structured record from each changeset |
| Where do people have trouble in setup? | Not recorded. The wizard forgets its state when it closes. | The step where people stop, and a one-tap answer |

No change is necessary in each connector. The base classes do the recording.

## How the data moves

Recording is always local. Sharing is a separate step that the MJ share layer controls. The receiver and its store are platform telemetry and are shared with all other MJ telemetry. The Integrations repo supplies the connector catalog and builds the docs.

```mermaid
flowchart LR
  subgraph INSTALL["Each MJ install"]
    REST["REST base connector<br/>HTTP calls"] --> RECD["Recorder<br/>one for each run"]
    ENG["Sync engine<br/>object results"] --> RECD
    SCH["Schema steps<br/>drift"] --> RECD
    RECD --> LOCAL[("Run records<br/>local, full detail")]
    LOCAL --> GATE{{"MJ share layer<br/>consent, schema, signature"}}
  end
  WIZ["MJ Central<br/>setup wizard"] -- "setup record" --> LOCAL
  GATE -- "only after consent" --> RCV["MJ telemetry receiver<br/>one address"]
  CAT["Connector catalog<br/>Integrations repo"] --> RCV
  RCV --> LAND[("Landing bucket<br/>files as received")]
  LAND -- "scheduled load" --> STORE[("AIDP Next<br/>proposed store")]
  STORE --> AGG["Daily aggregate"]
  AGG --> GEN{{"Docs generator<br/>Integrations repo"}}
  CS["Changeset in a PR<br/>what changed and why"] --> HIST[("Change records")]
  HIST --> GEN
  GEN --> SITE["Connector docs<br/>staff first"]
```

## Consent

This plan uses the consent model of the MJ share layer with no change. An install shares nothing until an admin selects a consent tier. Before that, the install makes no call to us of any kind.

| Install | Default | Who agrees | Where |
|---|---|---|---|
| Self-hosted | Off | An admin of the install | MJ Explorer admin settings |
| MJ Central, hosted | On, after the customer affirms it | An admin of the customer. A partner cannot affirm for the customer. | The MJ Central sign-up and environment settings, next to the telemetry checkboxes of the share layer plan |
| MJ Central, customer cloud | On, after the customer affirms it | An admin of the customer | The MJ Central environment wizard and settings |

- **Tier.** The connector payload is sent at the `HealthAndAggregatedUsage` tier and above. It is not sent at `HealthOnly`.
- **Preview before consent.** The admin sees the exact document that the install will send, built from real run records, before they agree.
- **One affirmation covers setup data.** The time on each setup step and the one-tap answer are part of the same payload and the same consent.
- **Local recording does not depend on consent.** An admin with sharing off still gets the run records and the local view.

### The local view

A "Connector analytics" view in the Integration dashboard of MJ Explorer shows the run records. It is useful with sharing off. A "Preview what sharing sends" button uses the package preview that the share layer already has, so the admin reads the real document before they select a tier.

The view and the preview have the same access rule as the health operations of the share layer: an Owner user, or a user with the `Diagnostics: Run Sessions` or `System Administrator` authorization. The error log of a run can contain vendor record data, so other users do not see the view.

Example rows:

| Run | Connector | Status | Cause | HTTP calls | Objects |
|---|---|---|---|---:|---:|
| 30 Nov, 02:00 | PheedLoop 1.4.7 | Failed | Credential | 3 | 0 |
| 29 Nov, 02:00 | PheedLoop 1.4.7 | Success | — | 388 | 27 |
| 29 Nov, 01:30 | NetSuite 2.1.3 | Incomplete | Vendor | 1,904 | 41 |

## What the recorder collects

One recorder object exists for each run. Three parts of the engine write to it. All of them already have this data in memory.

| Source | What it records | Question it answers |
|---|---|---|
| `BaseRESTIntegrationConnector` | For each HTTP call: status code, response time, retries, rate-limit hits, `Retry-After` seen, paging type, pages fetched, auth failures | How does the vendor API behave in the field? |
| `IntegrationEngine` | For each object: outcome, record counts by action, duration, error codes, failure cause, incomplete flag, full or incremental, pull or push | Is the connector reliable, and which objects are in use? |
| Schema steps | Source fields the connector does not declare. Objects declared against objects found. Declared fields that the source no longer returns. | Where is the connector metadata behind the vendor? |

The recorder also covers connection tests and schema discovery, because many failures occur before the first run. A connector can add its own facts through one optional method that accepts counts and values from a fixed list.

### Where the local record is stored

The local record extends the run tables that the engine already writes. This plan adds no new table for it.

| Table | Today | With this plan |
|---|---|---|
| `MJ: Company Integration Runs` | One row for each run: status, start and end time, total records, error log | One new column, `AnalyticsJSON`, with the run summary: connector version, trigger, HTTP counts, status code counts, response times, the failure cause, and one entry for each object |
| `MJ: Company Integration Run Details` | One row for each entity map: success flag and processed count | No change. The entry for each object is in the run summary. |
| `MJ: Company Integration Run API Logs` | Exists. Nothing writes it. | Not written. It stores one row for each call with the URL and the parameters, which is more detail than this plan needs and can contain record data. |

- **The summary has a typed shape.** The column has a JSON type definition in the metadata, so the generated entity has a typed property.
- **The summary stores no URL, record ID or query text.** Error messages stay in the error log column that exists. Names of undeclared fields and objects are in the summary, and they stay in the install.
- **Retention.** The engine already removes old run rows for each connection. The summary is removed with its row.
- **One migration.** The column needs a migration with its PostgreSQL counterpart, made with the `pg-migrate-v2` skill.
- **UI layers.** The run table is a widget with no Router import, so other surfaces can use it. The view in the Integration dashboard is the Explorer surface that hosts it, as `guides/UI_LAYERING_GUIDE.md` requires.

### The cause of a failure

A failed run is not always a connector defect. The engine gives each error one cause, so a success rate can show the part that the connector is responsible for. The mapping below is a first proposal.

| Cause | Examples | Counts against the connector |
|---|---|---|
| `credential` | HTTP 401 or 403, expired token, key with a missing scope | No |
| `vendor` | HTTP 5xx, timeout, vendor outage | No |
| `configuration` | `CONFIGURATION_ERROR`, `WATERMARK_INVALID`, a field map that cannot bind | No |
| `platform` | `DATABASE_ERROR`, constraint errors in the MJ database | No |
| `connector` | `CONNECTOR_ERROR`, `TRANSFORM_ERROR`, a rate limit that the connector did not handle, a response the connector could not parse | Yes |
| `unknown` | `UNKNOWN_ERROR` | Shown apart |

## Local record and shared record

The run record in the install has full detail. The shared record is a typed copy with every field in one of the closed types of the share layer schema. That schema has no free text type, so a name or a message cannot be sent by mistake.

**Stays in the install**

- Names of fields and objects the connector does not declare
- Error messages
- URLs, record IDs and query text
- The exact start time of a run

**Shared after consent**

- Counts, durations, status codes and error classes
- The connector, its objects and its declared fields, each as a metadata ID
- Connector version, MJ version, database type
- Counts of undeclared fields and objects
- The hour in which a run started

### Names travel as metadata IDs

Each connector, object and declared field has a fixed ID in the connector metadata, the same on every install. The shared record carries the ID. The receiver finds the name in the connector catalog. A name that a customer made has no ID, so only its count leaves the install.

### The shared run record

| Field | Schema type | State in the share layer |
|---|---|---|
| Connector | `metadata_uuid` · Integration | Record type to add to the safe list |
| Connector version, MJ version | `version_string` | Exists |
| Start of the run | `date_bucket` · hour | Exists |
| Trigger, status, paging type | `enum` | Exists |
| Run duration, response time p50 and p95 | `duration_ms` · `percentile` | Exists |
| HTTP calls, retries, rate-limit hits | `count` | Exists |
| HTTP status codes | `histogram` · status_code | Exists |
| Object | `metadata_uuid` · IntegrationObject | Record type to add to the safe list |
| Mode, direction, failure cause | `enum` | Exists |
| Records created, updated, deleted, skipped, errored | `count` | Exists |
| Error classes | `histogram` · error_class | Exists |
| Declared field the source no longer returns | `metadata_uuid` · IntegrationObjectField | Record type to add to the safe list |
| Undeclared fields, undeclared objects | `count` | Exists |

A run gives one run row and one row for each object it touched. The rows of one run share an ID that is made for the package and is not the run ID in the database.

## Suggestion for the MJ share layer

The share layer has the local recording, the schema, the package builder with a preview, the signature and three sinks: MJ Central, federated peer and OTLP. The Blue Cypress product sink, the receiver, the consent tables and the scheduled send are not built. This section is one proposal for those open items, so that they are decided one time for all MJ telemetry.

### Used as it is

- Off by default outside MJ Central, with the four consent tiers.
- The closed schema with no free text, and its check in CI.
- The install ID and the signing key in the telemetry config table of the install.
- The HMAC signature on each package.
- The preview of the next package, the outbound queue and the audit log.

### Additions for connectors

| Addition | Reason |
|---|---|
| A fourth payload section for connector runs, next to health signals, aggregated usage and feature usage | The three sections have no place for a run of a connector. |
| An `Integration` telemetry category | The category list has no entry for integrations. |
| Three record types on the safe list for metadata IDs: the integration, its objects and its declared fields | This replaces every vendor name in the payload. All three are configuration that ships with the connector. None is customer data. |
| Payload sections come from providers that register with the packager | The connector section is then one provider. A bizApp adds its own section in the same way, as the health probes already work for each app. |
| A setup record type in the connector section | Setup results use the same sender and the same consent. |

### One row for each run

The share layer sends daily rollups at the main tier and keeps single events for its highest tier, which is not built. This plan asks for connector runs to be sent as one row for each run at the main tier.

- **A run is not a person's action.** It is a scheduled system job. The reason to roll up usage is to hide what a person did, and that reason does not apply.
- **The volume is small.** A connector runs from 1 to 24 times each day.
- **A rollup loses the links we need.** Which object failed in the same run as a rate limit. Which version a run used on the day of an upgrade. Whether failures come one after the other or are spread out.
- **The limits stay.** The row has the hour of the run and not the time, and an ID made for the package.

If this is refused, the fallback is one rollup each day for each connector and version. The docs still get rates and counts. They lose the check of a fix by version on the day of an upgrade and the split of failures inside one run.

### Proposed answers to the open items

| Open item | Proposal |
|---|---|
| Address | One address: `telemetry.memberjunction.org`, as in the share layer plan and the config table default. No sink defaults to an MJ address. The MJ Central sink requires an address, and the OTLP sink defaults to a local collector. |
| Sink for the connector payload | The Blue Cypress product sink, which is not built. It sends to the one address. An MJ Central environment uses the same sink, so the connector payload has one path for all installs. |
| Repo for the receiver | Its own repo. It is deployed apart from MJ releases, it is not part of MJ Central, and it holds no connector code. |
| Consent storage | Build the config, watermark, queue and audit tables before any sink can send. The explicit address requirement on the MJ Central sink stays until then. |
| Scheduled send | One scheduled job in the MJ scheduling engine. It builds the package for completed periods, signs it and puts it in the outbound queue. |
| How the receiver trusts a signature | The signing key is in the install, so a signature alone proves only that a package was not changed. MJ Central registers the key of each environment it manages. Those installs are verified. A self-hosted install registers its own key with its first package after consent. It is anonymous: the receiver knows that later packages are from the same install, and no more. |
| Store | AIDP Next, behind a landing bucket. The receiver writes files to the bucket and has no connection to AIDP Next. See "AIDP Next as the store". |
| Cloud | AWS, because AIDP Next runs there. |
| Hosting limits | The receiver has its own account with a budget alert. Rate limits are in front of the function and not only inside it. |
| Small groups | A number about a connector is shown outside staff only with 5 or more verified installs. One install has one vote. |

### For the security and consent review

- The three record types added to the safe list for metadata IDs.
- One row for each run at the main tier.
- Counts of undeclared fields and objects.
- The setup record: time on each step and the one-tap answer.
- Who can read the stored rows, and who can connect an install key to a customer. See "Access to the rows".
- Not in this release: a channel for comments that people write in setup. The schema refuses free text, so a comment needs its own reviewed path.

## What the receiver and the store need for connectors

This plan does not design the receiver. It states what the connector payload needs from it.

| Need | Detail |
|---|---|
| Connector catalog | A file from the Integrations repo with each connector, object and declared field ID, its name, and the released versions. The receiver refuses an ID or a version that is not in it. |
| Trust level on each row | `verified` or `anonymous`, set when the signature is checked. The two levels are kept apart in every aggregate. |
| Install key on each row | An opaque key, so that one install has one vote. The store has no table that connects a key to an environment or a customer. |
| Rows kept as rows | Run rows and object rows are stored as received, by day and payload section, with their schema version. |
| Daily aggregate | One job writes the numbers for each connector and version: rates by failure cause, medians, objects with rows, drift counts. |
| Reader access | The docs workflow of the Integrations repo reads the aggregate only, as a file. It does not read rows and has no access to the store. |
| Robust counting | One install, one vote. Medians and not averages. Counts must be in a possible range. |

### AIDP Next as the store

AIDP Next is the Blue Cypress application built on MemberJunction. It runs on AWS, with MJ Explorer for staff.

**What it gives**

- Each payload section becomes an MJ entity. Staff with a named telemetry role read the rows in MJ Explorer with queries, dashboards and Skip.
- MJ scheduled jobs run the load and the daily aggregate.
- A reviewed path for schema changes: a migration in a pull request, checked in CI, applied by a workflow.
- It runs connectors from the Integrations repo, so it is also the first verified install that reports.

**What it does not give**

- No public route for telemetry. Its API is behind sign-in.
- It holds company business data. A public receiver must have no credential for it.
- It is an application database, not a data warehouse, and the row volume is not estimated.
- A table for a new payload section needs a migration and a deploy of AIDP Next.

**The data path**

1. **Receiver.** A function in its own AWS account checks the signature, the schema and the catalog. It writes each accepted package as a file to a landing bucket. It can write to the bucket and do nothing else.
2. **Load.** A scheduled job in AIDP Next reads new files from the bucket and inserts the rows. AIDP Next pulls. Nothing outside it has a login to its database.
3. **Aggregate.** A scheduled job in AIDP Next writes the daily aggregate to tables and exports it as one file.
4. **Docs.** The docs workflow of the Integrations repo reads the exported file. The repo is public, so it gets no access to AIDP Next.

- **The bucket is the record.** If AIDP Next is down, packages wait in the bucket. If a table is wrong, the rows can be loaded again.
- **A new payload section does not block the receiver.** The receiver accepts any section the schema allows. AIDP Next loads a section when it has a table for it.
- **The store can change.** If the volume becomes too large for AIDP Next, a different store reads the same bucket.

### Access to the rows

A row of a verified install is not anonymous. It has a stable install key, and MJ Central knows which environment registered that key. A person with the rows and the registry can connect a row to a customer. A row of a self-hosted install has a stable key that no registry connects to a name.

- **The rows have a named role.** The telemetry entities in AIDP Next have entity permissions for one telemetry role only. The usual staff sign-in does not open them.
- **The registry stays in MJ Central.** The receiver asks MJ Central if a key is registered and gets yes or no. The store keeps the trust level and the opaque key, and no environment or customer name.
- **A join needs two permissions.** Only a person with the telemetry role and with access to the MJ Central registry can connect a verified row to a customer. Who can have both is a decision for the security and consent review.
- **The docs pages get aggregates only.** They have no install key.

### What the Integrations repo supplies

```
Integrations/
  scripts/
    build-analytics-catalog.mjs      IDs, names and released versions, for the receiver
    collect-change-records.mjs       changeset blocks to docs/changes.json, at release
    build-connector-docs.mjs         the docs generator
  <Category>/<Connector>/docs/
    changes.json                     change records, written by the release script
    notes.yml                        install notes, written in pull requests
  connectors-catalog.json            exists today; input to the catalog script
```

The repo holds no receiver code and deploys no service.

## Developer information

A developer already writes a changeset when a released connector changes, and already explains the change in it. That text goes to the changelog and is written for developers. This plan adds a small structured block to the same file, so the docs can use the change with no second file to write.

````markdown
---
"@memberjunction/connector-pheedloop": patch
---

PheedLoop: the connector waits and tries again after an HTTP 429. PheedLoop
allows 60 calls each minute, and one large event list goes over that limit.

```connector-note
change: The connector waits and tries again after an HTTP 429.
why: The first HTTP 429 stopped the run, so large accounts never finished a sync.
defects:
  - status: fixed
    text: The first HTTP 429 stops the run
    signal: RATE_LIMIT_EXCEEDED
upgrade: none
proof: live-vendor
```
````

| Field | Necessary | Meaning |
|---|---|---|
| `change` | Yes | One sentence. What the connector does now. |
| `why` | Yes | One sentence. The reason for the change. |
| `defects` | No | A list. Each item has a status (`found`, `workaround` or `fixed`) and a text. An optional `signal` names the error class that the analytics count for this defect. |
| `upgrade` | Yes | `none`, or what an admin must do after the upgrade. For example, a full sync of one object. |
| `proof` | Yes | How the change was proven. One of the evidence tiers the Integrations repo already uses: `client-db-live`, `live-vendor`, `synthetic-local`, `mock-only`, `none`. |

1. **Pull request.** The developer writes the changeset with the block. CI checks the block where it already requires a changeset: the fields are present and the values are from the fixed lists.
2. **Release.** Before the changesets are used up, a script reads each block and adds it, with the new version and date, to `docs/changes.json` of the connector. It then removes the block, so the changelog keeps the prose only.
3. **Docs.** The generator reads `docs/changes.json` and writes the "What changed" and "Known defects" sections of the connector page.

- **A fix can be checked in the field.** When a defect has a `signal`, the docs compare how often that error class occurs on installs before and after the version with the fix.
- **Security defects.** The changeset is public. A security defect gets a block only after the fix is released, and the text does not say how to use the defect. A `found` or `workaround` status is never used for a security defect.
- **Install notes.** A developer or a staff member adds advice for the person who installs a connector to `docs/notes.yml` in a pull request. Each note has a text and an audience level.

## Setup information from MJ Central

The connector recorder already covers most of what occurs in setup. The wizard records only what the connector cannot see: what the person did and what the person thinks.

| During setup | Recorded by | Reason |
|---|---|---|
| Connection test and sign-in failures | Connector recorder | The connector makes the calls. |
| Schema discovery | Connector recorder | The engine runs it. |
| Tables selected and records synced | Connector recorder | The first run reports the objects in use. |
| Result of the connector package install | Wizard | The install is not an engine run. |
| The step where a person stops with no error | Wizard | No call is made, so the connector sees nothing. |
| The time a person spends on each step | Wizard | A long time on the credentials step shows a weak setup guide. |
| The opinion of the person | Wizard | A machine cannot measure it. |

### The setup record

When a setup ends or is left, the wizard writes one setup record to the environment it set up. The record is stored next to the run records. The share layer of that environment sends it, under the consent of that environment. MJ Central stores nothing and sends nothing itself.

| Field | Schema type |
|---|---|
| Connector, connector version | `metadata_uuid` · `version_string` |
| Package install result | `enum`: passed, failed |
| For each step: step name, result | `enum` · `enum`: passed, failed, left |
| For each step: person time, tries | `duration_ms` · `count` |
| One-tap answer | `enum`: worked, worked-with-problems, did-not-work, no-answer |

### The one-tap prompt

The last step of the setup wizard shows one question, "How did the setup go?", with three answers: "It worked", "Worked, with problems" and "Did not work". It has a "Send" button and a "Not now" button. It appears under the buttons of the last wizard step, so it never blocks the person. It has no text box. The answer is recorded in the environment and is shared only if that environment has consent.

## The connector documentation

The docs generator builds each connector page from three inputs: the daily aggregate, the change records and the install notes. The design has three audience levels: `staff` for Blue Cypress team members, `partner` for signed-in partners, and `public` for anyone.

**In the first release every section is at the staff level.** A section opens to a wider audience with a setting, when it meets the criteria below.

### Sections, sources and levels

| Section | Source | First release | Can open to |
|---|---|---|---|
| What changed | Change records | Staff | Public |
| Known defects | Change records | Staff | Public |
| Objects proven with real rows | Run rows, verified installs | Staff | Public |
| Results in the field | Run rows, verified installs | Staff | Partner |
| Vendor API behavior | Run rows, verified installs | Staff | Partner, after the legal check |
| Fixes checked in the field | Change records joined with run rows | Staff | Partner |
| Setup | Setup records | Staff | Partner |
| Before you install | Install notes | Staff | Set for each note |
| Schema drift | Run rows, both trust levels | Staff | Staff |

The minimum of 5 verified installs applies to numbers shown outside staff. At the staff level the pages show all counts, also anonymous counts and counts from one install. The pages have no install key, customer name or install name. The rule for how staff can use these counts is an open point.

"What changed", "Known defects" and "Objects proven with real rows" are the first sections expected to open, because the changesets are public already.

### What each section shows

All numbers and texts below are examples.

| Section | Example content |
|---|---|
| What changed | 1.4.7 · patch · `proof: live-vendor`. The connector waits and tries again after an HTTP 429. Why: the first HTTP 429 stopped the run, so large accounts never finished a sync. |
| Known defects | Fixed in 1.4.7: the first HTTP 429 stops the run. Workaround: a schema refresh resets field widths; declare the widths in the connector configuration. |
| Objects proven with real rows | Declared 28 · with rows in the field 19 · incremental in use 4 · writes in use 0 |
| Results in the field | Verified installs 6 · runs in 30 days 172 · runs with no failure 91% · failed, connector cause 2% · failed, credential or vendor 6% · failed, other causes 1% |
| Vendor API behavior | Response time p50 180 ms, p95 940 ms · calls that hit a rate limit 3.1% · server errors 0.2% · slowest object Sessions |
| Fixes checked in the field | "The first HTTP 429 stops the run", fixed in 1.4.7: runs with this error 13% before, 1% after |
| Setup | Setups in 90 days 14 · finished 11 · person time, median 18 min · step where most stop: Credentials · worked 8, problems 2, failed 1 |
| Before you install | The API key must have the "Reports" scope, or the Sessions table stays empty. |
| Schema drift | Sessions: declared field `track_color` is no longer returned (verified 6 of 6, anonymous 11 of 11). Attendees: 1 or more undeclared fields, median 3 (verified 5 of 6, anonymous 9 of 11). |

### Criteria to open a section

A section opens for one connector when all of these are true. The values are first proposals.

- The section has data for one full quarter. Sections from change records need no wait.
- 5 or more verified installs report the connector.
- Each success or failure rate is split by cause, and the page shows the part the connector is responsible for.
- Each number has a named owner. A number that is bad has a fix date or a stated reason.
- For "Vendor API behavior": the legal check of the vendor's API terms is done.

### Drift follow-up

When 5 or more verified installs report that a declared field is no longer returned, a workflow opens an issue for the connector. A person decides the change. Undeclared fields give counts only, so they show where to look and a developer finds the fields in a test account.

## Decisions

| Topic | Decision |
|---|---|
| Sender | The MJ share layer in `@memberjunction/health`. Connector analytics is one payload on it. |
| Default | Self-hosted installs share nothing until an admin opts in. MJ Central environments default to on after the customer's admin affirms it. |
| Before consent | No call of any kind leaves the install. |
| Where the recording is | In the base connector classes and the sync engine. One optional method for connector-specific facts. Recording is local and does not depend on consent. |
| Unit of data | One row for each run, with one row for each object. Proposed to the share layer, with a daily rollup as the fallback. |
| Names | Connectors, objects and declared fields travel as metadata IDs. Names the connector does not declare stay local, and only their count is shared. |
| Free text | None. No error text, no error pattern hash and no setup comment in this release. |
| Failure cause | Each error has one cause, so rates can show what the connector is responsible for. |
| Receiver | The MJ telemetry receiver, one for all MJ telemetry, at one address. It is not in the Integrations repo and not in MJ Central. |
| Store | Proposed: AIDP Next on AWS, behind a landing bucket. AIDP Next pulls from the bucket, and the receiver has no access to AIDP Next. |
| Trust | Two levels. Verified installs have a key that MJ Central registered. All other installs are anonymous. Numbers outside staff use verified installs only. |
| Small groups | 5 or more verified installs before a number leaves the staff level. One install, one vote. Medians, not averages. |
| Audience | Every docs section starts at the staff level. Three levels stay in the design, and a section opens with a setting when it meets written criteria. |
| Developer information | A structured block in the changeset. A release script moves it to `docs/changes.json` of the connector. |
| Setup information | The wizard records only what the connector recorder cannot see. It writes a setup record to the environment. MJ Central stores nothing. |
| Integrations repo | Supplies the connector catalog, the change records and the docs generator. It holds no receiver code. |

## Build order

Phases A and F need no agreement on the share layer and can start now. Phases B, C and G wait until the suggestion for the share layer is agreed.

| Phase | What ships | Repo | Can start |
|---|---|---|---|
| A | The recorder, the failure cause, the `AnalyticsJSON` column on the run table with its migration for SQL Server and PostgreSQL, and the "Connector analytics" view in the Integration dashboard. Nothing is shared. | MJ | Now |
| F | The changeset block, its CI check, the release script that writes `docs/changes.json`, the install notes file, and a staff build of the docs with "What changed", "Known defects" and "Before you install". | Integrations | Now |
| B | The connector payload on the share layer: the provider, its schema, the `Integration` category, the safe-list additions and the preview. The Blue Cypress product sink. The scheduled job that builds, signs and queues the package. The consent tables, with their migration for SQL Server and PostgreSQL. The consent step in MJ Explorer and in MJ Central. | MJ, MJ Central | After agreement |
| C | The connector needs of the receiver: the catalog build script, the checks against the catalog, the trust level, the landing bucket, the load job and the daily aggregate. | Integrations, receiver repo, AIDP Next | After agreement |
| G | The wizard writes the setup record and shows the one-tap prompt. | MJ Central, MJ | After agreement |
| D | The docs generator reads the aggregate and writes the six analytics sections: objects proven, results in the field, vendor API behavior, fixes checked, setup and schema drift. All at the staff level. | Integrations | After B and C |
| E | The setting that opens a section, the check of the criteria, and the drift follow-up issues. | Integrations | After D |

## Open points

- **The suggestion for the share layer is not agreed.** It needs the owners of the share layer and the security and consent review.
- **AIDP Next as the store is not agreed with its owner.** The row volume is not estimated, and telemetry tables add load to a database that runs company operations.
- **AIDP Next as an install.** Check that its MJ version has the share layer before it can report its own connectors.
- **Fixed IDs for objects and fields.** The metadata files give a fixed ID to each record. Confirm for every connector that object and field IDs are the same on all installs, and that a connector which finds its objects at run time still has IDs for the declared ones.
- **The failure cause mapping** is a first proposal. A rate limit can be a vendor limit or a connector that does not wait, and the rule to tell them apart is not written.
- **Legal check.** Vendor API terms can limit what we publish about response times and error rates. This is part of the legal review before the analytics sections open.
- **Owners for published numbers** are not named.
- **Staff use of small counts and rows.** Staff pages show counts with no minimum, so a count from one or two installs can point to one customer. The stored rows have more detail than the pages. Decide who gets the telemetry role, who can also read the MJ Central key registry, and if a lower minimum applies to the staff pages.
- **Connector version at run time.** Check that the engine can read the version of the installed connector package. If it cannot, phase A must add it.
- **Connectors that are not REST** (database and file sources) get run, object and drift data, and no HTTP data.
- **A new connector has no changeset.** The Integrations repo requires a changeset only when the connector version is already on npm. Decide if the first version needs a block.
- **Setup outside MJ Central.** An install with no MJ Central wizard has no setup record.
- **Install notes have one source.** With no comment box, advice from people who install a connector reaches the docs only when a staff member writes a note.
