# vendor/

Tarballs that pnpm installs from this directory instead of downloading. A root `pnpm.overrides`
entry in [`package.json`](../package.json) points each package here, and `pnpm-lock.yaml` records
the tarball's sha512.

| File | Package | Published at | sha512 (as in `pnpm-lock.yaml`) |
|---|---|---|---|
| `xlsx-0.20.3.tgz` | `xlsx` 0.20.3 (SheetJS Community Edition, Apache-2.0) | `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` | `oLDq3jw7AcLqKWH2AhCpVTZl8mf6X2YReP+Neh0SJUzV/BdZYjth94tG5toiMB1PPrYtxOCfaoUCkvtuH+3AJA==` |

## Why `xlsx` is here

SheetJS publishes current versions only as a tarball on its own CDN, not on the npm registry.
pnpm 10.33 and 10.34 can write the lockfile entry of a tarball fetched by URL without its integrity
hash: a `--lockfile-only` run skips the download when the store already holds an entry for that
URL from an earlier `--lockfile-only` run, and a skipped download leaves no hash to record. Renovate
uses one store for every branch in a run, so most of its pull requests dropped the hash.

pnpm reads a local tarball and computes its hash on every run, so the entry cannot lose it.

The three `package.json` files that depend on `xlsx` still name the SheetJS URL. The override
applies only inside this repository; a consumer of the published `@memberjunction/ng-artifacts`
installs from the URL as before.

## Updating `xlsx`

1. Download the new tarball from `cdn.sheetjs.com` into this directory and delete the old one.
2. Change the URL in the three `package.json` files, and the file name in the root override.
3. Run `pnpm install --lockfile-only` and commit the tarball, the manifests and `pnpm-lock.yaml`.
4. Check the hash in `pnpm-lock.yaml` against one computed from a second download:
   `openssl dgst -sha512 -binary xlsx-<version>.tgz | base64`.

## Docker

An image that installs a package depending on `xlsx` must copy this directory before
`pnpm install`, next to `patches/`. The four `docker/regression` Dockerfiles do. A filtered install
whose packages do not use `xlsx` does not need it.
