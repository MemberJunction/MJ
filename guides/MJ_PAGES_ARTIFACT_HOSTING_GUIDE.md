# Hosting Library artifacts on MJ Pages

Use an **Authenticated** embed when every reader should sign in and use their own MJ permissions. Use **Public** when anyone who reaches the Page may see a reviewed snapshot. Choose **Both** to place an **Open in MJ** link beside that public snapshot. The public portion of **Both** has exactly the same audience as **Public**.

For Page routing, domains, Brand Kits and the composer, see the [MJ Pages Guide](MJ_PAGES_GUIDE.md). For the distinction between an editable production and its published cut, see the [MJ Media Studio Guide](MJ_MEDIA_STUDIO_GUIDE.md).

## Architecture

```mermaid
flowchart TD
    Library[Library viewer] --> Publish[Pages.PublishArtifact]
    Studio[Media Studio] --> Cut[Published child version and rendition]
    Cut --> Publish
    Publish --> Draft[Page Version draft]
    Composer[Pages editor] --> Draft
    Draft --> Capture[Capture and verify each occurrence]
    Publisher[Current publishing user and source permissions] --> Capture
    Capture --> Evidence[(Signed MJ Artifact Renditions)]
    Capture -->|Success| Pointer[Published Page Version pointer]
    Sweep[Five-minute authorization sweep] --> Evidence
    Publisher --> Sweep
    Request[Page request] --> Edge[PagesEdgeRouter]
    Pointer --> Edge
    Evidence --> Edge
    Edge --> HTML[Static projection or Open in MJ link]
    HTML -->|Public media| Stream[Page-bound stream]
    HTML -->|Signed-in reader| Explorer[Explorer artifact viewer]
    Invite[Magic Link guest session] --> Mint[MintGuestMediaAccessToken]
    Mint --> Guest[Invite-bound stream]
```

The editor stores **references and presentation choices** in an `artifact-embed` block. A Page Version pins an artifact and version by ID. Each block has its own ID, audience, schedule and appearance. Duplicating a block gives it a fresh ID. Changing the Library's latest version leaves the published selection intact.

The publishing service validates the draft, checks the actor and projects each source into the public render model. It stores signed evidence in a reserved `MJ: Artifact Renditions` row with recipe key `page-embed:<PageVersionID>:<BlockID>`. The edge router requires exactly one valid, current approval for that occurrence. It verifies the published Page and version before using the projection, even on a conditional request. The anonymous request path never runs a source view or saved query.

Keep `MJ_PAGES_CONTEXT_USER` on a least-privilege account. Page and version reads use that account. The server uses its system identity for the narrow evidence lookup by Page version and the file lookup for a verified media binding. The Pages account needs no general access to artifact renditions.

## Publish a reviewed version

| Starting point | Steps |
| --- | --- |
| Pages editor | Add an **Artifact** block. In **Library artifact**, search by name, check the type and choose a version. Set audience, refresh policy, chrome and playback. Review the summary, save the draft and publish. |
| Library viewer | Select the intended version. In the sharing actions, choose **Publish to Page**. This pins the version selected when the dialog opens. The action requires a signed-in editor with sharing rights. |
| Media Studio | In the publish dialog, enable **Also Publish to MJ Page**. MJ publishes the media cut first and sends the resulting child artifact, version and rendition IDs to the Page operation. If only the Page step fails, keep the dialog open and retry. The saved cut is reused. |

In the one-click dialog, choose **Create New Page** or **Add to Existing Page**. The new Page slug follows the name until edited manually. Check the domain and slug before publishing. **Publishing to an existing Page releases the entire draft**, including unrelated pending edits. Review those changes with the Page owner first.

The one-click flow starts with **Authenticated Only**. Choosing public access displays a disclosure. A restricted-data warning calls for a separate release decision. Neither dismissing a warning nor possessing edit rights grants anonymous release authority. Copy the available Page and Explorer URLs after success. Configure `magicLink.explorerUrl` on MJServer for links to the Explorer deployment. An authenticated-only embed still lives on a Page whose other blocks and metadata may be public. Keep sensitive information out of the Page title, slug and surrounding text.

### Decide what can appear in the public snapshot

