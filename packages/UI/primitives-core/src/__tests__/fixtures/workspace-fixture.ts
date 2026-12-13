import type { PrimitiveDensity, PrimitiveTone, RowItemRole, SurfaceLevel } from '../../core/index.js';
import type { TracerMembershipRecord, TracerOrganizationRecord } from '../../component-spec/index.js';

/** Multi-entity organization + membership + role + permission fixture shared across all 4 bindings (G3). */
export interface WorkspaceParityFixture {
  Organization: TracerOrganizationRecord;
  Memberships: readonly TracerMembershipRecord[];
  SelectedMemberId: string;
  SurfaceLevel: SurfaceLevel;
  Density: PrimitiveDensity;
  ItemRole: RowItemRole;
}

export const WORKSPACE_PARITY_FIXTURE: WorkspaceParityFixture = {
  Organization: {
    ID: 'org-acme-001',
    Name: 'Acme Enterprise Engineering',
    Tier: 'Enterprise',
  },
  Memberships: [
    {
      ID: 'mem-101',
      OrganizationID: 'org-acme-001',
      FullName: 'Ada Lovelace',
      Email: 'ada@acme.example',
      RoleName: 'Workspace Owner',
      Status: 'Active',
      Tone: 'success',
      Disabled: false,
    },
    {
      ID: 'mem-102',
      OrganizationID: 'org-acme-001',
      FullName: 'Grace Hopper',
      Email: 'grace@acme.example',
      RoleName: 'Platform Architect',
      Status: 'Pending',
      Tone: 'warning',
      Disabled: false,
    },
    {
      ID: 'mem-103',
      OrganizationID: 'org-acme-001',
      FullName: 'Alan Turing',
      Email: 'alan@acme.example',
      RoleName: 'Security Auditor',
      Status: 'Suspended',
      Tone: 'error',
      Disabled: true,
    },
  ],
  SelectedMemberId: 'mem-101',
  SurfaceLevel: 'elevated',
  Density: 'md',
  ItemRole: 'option',
};

export interface SurfaceStateCase {
  Label: string;
  Level: SurfaceLevel;
  Elevation: string;
  Interactive: boolean;
  Selected: boolean;
  Hovered: boolean;
  Padding: string;
  Radius: string;
  Tone: PrimitiveTone;
  VisualRole: string;
}

export const CROSS_SURFACE_CASES: readonly SurfaceStateCase[] = [
  {
    Label: 'elevated-selected',
    Level: 'elevated',
    Elevation: 'sm',
    Interactive: true,
    Selected: true,
    Hovered: false,
    Padding: 'md',
    Radius: 'surface',
    Tone: 'neutral',
    VisualRole: 'surface',
  },
  {
    Label: 'sunken-suppressed',
    Level: 'sunken',
    Elevation: 'none',
    Interactive: true,
    Selected: true,
    Hovered: true,
    Padding: 'sm',
    Radius: 'control',
    Tone: 'info',
    VisualRole: 'surface',
  },
  {
    Label: 'custom-axis-plum',
    Level: 'glass',
    Elevation: 'lg',
    Interactive: true,
    Selected: false,
    Hovered: true,
    Padding: 'lg',
    Radius: 'pill',
    Tone: 'plum',
    VisualRole: 'callout',
  },
];
