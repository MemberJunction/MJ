import type { ComponentType } from 'react';
import { RegisterClass } from '@memberjunction/global';
import { MobileLibraryScreen } from '@/library/MobileLibraryScreen';
import { BaseMobileResource, type MobileResourceProps } from './BaseMobileResource';

/**
 * @fileoverview Native mobile resource registrations for the `Library` MJ application.
 *
 * `MJ: Applications` declares:
 * - `Library` → `DriverClass: 'LibraryResource'` (default: Projects, Docs/Artifacts, Collections/Files)
 * - `File Browser` → `DriverClass: 'FileBrowserResource'` (opens Collections & Files tab directly)
 */

function HostedLibraryMainScreen(_props: MobileResourceProps) {
    return <MobileLibraryScreen InitialTab="projects" />;
}

function HostedLibraryFilesScreen(_props: MobileResourceProps) {
    return <MobileLibraryScreen InitialTab="collections" />;
}

/** The `Library` application's main workspace (`DriverClass: 'LibraryResource'`). */
@RegisterClass(BaseMobileResource, 'LibraryResource')
export class LibraryAppMobileResource extends BaseMobileResource {
    /** @inheritdoc */
    public get Component(): ComponentType<MobileResourceProps> {
        return HostedLibraryMainScreen;
    }

    /** @inheritdoc */
    public override get Title(): string | null {
        return 'Library';
    }
}

/** The `Library` application's File Browser tab (`DriverClass: 'FileBrowserResource'`). */
@RegisterClass(BaseMobileResource, 'FileBrowserResource')
export class FileBrowserAppMobileResource extends BaseMobileResource {
    /** @inheritdoc */
    public get Component(): ComponentType<MobileResourceProps> {
        return HostedLibraryFilesScreen;
    }

    /** @inheritdoc */
    public override get Title(): string | null {
        return 'Files & Collections';
    }
}

/**
 * Tree-shaking guard ensuring `@RegisterClass` side effects execute in production bundles.
 * Called from {@link ./registry.LoadHostedMobileResources}.
 */
export function LoadLibraryMobileResources(): void {
    void LibraryAppMobileResource;
    void FileBrowserAppMobileResource;
}