| Source | Public representation and review |
| --- | --- |
| Document | Reviewed Markdown and supported embedded blocks. Pin nested artifact versions. Text-backed children require signed frozen snapshots. |
| Sheet | Static cells. Replace unsupported live formulas with reviewed values in a publishable version. |
| Slides | Supported regions of visible slides. The public rendering stacks projected items. Review the layout separately from the interactive presentation. |
| Image, Video, Audio | A file-backed output with a matching published rendition. For a production, publish a cut first. Storage must support ranged streaming. |
| Whiteboard, Diagram | MJServer converts Whiteboard JSON to a static SVG of the active page with `BuildWhiteboardExportSvg`. Diagrams and legacy SVG exports use the same static-image checks. The browser loads an isolated image. |

Documents and slides can embed a published image, video or audio file by version ID. The publisher must be able to read and share that version. The server checks its release policy and published rendition, then signs the file and storage binding. The browser requests the asset through the Page media route. Publishing another cut creates a new rendition and preserves earlier Page and guest link pins.

For a view or saved query, explicitly approve the output fields for **each occurrence**. Use a block ID for a top-level data block. Prefix child paths with the parent block ID. A slide path includes its slide and region IDs. For example, the following selection releases two fields for a document table and one for a nested table.

```json
{
  "ApprovedColumns": {
    "orders": ["Region", "Total"],
    "appendix/members": ["Country"]
  }
}
```

The server applies publisher row and field permissions, excludes restricted and private fields and projects the selected scalar values. Saved queries require an approved query ID, permission to run, current definitions and known source entities without field-level security. Composed queries and filters referencing another user view are ineligible. The worker checks the primary SQL, every dialect and the saved view definition, including the alternate base view and properties. A missing eligible field list or an unverifiable nested text snapshot stops capture. Review the projected values themselves, including any free text.

### Publication contract for clients

* `Pages.PublishArtifact` creates or updates a draft. The UI sends `PublishImmediately: true` to run the publish action. Reuse the same `RequestID` for a retry of that submission, including a lost response. Start a new request for an independent publication.
* `Pages.CaptureArtifactSnapshots` accepts `PageID`, `PageVersionID` and `ExpectedSpecDigest`. Compute the SHA-256 digest over the sanitized spec in canonical JSON with sorted object keys. The composer checks the returned IDs and digest before transitioning to Published. Authenticated links also bind the verified version number.
* The publish action checks the persisted draft again. A failed capture or a changed draft stops publication. Reload and review the current draft before retrying. Variant replacements need complete, separately identified blocks. Artifact property overrides are rejected.
* Authenticated access opens `/resource/artifact/<ArtifactID>?version=<VersionNumber>` in Explorer under the reader's own session. A Page request never borrows those credentials to populate a public block.

## Refresh and authorization

| Policy | What changes | When to choose it |
| --- | --- | --- |
| Frozen | Public values stay as captured at publication. Authorization is still checked. | A release, board report or dated announcement |
| Scheduled | The worker refreshes approved sources within the pinned version. Select Hourly, Daily, Weekly or Custom with an integer interval from 15 to 10,080 minutes. | A public metric that needs periodic updates |
| Live | The signed-in reader's MJ viewer resolves eligible live blocks using their permissions. | Private, current data. Choose Authenticated or use the authenticated link in Both. `Live` is never a public Page snapshot policy. |

`ArtifactSnapshotRefreshJob` runs every five minutes. A scheduled update can therefore land about five minutes after its due time. Authorization runs independently of the refresh interval, including for Frozen content. Draft evidence stays inert. A changed source fingerprint requires reapproval. The worker keeps the last approved projection while authorization remains valid and avoids running the changed definition. Review the source and publish a new draft to approve the change.

A confirmed denial, superseded version or invalid signature withdraws the approval. Pausing a Page stops delivery and preserves the evidence. A failed lookup or an invalid widget registry increments `Failed` and leaves the existing approval and its expiry unchanged. The next healthy sweep retries. Delivery stops **ten minutes** after the last successful authorization, even if the worker is down. A Page resumed after that deadline needs a successful sweep before embeds reappear. Monitor the job's `Authorized`, `Refreshed`, `ReapprovalRequired`, `Withdrawn` and `Failed` counts. Alert on a missed sweep before the ten-minute limit.

### Deployment checklist

