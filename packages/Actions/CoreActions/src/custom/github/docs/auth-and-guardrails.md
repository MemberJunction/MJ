# GitHub Authentication, Credentials & Policy Guardrails

> [Core Actions Root](../../../../README.md) / [GitHub](../README.md) / **Auth & Guardrails**

Details the credential resolution chain, resilient REST client, and non-bypassable safety guardrails implemented across `github-app-auth.ts`, `github-credential-resolver.ts`, `github-client.ts`, and `base-github.action.ts`.

---

## 1. Credential Resolution Precedence (`github-credential-resolver.ts`)

`GitHubBaseAction` resolves authentication for each target `owner/repo` using `GitHubCredentialResolver`:

1. **Per-User 3LO OAuth (`UseUserDelegatedAuth = true` / `UseUserAuth = true`):** Resolves the calling user's personal GitHub token (`UserOAuth3LO:GitHub:<userId>`). Enables human-authorized operations such as merging PRs.
2. **GitHub App Installation Token (`github-app-auth.ts`):** Mints short-lived, repository-scoped installation access tokens via RS256 App JWT exchange (preferred for autonomous enterprise agents).
3. **GitHub Personal Access Token (PAT):** Loaded from the specified `CredentialID` / `CredentialName` / `CompanyID` record in `MJ: Credentials`.
4. **Environment Variable Fallback:** Falls back to configured environment tokens (`GITHUB_TOKEN` / `GH_TOKEN`) when no explicit MJ credential is bound.

---

## 2. Policy Guardrails

| Guardrail | Enforcement Point | Failure Behavior |
|---|---|---|
| **Repository Allowlist (`allowedRepositories`)** | `github-credential-resolver.ts` | Throws `GitHubRepoNotAllowedError` if the target `owner/repo` is outside the credential's allowlist |
| **Protected Branches** | `GitHubRestClient` / commit actions | Blocks direct commits to `main`, `master`, `next`, `production`, and the repository's default branch via `GitHubPolicyError('PROTECTED_BRANCH')` |
| **App-Token-Never-Merges** | `GitHubMergePullRequestAction` | Autonomous `GitHub App` or default `GitHub PAT` credentials are blocked from merging (`MERGE_NOT_ALLOWED`) unless `allowMerge: true` is explicitly configured on the credential or human `UseUserAuth: true` is used |
| **Default Draft PR Mode** | `GitHubCommitFilesAndCreatePRAction` | Defaults `Draft` to the credential's `defaultPRMode` (typically `true`) so human reviewers stay in control |
| **Large File Blob Fallback** | Git Data API commit helper | Automatically falls back to `createBlob` for files larger than 1 MB |

---

## 3. Typed Client Errors (`github-client.ts`)

`GitHubRestClient` classifies API failures into structured error subclasses mapped by `GitHubBaseAction` to stable action `ResultCode` values:

| Error Class | Mapped Result Code |
|---|---|
| `GitHubRateLimitError` | `RATE_LIMITED` |
| `GitHubAuthError` | `AUTH_ERROR` |
| `GitHubNotFoundError` | `NOT_FOUND` |
| `GitHubPolicyError` / `GitHubRepoNotAllowedError` | Policy-specific code (`PROTECTED_BRANCH`, `MERGE_NOT_ALLOWED`, etc.) |
| `GitHubRequestError` | `ERROR` |

---

## Navigation

- [Back to GitHub README](../README.md)
- [GitHub Engineering Workflows Skill](../SKILL.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
