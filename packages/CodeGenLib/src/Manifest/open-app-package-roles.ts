/**
 * Open App package roles, for the class-registration manifest's dependency walk.
 *
 * **The defect this exists for.** A server package can depend on a client package for a reason that
 * has nothing to do with running its code: `@mj-biz-apps/forms-server` depends on
 * `@mj-biz-apps/forms-ng` only so it can `require.resolve` the widget bundle that package ships. The
 * manifest walk followed every `dependencies` edge, so MJAPI's server manifest imported the Angular
 * classes of `forms-ng`, and MJAPI crashed at boot (`@memberjunction/ng-base-forms does not provide
 * an export named 'BaseFormComponent'`).
 *
 * **The rule.** An Open App declares which side each of its packages runs on — `packages.server`,
 * `packages.client`, `packages.shared` in its `mj-app.json`. A package an app declares CLIENT-only
 * (client, and not server or shared) is never entered through a package any app declares SERVER-side.
 * The edge is cut, not the package: a client host that depends on the client package directly, or
 * reaches it through other client packages, still scans it. Declared roles are facts about a package
 * name, so it does not matter which repo's `mj-app.json` states them.
 *
 * **Where roles come from.** Two sources, merged:
 * 1. Explicit lists the caller passes — the CLI passes mj.config `dynamicPackages` (`server` /
 *    `client`), which `mj app install` records for every installed app. This is what covers
 *    published installs, whose packages do not ship an `mj-app.json`.
 * 2. Every `mj-app.json` found by walking up from a package the walk visits — what covers a
 *    workspace or monorepo checkout, where the declaration sits at the app repo's root.
 *
 * @module @memberjunction/codegen-lib
 */

import fs from 'fs';
import path from 'path';

/** Package names per side, as an Open App declares them. */
export interface OpenAppPackageRoles {
    Server: readonly string[];
    Client: readonly string[];
    Shared?: readonly string[];
}

/** The `packages` block of an `mj-app.json`, as far as roles go. */
interface MjAppJsonPackages {
    server?: Array<{ name?: string }>;
    client?: Array<{ name?: string }>;
    shared?: Array<{ name?: string }>;
}

/** How far up from a package directory to look for its app's `mj-app.json`. */
const MAX_MJ_APP_JSON_LEVELS = 8;

function namesOf(entries: Array<{ name?: string }> | undefined): string[] {
    return (entries ?? []).map((e) => e.name).filter((n): n is string => typeof n === 'string' && n.length > 0);
}

/** The roles an `mj-app.json` declares, or null when the file is absent or unreadable. */
export function ReadMjAppJsonRoles(mjAppJsonPath: string): OpenAppPackageRoles | null {
    try {
        if (!fs.existsSync(mjAppJsonPath)) return null;
        const parsed = JSON.parse(fs.readFileSync(mjAppJsonPath, 'utf-8')) as { packages?: MjAppJsonPackages };
        const packages = parsed.packages ?? {};
        return { Server: namesOf(packages.server), Client: namesOf(packages.client), Shared: namesOf(packages.shared) };
    } catch {
        return null;
    }
}

/**
 * The merged role declarations the walk consults, growing as it discovers `mj-app.json` files.
 */
export class OpenAppRoleIndex {
    private readonly server = new Set<string>();
    private readonly client = new Set<string>();
    private readonly shared = new Set<string>();
    /** Directories already searched for an `mj-app.json` (each is searched once). */
    private readonly searchedDirs = new Set<string>();

    constructor(explicit?: OpenAppPackageRoles) {
        if (explicit) this.Add(explicit);
    }

    /** Merges one set of declarations in. */
    public Add(roles: OpenAppPackageRoles): void {
        for (const name of roles.Server) this.server.add(name);
        for (const name of roles.Client) this.client.add(name);
        for (const name of roles.Shared ?? []) this.shared.add(name);
    }

    /** Reads the `mj-app.json` of the app a package directory belongs to, if there is one. */
    public DiscoverFrom(packageDir: string): void {
        let dir = path.resolve(packageDir);
        for (let level = 0; level < MAX_MJ_APP_JSON_LEVELS; level++) {
            if (this.searchedDirs.has(dir)) return;
            this.searchedDirs.add(dir);
            const roles = ReadMjAppJsonRoles(path.join(dir, 'mj-app.json'));
            if (roles) {
                this.Add(roles);
                return;
            }
            const parent = path.dirname(dir);
            if (parent === dir) return;
            dir = parent;
        }
    }

    /** True when some app declares the package server-side. */
    public IsServerPackage(name: string): boolean {
        return this.server.has(name);
    }

    /** True when some app declares the package client-side and none declares it server-side or shared. */
    public IsClientOnlyPackage(name: string): boolean {
        return this.client.has(name) && !this.server.has(name) && !this.shared.has(name);
    }

    /**
     * Whether the walk must not follow `parentName → depName`: a server package's dependency on a
     * client-only package (an asset lookup, never code the server runs).
     */
    public IsServerToClientEdge(parentName: string, depName: string): boolean {
        return this.IsServerPackage(parentName) && this.IsClientOnlyPackage(depName);
    }
}