1. Use a secret manager to generate a high-entropy `MJ_FROZEN_BLOCK_HMAC_SECRET` with at least 32 UTF-8 bytes after trimming. Supply the same value to every publishing, delivery and worker process in this environment. Set a distinct, stable `MJ_ENVIRONMENT_ID` for each environment. The fallback is `DB_DATABASE`, then `default`.
2. The signer derives a 32-byte key with HKDF-SHA256, the environment ID as salt and `mj-pages-artifact-snapshot-v1` as the context. HMAC-SHA256 covers the canonical payload and its approval bindings. Missing or invalid configuration prevents capture and verification. Coordinate rotation across replicas and plan to re-sign nested frozen blocks and recapture affected Pages. Existing signatures become unusable after the switch.
3. Enable scheduled jobs and run a server with the `worker` or `all` role. Before polling starts, provision the job once using a configured server database provider.

```ts
import { WellKnownUserSource } from '@memberjunction/core';
import { ProvisionArtifactSnapshotRefresh } from '@memberjunction/server';

const owner = await WellKnownUserSource.Instance.GetSystemUser(provider);
if (!owner?.IsActive) throw new Error('An active scheduling system user is required.');
await ProvisionArtifactSnapshotRefresh(provider, owner);
```

The helper validates the existing job and type on subsequent runs and preserves a paused job. Resolve any conflicting registration before enabling the worker. Check **MJ Pages Artifact Snapshot Refresh** for UTC cron `0 */5 * * * *`, concurrency `Skip` and missed-run policy `RunOnce`. The first run is immediate. The system owner schedules the work. The signed publisher's current authority governs every projection.

## HTTP caching and withdrawal

The following profiles apply to Pages containing artifact embeds. The response writer owns CSP, cache headers and validators. Configure the CDN to key on the authoritative host and route, honor `Vary`, forward conditional requests, and bypass credentialed and personalized traffic. Keep the Page HTML and its CSP together. Disable edge rewrites of hashed inline content.

| Request | Origin response |
| --- | --- |
| Complete anonymous static rendering | Hash-based Content Security Policy (CSP), weak ETag and mandatory revalidation by default |
| Matching `If-None-Match` after successful publication and authorization checks | Bodyless `304 Not Modified` with the matching CSP, ETag, cache policy and `Vary` |
| Authenticated, personalized, attributed or dynamic response, or incomplete evidence | `private, no-store`, per-response nonce and no shared validator. An unavailable embed gets a generic placeholder. |

A typical static response uses these headers. The exact CSP hashes depend on the rendered bytes.

```http
Cache-Control: public, max-age=0, must-revalidate
ETag: W/"mjpage-<representation-digest>"
Vary: Authorization, Cookie, Origin, Accept-Encoding
X-Content-Type-Options: nosniff
```

Only a positive finite `PageVersion.Configuration.CacheTTLSeconds` opts into shared freshness. MJ floors and clamps it to 1–300 seconds. The stale-while-revalidate window is one fifth of that value, rounded down, up to 60 seconds. The maximum setting produces this header.

```http
Cache-Control: public, max-age=0, s-maxage=300, stale-while-revalidate=60
```

**To take content offline**, pause, archive or unpublish the Page. Every replica checks the committed state and current version on the next origin request, including requests carrying an old ETag. An opted-in shared cache can still serve previously approved HTML for the remaining freshness and stale windows, up to **360 seconds**. Purge it when immediate withdrawal at the edge matters. For publisher entitlement changes, add that window to the authorization delay. Previously downloaded bytes cannot be recalled.

Page media uses the API-mounted `/pages/_media/<PageVersionID>/<BlockID>` route and an approved asset selector where needed. Keep the configured MJAPI base path when proxying it. Bypass shared caching for media. The origin rechecks the binding on every request and approximately every five seconds during streaming. An old copy of the HTML cannot authorize a new stream.

## Embed chrome and presentation playback

| Chrome | Appearance |
| --- | --- |
| `content-only` | Frameless content. Default for slide slots and new public Page embeds. |
| `minimal` | Compact title, type and open action in the editing viewer. Default for new Doc embeds. |
| `full` | Full header and applicable editor controls. Existing Doc embeds without an explicit setting retain their prior appearance. |

Choose chrome per occurrence. An explicit frame override takes precedence over the block, then the slide or host default. **Unverified Snapshot**, access-denied and error messages remain visible even when all decorative chrome is hidden.

In the slide block inspector, configure **Autoplay Muted**, **Loop** and **Show Controls**. Controls are on by default, autoplay and loop are off. Browser autoplay policy still applies. Keep controls available when users need to start playback themselves.

