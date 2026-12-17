import type { ComponentType } from 'react';
import type { PrimitiveDensity, PrimitiveTone, RowItemRole, SurfaceLevel } from '../core/index.js';
import type { ComponentSpecPrimitiveHostProps } from './types.js';

/** Multi-entity organization record in the ComponentSpec tracer fixture. */
export interface TracerOrganizationRecord {
  ID: string;
  Name: string;
  Tier: string;
}

/** Multi-entity member + role assignment record in the ComponentSpec tracer fixture. */
export interface TracerMembershipRecord {
  ID: string;
  OrganizationID: string;
  FullName: string;
  Email: string;
  RoleName: string;
  Status: 'Active' | 'Pending' | 'Suspended';
  Tone: PrimitiveTone;
  Disabled?: boolean;
}

/** Data payload for {@link WorkspaceOrgDirectorySpecComponent}. */
export interface WorkspaceOrgDirectoryData {
  Organization: TracerOrganizationRecord;
  Memberships: readonly TracerMembershipRecord[];
  SelectedMemberId: string | null;
  SurfaceLevel?: SurfaceLevel;
  Density?: PrimitiveDensity;
  ItemRole?: RowItemRole;
  OnSelectMember?: (memberId: string) => void;
}

/** User-authored sub-components map demonstrating `components` isolation from `props.primitives`. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type WorkspaceDirectoryUserComponents = {
  RoleBadge: ComponentType<{ RoleName: string; Tone?: string }>;
  /** Deliberately named `Surface` to prove `props.primitives.Surface` cannot be shadowed by `props.components`. */
  Surface?: ComponentType<{ label?: string }>;
};

/** Structural ComponentSpec metadata for the multi-entity tracer fixture (compatible with S0-Types). */
export const WORKSPACE_ORG_DIRECTORY_SPEC_METADATA = {
  name: 'WorkspaceOrgDirectoryTracer',
  title: 'Workspace Organization Directory',
  language: 'tsx' as const,
  erasableSyntaxOnly: true,
  dataRequirements: {
    entities: [
      { name: 'MJ: Organizations', permissionLevelNeeded: ['read'] as const },
      { name: 'MJ: Users', permissionLevelNeeded: ['read'] as const },
      { name: 'MJ: User Roles', permissionLevelNeeded: ['read'] as const },
    ],
  },
} as const;

/** Default user-authored RoleBadge sub-component passed via `props.components`. */
export function DefaultUserRoleBadge({ RoleName }: { RoleName: string }) {
  return <span className="mj-spec-role-badge">{RoleName}</span>;
}

/**
 * Multi-entity TSX ComponentSpec tracer component consuming host-supplied MJ UI Primitives
 * exclusively via `props.primitives` while rendering user sub-components via `props.components`.
 */
export function WorkspaceOrgDirectorySpecComponent(
  props: ComponentSpecPrimitiveHostProps<WorkspaceOrgDirectoryData, WorkspaceDirectoryUserComponents>,
) {
  const { primitives, components, data, callbacks } = props;
  const {
    Surface,
    SurfaceHeader,
    SurfaceBody,
    SurfaceFooter,
    Row,
    RowLeading,
    RowContent,
    RowTrailing,
    RovingGroup,
    StatTile,
  } = primitives;
  const RoleBadge = components.RoleBadge;
  const itemRole = data.ItemRole ?? 'option';
  const activeCount = data.Memberships.filter((m) => !m.Disabled).length;

  return (
    <Surface Level={data.SurfaceLevel ?? 'elevated'} Elevation="sm" Padding="md">
      <SurfaceHeader>
        <span>{data.Organization.Name}</span>
        <span>{data.Organization.Tier}</span>
      </SurfaceHeader>
      <SurfaceBody>
        <Surface Level="sunken" Interactive={true} Selected={true} Padding="sm">
          <span>Workspace Directory Summary (sunken well stays passive)</span>
        </Surface>
        <StatTile
          id="spec-active-members-tile"
          Level="sunken"
          Size="sm"
          Label="Active Members"
          Value={activeCount}
          FormattedDelta="+1 this week"
          Trend="up"
          Tone="success"
          BadgeText={data.Organization.Tier}
          IconName="user"
          SparklineValues={[1, 2, 2, activeCount]}
        />
        <RovingGroup role={itemRole === 'option' ? 'listbox' : 'menu'} aria-label={data.Organization.Name}>
          {data.Memberships.map((member) => {
            const isSelected = data.SelectedMemberId === member.ID;
            return (
              <Row
                key={member.ID}
                id={`spec-row-${member.ID}`}
                Interactive={true}
                ItemRole={itemRole}
                Density={data.Density ?? 'md'}
                Selected={isSelected}
                Disabled={Boolean(member.Disabled)}
                Tone={member.Tone}
                OnAfterSelect={() => {
                  data.OnSelectMember?.(member.ID);
                  callbacks?.OnSelectRecord?.('MJ: Users', member.ID);
                }}
              >
                <RowLeading>
                  <span>{member.Status}</span>
                </RowLeading>
                <RowContent>
                  <span>{member.FullName}</span>
                  <span>{member.Email}</span>
                </RowContent>
                <RowTrailing>
                  <RoleBadge RoleName={member.RoleName} Tone={member.Tone} />
                </RowTrailing>
              </Row>
            );
          })}
        </RovingGroup>
      </SurfaceBody>
      <SurfaceFooter>
        <span>{`${data.Memberships.length} workspace members`}</span>
      </SurfaceFooter>
    </Surface>
  );
}
