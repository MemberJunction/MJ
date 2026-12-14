# GitHub Engineering Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/github/`)

14 compound, LLM-ergonomic GitHub actions for repository discovery, code search, atomic multi-file Git Data API commits, pull request lifecycle & review, issue triage, and GitHub Actions CI/CD log diagnostics. All actions extend `GitHubBaseAction` (`base-github.action.ts`).

---

## Deep-Dives & Agent Skill

| Resource | Purpose |
|---|---|
| **[Auth, Credentials & Guardrails](./docs/auth-and-guardrails.md)** | GitHub App JWT/installation tokens, PAT, 3LO per-user OAuth, repo allowlists, protected-branch & App-Token-Never-Merges enforcement, error classes |
| **[GitHub Engineering Workflows Skill](./SKILL.md)** | Agent-facing decision guide for choosing between MJ GitHub Actions, Sandbox CLI, and GitHub MCP |

---

## Action Catalog (14 actions)

All actions accept common credential & target parameters inherited from `GitHubBaseAction`: `Repository` (`"owner/repo"` or URL) or `Owner` + `Repo`, plus optional `CredentialID`, `CredentialName`, `CompanyID`, `UseUserDelegatedAuth` / `UseUserAuth`.

| Action Name | Class Name | Key Parameters | Outputs / Notes |
|---|---|---|---|
| `GitHub - Get Repository Context` | `GitHubGetRepositoryContextAction` | `Repository` | `RepositoryContext`, `DefaultBranch` — preflight snapshot (branch, languages, topics, top-level tree, README preview, releases) |
| `GitHub - List Repository Tree` | `GitHubListRepositoryTreeAction` | `Repository`, `Ref`, `PathPrefix`, `Glob`, `MaxDepth`, `Limit` | `Tree`, `Entries` — filtered recursive tree listing |
| `GitHub - Read Repository File` | `GitHubReadRepositoryFileAction` | `Repository`, `Path` or `Paths`, `Ref`, `StartLine`, `EndLine` | `Files`, `Content`, `Sha` — single or multi-file read with optional line slicing |
| `GitHub - Search Code` | `GitHubSearchCodeAction` | `Query`, `Repository` / `Owner`, `PerPage` | `SearchResults`, `TotalCount` — code search with match fragments |
| `GitHub - Commit Files and Create PR` | `GitHubCommitFilesAndCreatePRAction` | `Repository`, `Branch` (`HeadBranch`), `CommitMessage`, `Files` (`[{ path, content, encoding?, delete? }]`), `PRTitle`, `PRBody`, `BaseBranch`, `Draft`, `Labels`, `Assignees`, `Reviewers` | `CommitResult`, `PullRequest`, `PullNumber`, `PullRequestUrl`, `CommitSha`, `CommitUrl` — atomic Git Data API multi-file commit + PR |
| `GitHub - Commit Files to Branch` | `GitHubCommitFilesToBranchAction` | `Repository`, `Branch`, `Message`, `Files`, `BaseBranch`, `CreateBranch`, `AllowProtectedBranch` | `CommitResult`, `CommitSha`, `CommitUrl` — atomic commit to feature branch |
| `GitHub - Get Pull Request Context` | `GitHubGetPullRequestContextAction` | `Repository`, `PullNumber`, `IncludePatches` | `PullRequestContext`, `CheckRuns` — metadata, diffs, reviews, inline comments, CI checks |
| `GitHub - Create Pull Request` | `GitHubCreatePullRequestAction` | `Repository`, `HeadBranch`, `Base`, `Title`, `Body`, `Draft` | `PullRequest`, `PullNumber`, `PullRequestUrl` |
| `GitHub - Submit Pull Request Review` | `GitHubSubmitPullRequestReviewAction` | `Repository`, `PullNumber`, `Event` (`COMMENT` \| `APPROVE` \| `REQUEST_CHANGES`), `Body`, `Comments` | `Review`, `ReviewId` — formal review with optional inline diff comments |
| `GitHub - Merge Pull Request` | `GitHubMergePullRequestAction` | `Repository`, `PullNumber`, `MergeMethod` (`squash` \| `merge` \| `rebase`) | `MergeResult` — enforces **App-Token-Never-Merges** guardrail (`MERGE_NOT_ALLOWED`) |
| `GitHub - Search Issues and PRs` | `GitHubSearchIssuesAndPRsAction` | `Query`, `Repository` / `Owner`, `PerPage` | `SearchResults`, `TotalCount` |
| `GitHub - Create or Update Issue` | `GitHubCreateOrUpdateIssueAction` | `Repository`, `IssueNumber` (optional), `Title`, `Body`, `State`, `Labels`, `Assignees` | Creates new issue or updates existing issue |
| `GitHub - Add Issue or PR Comment` | `GitHubAddCommentAction` | `Repository`, `IssueNumber`, `Body` | Posts Markdown comment on issue or PR |
| `GitHub - Get Workflow Run and Logs` | `GitHubGetWorkflowRunAndLogsAction` | `Repository`, `RunId`, `MaxLogCharsPerJob`, workflow dispatch / rerun-failed options | Extracts failed job/step logs or triggers `rerun-failed` / `dispatch` |

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const ctx = await ActionEngineServer.Instance.RunAction({
    ActionName: 'GitHub - Get Repository Context',
    Params: [{ Name: 'Repository', Value: 'MemberJunction/MJ' }],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
- [Auth, Credentials & Guardrails](./docs/auth-and-guardrails.md)
- [GitHub Engineering Workflows Skill](./SKILL.md)