Present freezes views, queries and tables. A separate pass checks authoritative Library types, versions and readable file bindings for Image, Video and Audio, including published Video or Audio Production outputs. Native media players use short-lived authorized URLs in a private, in-memory map keyed by occurrence. A speaker preview stays silent while the audience stage mounts its own player. Neither the frozen deck, PPTX, offline HTML nor BroadcastChannel messages carry media credentials. Slide changes and exit pause and detach the players.

## Threat model and guest grants

| Attack vector | Enforced boundary |
| --- | --- |
| Forged snapshots or swapped blocks | Verify signatures, active Page and version, exact occurrence, source bindings and freshness. Ambiguous, stale or withdrawn evidence is unavailable. |
| Privilege escalation during publishing or refresh | Require an active human publisher and current Page and artifact permissions. Recheck nested sources, restricted-data release authority and definition fingerprints. Worker identity cannot approve a release. |
| Data disclosure or active content in a projection | Apply explicit field lists and source eligibility before storage. Validate variants, sanitize supported content, isolate SVG and keep live data frozen during presentations. Authored media labels confer no access. |
| Cross-reader cache reuse or replay after withdrawal | Check authority before reuse, separate static and private response profiles, protect canonical metadata and headers, and bound optional shared caching. |
| A media grant used for another asset or after revocation | Bind each request to the exact approved file and publication or invite. Recheck active streams. Keep storage credentials, paths and signed URLs out of public models, exports and logs. |

Guest sharing is separate from a public Page. `ResolveGuestArtifactSnapshot` returns `HasGuestMedia` and `MediaKind`. The viewer calls the zero-argument `MintGuestMediaAccessToken` mutation. MJ derives the invite, inviter and output from the current session and returns an API stream URL of the form `/media/<fileID>?token=…`. The grant ends at the earliest of invite expiry, session expiry and four hours. A guest cannot choose another file or use this grant as an ordinary authenticated media token.

The guest shell mounts an image, inline video or audio player. If playback fails, it checks access again so revoked and expired links show the appropriate state. Revocation applies to the next request and to active delivery at the periodic authorization check. Redact query strings at the proxy, tracing and application layers. Record IDs, durations, outcome codes and counts. Exclude source rows, SQL, tokens, private URLs and secrets.

### Explorer hosting headers

Set the policy on the host serving **Explorer's HTML**. MJAPI response headers cannot set the document policy for a separately hosted Explorer. Start in report-only mode. Replace the example origins with the deployment's API and WebSocket origins and generate a fresh nonce per HTML response. Supply the same nonce to trusted scripts and Angular's style injection. Validate the sign-in flow, editors, approved frame origins, media and worker requirements before enforcing the policy.

```http
Content-Security-Policy-Report-Only: default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; script-src 'self' 'nonce-<nonce>'; style-src 'self' 'nonce-<nonce>'; connect-src 'self' https://api.example wss://api.example; img-src 'self' data: blob: https://api.example; media-src 'self' blob: https://api.example; worker-src 'self' blob:
Referrer-Policy: no-referrer
X-Content-Type-Options: nosniff
```

## Release checks and troubleshooting

1. Publish a Frozen block and a Scheduled block from the same version. Inspect the Page in an anonymous session and the Explorer link with a less privileged account. Confirm only approved values appear. Verify the worker completes two sweeps.
2. Request static HTML twice with the first ETag. Verify the second response is a bodyless 304 and the browser still applies the styles. Repeat with authenticated traffic and check for private delivery. Pause the Page and repeat the conditional request against the origin.
3. Play and seek a published cut, then revoke a guest link during playback. Check both an active stream and a new request. Present a slide containing a view and a video, advance and exit. Confirm silence on exit and inspect offline exports for absence of stream credentials.
4. For an unavailable block, check the published pointer, last successful sweep, signer configuration, approval state and source permissions. For a stalled refresh, inspect `ReapprovalRequired` and review the changed source. For a media failure, check the published child version, matching rendition, streaming driver and API base path.
5. Follow the [integration testing quickstart](INTEGRATION_TESTING_QUICKSTART.md) in an isolated environment. IT171 includes guest mint denial and an opt-in media lifecycle check. Set `RUN_MUTATION_TESTS=1` and `MJ_IT_GUEST_MEDIA_VERSION_ID` to a dedicated published media child version backed by streaming storage for the lifecycle check.
