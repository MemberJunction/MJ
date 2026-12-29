import {
  ChangeDetectionStrategy,
  Component,
  ViewEncapsulation,
  input,
  output,
} from '@angular/core'; // mj-ui-layers-allow: optional ./angular tracer subpath binding isolated from L0 ./core
import {
  MJSurfaceBodyDirective,
  MJSurfaceComponent,
  MJSurfaceFooterDirective,
  MJSurfaceHeaderDirective,
} from './surface.component.js';
import {
  MJRowComponent,
  MJRowContentDirective,
  MJRowLeadingDirective,
  MJRowTrailingDirective,
} from './row.component.js';
import type { PrimitiveDensity, PrimitiveTone, RowItemRole, SurfaceLevel } from '../core/index.js';

/** Workspace member item rendered by the Angular 21 control-flow tracer list. */
export interface AngularWorkspaceMemberItem {
  Id: string;
  FullName: string;
  RoleTitle: string;
  StatusLabel: string;
  Tone: PrimitiveTone;
  Disabled?: boolean;
}

/**
 * Angular 21 tracer composite exercising `@if`, `@for`, and `@switch` modern template syntax
 * over `mj-surface` and `mj-row`.
 */
@Component({
  selector: 'mj-workspace-member-surface',
  standalone: true,
  imports: [
    MJSurfaceComponent,
    MJSurfaceHeaderDirective,
    MJSurfaceBodyDirective,
    MJSurfaceFooterDirective,
    MJRowComponent,
    MJRowLeadingDirective,
    MJRowContentDirective,
    MJRowTrailingDirective,
  ],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-surface [Level]="Level()" [Elevation]="Elevation()" [Padding]="Padding()">
      <div mjSurfaceHeader>
        <span>{{ OrganizationName() }}</span>
        @if (Members().length > 0) {
          <span>{{ Members().length }} members</span>
        }
      </div>
      <div mjSurfaceBody role="listbox" [attr.aria-label]="OrganizationName()">
        @for (member of Members(); track member.Id) {
          <mj-row
            [Interactive]="true"
            [ItemRole]="ItemRole()"
            [Density]="Density()"
            [Selected]="SelectedMemberId() === member.Id"
            [Disabled]="!!member.Disabled"
            [Tone]="member.Tone"
            (AfterSelect)="MemberSelected.emit(member.Id)"
          >
            <span mjRowLeading>
              @switch (member.Tone) {
                @case ('success') {
                  <span>ACTIVE</span>
                }
                @case ('warning') {
                  <span>PENDING</span>
                }
                @default {
                  <span>MEMBER</span>
                }
              }
            </span>
            <span mjRowContent>
              <span>{{ member.FullName }}</span>
              <span>{{ member.RoleTitle }}</span>
            </span>
            <span mjRowTrailing>{{ member.StatusLabel }}</span>
          </mj-row>
        } @empty {
          <mj-row [Interactive]="false">
            <span mjRowContent>No workspace members assigned.</span>
          </mj-row>
        }
      </div>
      @if (FooterSummary()) {
        <div mjSurfaceFooter>{{ FooterSummary() }}</div>
      }
    </mj-surface>
  `,
})
export class MJWorkspaceMemberSurfaceComponent {
  public readonly OrganizationName = input<string>('Workspace');
  public readonly Level = input<SurfaceLevel>('elevated');
  public readonly Elevation = input<string>('sm');
  public readonly Padding = input<string>('md');
  public readonly Density = input<PrimitiveDensity>('md');
  public readonly ItemRole = input<RowItemRole>('option');
  public readonly SelectedMemberId = input<string | null>(null);
  public readonly FooterSummary = input<string | null>(null);
  public readonly Members = input<readonly AngularWorkspaceMemberItem[]>([]);

  public readonly MemberSelected = output<string>();
}
