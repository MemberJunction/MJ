/**
 * Open App source backed by a GitHub repository.
 */
import semver from 'semver';
import {
    FetchManifestFromGitHub,
    FetchManifestAtRef,
    DownloadMigrations,
    DownloadMigrationsAtRef,
    ValidateGitHubTag,
    ValidateGitHubRef,
    GetLatestVersion,
    DescribeUnresolvedVersion,
    ListGitHubReleases,
    ListGitHubTags,
    type GitHubClientOptions,
    type GitRefValidationResult,
    type ManifestFetchResult,
    type MigrationDownloadResult,
} from '../github/github-client.js';
import type { MJAppManifest } from '../manifest/manifest-schema.js';
import type { VersionStrategy } from '../install/package-manager.js';
import type { OpenAppSource, SourceContext, VersionValidationResult } from './open-app-source.js';

/**
 * Reads an Open App from a GitHub repository. Versions are git tags and releases; files are read
 * at the tag for the requested version, or at a raw git ref (branch/tag/SHA) when `Ref` is set.
 */
export class GitHubAppSource implements OpenAppSource {
    public readonly Locator: string;
    public readonly Subpath: string | undefined;
    public readonly Ref: string | undefined;
    /** Undefined: the app's packages use the configured version strategy. */
    public readonly PackageVersionStrategy: VersionStrategy | undefined = undefined;
    private readonly options: GitHubClientOptions;
    private readonly appName: string | undefined;

    /**
     * @param locator - GitHub repository URL
     * @param context - Authentication, the app's folder in the repository, optional git ref, and the app name used to find its tags
     */
    public constructor(locator: string, context: SourceContext) {
        this.Locator = locator;
        this.Subpath = context.Subpath;
        this.Ref = context.Ref;
        this.options = context.GitHubOptions;
        this.appName = context.AppName;
    }

    public FetchManifest(version?: string): Promise<ManifestFetchResult> {
        if (version === undefined && this.Ref !== undefined) {
            return FetchManifestAtRef(this.Locator, this.Ref, this.options, this.Subpath);
        }
        return FetchManifestFromGitHub(this.Locator, version, this.options, this.Subpath, this.appName);
    }

    public CopySqlDirectory(directory: string, version: string | undefined, targetDir: string): Promise<MigrationDownloadResult> {
        if (version === undefined && this.Ref !== undefined) {
            return DownloadMigrationsAtRef(this.Locator, this.Ref, directory, targetDir, this.options, this.Subpath);
        }
        return DownloadMigrations(this.Locator, version, directory, targetDir, this.options, this.Subpath, this.appName);
    }

    public ValidateVersion(version: string): Promise<VersionValidationResult> {
        return ValidateGitHubTag(this.Locator, version, this.options, this.Subpath, this.appName);
    }

    public ValidateRef(ref: string): Promise<GitRefValidationResult> {
        return ValidateGitHubRef(this.Locator, ref, this.options);
    }

    public GetLatestVersion(): Promise<string | null> {
        return GetLatestVersion(this.Locator, this.options, this.Subpath, this.appName);
    }

    public DescribeUnresolvedVersion(): Promise<string> {
        return DescribeUnresolvedVersion(this.Locator, this.options, this.Subpath);
    }

    /** Returns the non-draft release tags and the version tags, without a leading `v`, that are valid semver. */
    public async ListVersions(): Promise<string[]> {
        const isMultiApp = Boolean(this.Subpath);
        const [releases, tags] = await Promise.all([
            isMultiApp ? Promise.resolve([]) : ListGitHubReleases(this.Locator, this.options),
            ListGitHubTags(this.Locator, this.options, this.Subpath, this.appName),
        ]);
        const tagNames = [...(releases ?? []).filter((r) => !r.Draft).map((r) => r.TagName), ...(tags ?? [])];
        return [...new Set(tagNames.map((t) => t.replace(/^v/, '')).filter((v) => semver.valid(v) != null))];
    }

    /**
     * Returns a source for the manifest's repository, in the same folder, preserving any pinned
     * git ref and finding tags by the manifest name.
     */
    public ForManifest(manifest: Pick<MJAppManifest, 'name' | 'repository'>): OpenAppSource {
        return new GitHubAppSource(manifest.repository, {
            GitHubOptions: this.options,
            Subpath: this.Subpath,
            AppName: manifest.name,
            Ref: this.Ref,
        });
    }
}
