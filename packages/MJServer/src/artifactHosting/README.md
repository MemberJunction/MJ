# MJ Pages artifact hosting

See the [engineering and operator guide](../../../../guides/MJ_PAGES_ARTIFACT_HOSTING_GUIDE.md) for the authoring workflow, threat model and release checks.

## Deployment

Configure the same `MJ_FROZEN_BLOCK_HMAC_SECRET` on every publishing, worker and delivery replica. Use at least 32 UTF-8 bytes. Set a distinct, stable `MJ_ENVIRONMENT_ID` per deployment. The signer uses the database name as a fallback. Secret or environment changes require fresh approval.

Enable scheduled jobs and run at least one MJServer instance in the `worker` or `all` role. Before the worker starts polling, run this once with a configured database provider in the deployment's server bootstrap.

```ts
import { WellKnownUserSource } from '@memberjunction/core';
import { ProvisionArtifactSnapshotRefresh } from '@memberjunction/server';

const owner = await WellKnownUserSource.Instance.GetSystemUser(provider);
if (!owner) throw new Error('Configure an active system user for scheduling.');
await ProvisionArtifactSnapshotRefresh(provider, owner);
```

The helper checks the job type, driver, owner and schedule on repeat runs. It preserves paused jobs. The job runs every five minutes in UTC. A snapshot becomes unavailable ten minutes after its last successful authorization. The scheduler owner has no authority to approve content.

## Publishing

`Pages.PublishArtifact` creates or updates a draft by default. Set `PublishImmediately` to publish through the Pages action. `Pages.CaptureArtifactSnapshots` accepts a draft and the SHA-256 digest of its sanitized spec serialized as canonical JSON with sorted object keys. Publication checks the draft again. Replacement blocks need distinct block IDs across the entire spec.

Specify `ApprovedColumns` by block ID. Prefix nested blocks with the parent block ID and a slash. Slide regions use `slideID/regionID/blockID`. Scheduled captures with a changed source fingerprint keep the last approved model and set the signed `ReapprovalRequired` flag. Review and publish a new draft to approve the new source.

Public workbooks support static cells. Whiteboard JSON is exported as a static SVG of the active page. Diagrams require a static SVG export. The media route serves those images with a sandbox CSP. Published files require a matching published rendition and a storage driver supporting ranged reads.

With no positive page cache TTL, shared caches must revalidate every document. Opting into shared caching allows a cached copy to remain visible for up to five minutes of freshness plus up to one minute of stale revalidation. Media always requires a fresh authorization check at the origin.
