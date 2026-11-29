import '@angular/compiler'; // mj-ui-layers-allow: G6 Playwright browser harness exercises ./angular tracer binding
import { ChangeDetectionStrategy, Component, signal } from '@angular/core'; // mj-ui-layers-allow: G6 Playwright browser harness exercises ./angular tracer binding
import { bootstrapApplication } from '@angular/platform-browser'; // mj-ui-layers-allow: G6 Playwright browser harness exercises ./angular tracer binding
import { provideZonelessChangeDetection } from '@angular/core'; // mj-ui-layers-allow: G6 Playwright browser harness exercises ./angular tracer binding
import { createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  MJSurfaceBodyDirective,
  MJSurfaceComponent,
  MJSurfaceFooterDirective,
  MJSurfaceHeaderDirective,
  MJWorkspaceMemberSurfaceComponent,
  type AngularWorkspaceMemberItem,
} from '../../../dist/angular/index.js';
import {
  Row,
  RowContent,
  RowLeading,
  RowTrailing,
  RovingGroup,
  Surface,
  SurfaceBody,
  SurfaceFooter,
  SurfaceHeader,
} from '../../../dist/react/index.js';
import {
  CreateComponentSpecPrimitiveHostProps,
  DefaultUserRoleBadge,
  WorkspaceOrgDirectorySpecComponent,
  type WorkspaceDirectoryUserComponents,
  type WorkspaceOrgDirectoryData,
} from '../../../dist/component-spec/index.js';

const SHARED_MEMBERS = [
  {
    ID: 'mem-101',
    OrganizationID: 'org-acme-001',
    FullName: 'Ada Lovelace',
    Email: 'ada@acme.example',
    RoleName: 'Workspace Owner',
    Status: 'Active' as const,
    Tone: 'success' as const,
    Disabled: false,
  },
  {
    ID: 'mem-102',
    OrganizationID: 'org-acme-001',
    FullName: 'Grace Hopper',
    Email: 'grace@acme.example',
    RoleName: 'Platform Architect',
    Status: 'Pending' as const,
    Tone: 'warning' as const,
    Disabled: false,
  },
  {
    ID: 'mem-103',
    OrganizationID: 'org-acme-001',
    FullName: 'Alan Turing',
    Email: 'alan@acme.example',
    RoleName: 'Security Auditor',
    Status: 'Suspended' as const,
    Tone: 'error' as const,
    Disabled: true,
  },
];

@Component({
  selector: 'mj-g6-angular-harness',
  standalone: true,
  imports: [
    MJSurfaceComponent,
    MJSurfaceHeaderDirective,
    MJSurfaceBodyDirective,
    MJSurfaceFooterDirective,
    MJWorkspaceMemberSurfaceComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-surface id="ng-outer-surface" Level="elevated" Elevation="sm" Padding="md">
      <div mjSurfaceHeader>
        <span>Angular 21 Surface</span>
        <span>v21</span>
      </div>
      <div mjSurfaceBody>
        <mj-surface id="ng-nested-sunken" Level="sunken" [Interactive]="true" [Selected]="true" Padding="sm">
          <span>Nested Sunken Well (stays passive and isolated from outer Tier 3 overrides)</span>
        </mj-surface>
        <mj-workspace-member-surface
          OrganizationName="Acme Enterprise (Angular)"
          [Members]="Members"
          [SelectedMemberId]="SelectedId()"
          FooterSummary="3 workspace members"
          (MemberSelected)="SelectedId.set($event)"
        />
      </div>
      <div mjSurfaceFooter>
        <span>Surface Footer</span>
      </div>
    </mj-surface>
  `,
})
class AngularHarnessAppComponent {
  public readonly SelectedId = signal<string>('mem-101');
  public readonly Members: readonly AngularWorkspaceMemberItem[] = SHARED_MEMBERS.map((m) => ({
    Id: m.ID,
    FullName: m.FullName,
    RoleTitle: m.RoleName,
    StatusLabel: m.Status,
    Tone: m.Tone,
    Disabled: m.Disabled,
  }));
}

function PlainReactHarnessApp() {
  const [selectedId, setSelectedId] = useState<string>('mem-101');
  return createElement(
    Surface,
    { id: 'react-outer-surface', Level: 'elevated', Elevation: 'sm', Padding: 'md' },
    createElement(
      SurfaceHeader,
      null,
      createElement('span', null, 'Plain Web React Surface'),
      createElement('span', null, 'React Aria'),
    ),
    createElement(
      SurfaceBody,
      null,
      createElement(
        Surface,
        { id: 'react-nested-sunken', Level: 'sunken', Interactive: true, Selected: true, Padding: 'sm' },
        'Nested Sunken Well (React)',
      ),
      createElement(
        RovingGroup,
        { role: 'listbox', 'aria-label': 'Acme Enterprise (React)' },
        ...SHARED_MEMBERS.map((m) =>
          createElement(
            Row,
            {
              key: m.ID,
              id: `react-row-${m.ID}`,
              Interactive: true,
              ItemRole: 'option',
              Selected: selectedId === m.ID,
              Disabled: m.Disabled,
              Tone: m.Tone,
              OnAfterSelect: () => setSelectedId(m.ID),
            },
            createElement(RowLeading, null, m.Status),
            createElement(
              RowContent,
              null,
              createElement('span', null, m.FullName),
              createElement('span', null, m.RoleName),
            ),
            createElement(RowTrailing, null, m.Email),
          ),
        ),
      ),
    ),
    createElement(SurfaceFooter, null, '3 workspace members'),
  );
}

function ComponentSpecHarnessApp() {
  const [selectedId, setSelectedId] = useState<string>('mem-101');
  const CollidingUserSurface = () =>
    createElement('div', { 'data-testid': 'colliding-user-surface' }, 'COLLIDED');

  const hostProps = CreateComponentSpecPrimitiveHostProps<WorkspaceOrgDirectoryData, WorkspaceDirectoryUserComponents>({
    Data: {
      Organization: {
        ID: 'org-acme-001',
        Name: 'Acme Enterprise (ComponentSpec Primitives Prop)',
        Tier: 'Enterprise',
      },
      Memberships: SHARED_MEMBERS,
      SelectedMemberId: selectedId,
      SurfaceLevel: 'elevated',
      Density: 'md',
      ItemRole: 'option',
      OnSelectMember: (id) => setSelectedId(id),
    },
    Components: {
      RoleBadge: DefaultUserRoleBadge,
      Surface: CollidingUserSurface,
    },
  });

  return createElement(WorkspaceOrgDirectorySpecComponent, hostProps);
}

async function mountHarnesses(): Promise<void> {
  // Verify Object.prototype.hasOwnProperty.call safety on null-prototype objects
  const nullProto: Record<string, string> = Object.create(null);
  nullProto['ok'] = '1';
  if (!Object.prototype.hasOwnProperty.call(nullProto, 'ok')) {
    throw new Error('hasOwnProperty guard failed');
  }

  await bootstrapApplication(AngularHarnessAppComponent, {
    providers: [provideZonelessChangeDetection()],
  });

  const reactRootEl = document.getElementById('react-root');
  if (reactRootEl) {
    createRoot(reactRootEl).render(createElement(PlainReactHarnessApp));
  }

  const specRootEl = document.getElementById('component-spec-root');
  if (specRootEl) {
    createRoot(specRootEl).render(createElement(ComponentSpecHarnessApp));
  }

  document.body.dataset['harnessReady'] = 'true';
}

void mountHarnesses();
