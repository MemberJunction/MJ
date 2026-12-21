import { Component } from '@angular/core';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
  MEETINGS_RESOURCE_STYLES,
  MEETINGS_RESOURCE_TEMPLATE,
  MeetingsResource,
  type MeetResourceView,
} from './meetings-resource.component';

/**
 * Tree-shaking retention helper guaranteeing `MeetLibraryResource` keeps its `@RegisterClass` decorator across
 * production bundles (`startupExport` convention).
 */
export function LoadMeetLibraryResource(): void {
  void MeetLibraryResource;
}

/**
 * MJ Meet — **Library** (L3): every past meeting with its honest status and recap. A thin registration over the shared
 * Meet view (`MeetingsResource`) that always shows the Library, under its OWN driver class so Explorer's tab caching,
 * active-nav highlighting and the PiP's Return never confuse it with the Meetings tab.
 *
 * Registered via `@RegisterClass(BaseResourceComponent, 'MeetLibraryResource')`.
 */
@RegisterClass(BaseResourceComponent, 'MeetLibraryResource')
@Component({
  standalone: false,
  selector: 'mj-meet-library-resource',
  template: MEETINGS_RESOURCE_TEMPLATE,
  styles: MEETINGS_RESOURCE_STYLES,
})
export class MeetLibraryResource extends MeetingsResource {
  /** The Library resource always shows the Library, whatever its configuration says. */
  protected override ResolveInitialView(_configuration: { View?: string } | null | undefined): MeetResourceView {
    return 'library';
  }

  protected override get SourceDriverClass(): string {
    return 'MeetLibraryResource';
  }

  override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return this.ActiveMeeting?.Title || 'Library';
  }
}
