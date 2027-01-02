import { useState } from 'react';
import type {
  BindingRequestCardModel,
  BindingRequestPhase,
  BindingTargetDescriptor,
  ConnectedAccountDescriptor,
  TargetBindingState,
} from '@memberjunction/connected-accounts-core';
import {
  MJBindingRequestCard,
  MJBindingRequestDialog,
  MJBindingRequestDrawer,
} from '@memberjunction/connected-accounts-react';

const M365_SCOPES = [
  { Scope: 'Mail.Read', Label: 'Read Mail', Description: 'Read messages in your inbox and folders.' },
  { Scope: 'Calendars.Read', Label: 'Read Calendar', Description: 'View today and upcoming calendar events.' },
  { Scope: 'Mail.Send', Label: 'Send Mail', Description: 'Send email messages on your behalf.' },
  { Scope: 'Calendars.ReadWrite', Label: 'Manage Calendar', Description: 'Create, reschedule, and cancel meetings.' },
];

const PEPPER: BindingTargetDescriptor = {
  Id: 'agent-pepper',
  Kind: 'agent',
  Name: 'Pepper',
  Subtitle: 'Chief of Staff (Personal)',
  IsPersonal: true,
};

const INBOX_APP: BindingTargetDescriptor = {
  Id: 'app-inbox',
  Kind: 'application',
  Name: 'Unified Inbox',
  Subtitle: 'Application',
};

const CONNECTED_ACCOUNT: ConnectedAccountDescriptor = {
  AccountId: 'acct-m365-1',
  AccountTypeId: 'type-m365',
  ProviderName: 'Microsoft 365',
  ProviderCode: 'microsoft365',
  IdentitySummary: 'alex.morgan@northstar.example',
  Status: 'Connected',
  AvailableScopes: M365_SCOPES,
};

type DemoPresetKey =
  | 'ready_to_bind'
  | 'expand_scopes'
  | 'reconnect_required'
  | 'connect_and_bind'
  | 'org_disabled'
  | 'bound';

function buildPresetModel(
  preset: DemoPresetKey,
  crossPrincipal: boolean,
  isOrgAdmin: boolean,
): BindingRequestCardModel {
  const base: BindingRequestCardModel = {
    Principal: PEPPER,
    Provider: {
      AccountTypeId: 'type-m365',
      ProviderCode: 'microsoft365',
      ProviderName: 'Microsoft 365',
      IsEnabledForOrg: preset !== 'org_disabled',
      AvailableScopes: M365_SCOPES,
    },
    ExistingAccount:
      preset === 'connect_and_bind'
        ? null
        : {
            ...CONNECTED_ACCOUNT,
            Status: preset === 'reconnect_required' ? 'Expired' : 'Connected',
            GrantedScopes:
              preset === 'expand_scopes' ? ['Mail.Read', 'Calendars.Read'] : M365_SCOPES.map((s) => s.Scope),
            LastError:
              preset === 'reconnect_required'
                ? 'Refresh token expired — reconnect to resume.'
                : null,
          },
    ExistingBinding:
      preset === 'expand_scopes'
        ? {
            AccountId: CONNECTED_ACCOUNT.AccountId,
            TargetId: PEPPER.Id,
            Kind: 'agent',
            BindingId: 'bind-pepper-1',
            IsBound: true,
            IsEnabled: true,
            AllowedScopes: ['Mail.Read', 'Calendars.Read'],
          }
        : preset === 'bound'
          ? {
              AccountId: CONNECTED_ACCOUNT.AccountId,
              TargetId: PEPPER.Id,
              Kind: 'agent',
              BindingId: 'bind-pepper-1',
              IsBound: true,
              IsEnabled: true,
              AllowedScopes: ['Mail.Read', 'Calendars.Read', 'Mail.Send'],
            }
          : null,
    RequestedScopes: ['Mail.Read', 'Calendars.Read', 'Mail.Send'],
    Reason: 'Read your inbox and calendar to prepare your morning executive briefing, and optionally send approved follow-ups.',
    CurrentUserIsOrgAdmin: isOrgAdmin,
    CrossPrincipalWarning: crossPrincipal
      ? { RequestingAgentName: 'Sage' }
      : null,
    ContinueLabel: 'Continue with Pepper',
  };
  return base;
}

/**
 * Interactive L1R showcase demonstrating all 3 Universal Binding Request Card wrappers
 * (`<MJBindingRequestCard />`, `<MJBindingRequestDialog />`, `<MJBindingRequestDrawer />`)
 * and all 4+1 Smart States powered by `@memberjunction/connected-accounts-core`.
 */
export function BindingRequestShowcasePanel() {
  const [preset, setPreset] = useState<DemoPresetKey>('ready_to_bind');
  const [crossPrincipal, setCrossPrincipal] = useState(false);
  const [isOrgAdmin, setIsOrgAdmin] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [lastEvent, setLastEvent] = useState<string>('Ready — pick any 4+1 state or open a wrapper.');
  const [overrideModel, setOverrideModel] = useState<BindingRequestCardModel | null>(null);

  const model = overrideModel ?? buildPresetModel(preset, crossPrincipal, isOrgAdmin);

  const selectPreset = (next: DemoPresetKey) => {
    setPreset(next);
    setOverrideModel(null);
    setLastEvent(`Switched preview state to ${next}.`);
  };

  const handlePrimaryAction = async (args: {
    Phase: BindingRequestPhase;
    SelectedScopes: readonly string[];
  }) => {
    const nextModel: BindingRequestCardModel = {
      ...model,
      Provider: { ...model.Provider, IsEnabledForOrg: true },
      ExistingAccount: {
        ...CONNECTED_ACCOUNT,
        Status: 'Connected',
        GrantedScopes: [...args.SelectedScopes],
      },
      ExistingBinding: {
        AccountId: CONNECTED_ACCOUNT.AccountId,
        TargetId: model.Principal.Id,
        Kind: model.Principal.Kind,
        BindingId: 'bind-live-1',
        IsBound: true,
        IsEnabled: true,
        AllowedScopes: [...args.SelectedScopes],
      },
    };
    setOverrideModel(nextModel);
    setLastEvent(`Approved (${args.Phase}): bound ${args.SelectedScopes.join(', ')}`);
    return { Success: true, UpdatedModel: nextModel };
  };

  const drawerBindings: TargetBindingState[] = model.ExistingBinding
    ? [model.ExistingBinding]
    : [];

  return (
    <section
      className="brc-showcase-panel"
      aria-label="Universal Binding Request Card Showcase"
      data-testid="binding-request-showcase"
      style={{ padding: '20px 24px', display: 'flex', flexDirection: 'column', gap: '16px', overflow: 'auto', flex: 1 }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: 'var(--mj-text-primary)' }}>
            Universal Binding Request Card (L0 → L1 → L1R)
          </h2>
          <p style={{ margin: '4px 0 0', fontSize: '13px', color: 'var(--mj-text-secondary)' }}>
            One L1 controller mounted across Inline Card, Modal Dialog, and Slide-In Drawer — 100% --mj-* semantic tokens.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="showcase-btn"
            data-testid="open-brc-dialog-btn"
            onClick={() => setDialogOpen(true)}
          >
            Open Modal Dialog
          </button>
          <button
            type="button"
            className="showcase-btn"
            data-testid="open-brc-drawer-btn"
            onClick={() => setDrawerOpen(true)}
          >
            Open Slide-In Drawer
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
        {(
          [
            ['ready_to_bind', '1. Ready to Bind'],
            ['expand_scopes', '2. Expand Scopes'],
            ['reconnect_required', '3. Reconnect'],
            ['connect_and_bind', '4a. Connect & Bind'],
            ['org_disabled', '4b. Org Disabled'],
            ['bound', '5. Bound'],
          ] as Array<[DemoPresetKey, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className="showcase-btn"
            data-active={preset === key}
            onClick={() => selectPreset(key)}
          >
            {label}
          </button>
        ))}

        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', color: 'var(--mj-text-secondary)', marginLeft: '8px' }}>
          <input
            type="checkbox"
            checked={crossPrincipal}
            onChange={(e) => {
              setCrossPrincipal(e.target.checked);
              setOverrideModel(null);
            }}
          />
          Cross-Principal Warning
        </label>

        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', color: 'var(--mj-text-secondary)' }}>
          <input
            type="checkbox"
            checked={isOrgAdmin}
            onChange={(e) => {
              setIsOrgAdmin(e.target.checked);
              setOverrideModel(null);
            }}
          />
          Org Admin
        </label>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', maxWidth: '680px' }}>
        <MJBindingRequestCard
          Model={model}
          Presentation="inline"
          RequireTrustedClick={false}
          OnPrimaryAction={handlePrimaryAction}
          OnEnableForOrg={async () => {
            const next = buildPresetModel('ready_to_bind', crossPrincipal, isOrgAdmin);
            setPreset('ready_to_bind');
            setOverrideModel(next);
            setLastEvent('Enabled Microsoft 365 for Organization.');
            return { Success: true, UpdatedModel: next };
          }}
          OnContinue={(info) => setLastEvent(`Continue clicked -> resuming Pepper with ${info.SelectedScopes.length} scope(s).`)}
          OnManageAll={() => setDrawerOpen(true)}
        />

        <div
          data-testid="brc-event-status"
          style={{
            padding: '8px 12px',
            borderRadius: '8px',
            background: 'var(--mj-bg-surface-sunken)',
            border: '1px solid var(--mj-border-subtle)',
            fontSize: '12px',
            color: 'var(--mj-text-secondary)',
          }}
        >
          {lastEvent}
        </div>
      </div>

      <MJBindingRequestDialog
        Visible={dialogOpen}
        Model={model}
        RequireTrustedClick={false}
        OnClose={() => setDialogOpen(false)}
        OnPrimaryAction={handlePrimaryAction}
        OnManageAll={() => {
          setDialogOpen(false);
          setDrawerOpen(true);
        }}
        OnContinue={(info) => {
          setDialogOpen(false);
          setLastEvent(`Dialog Continue clicked (${info.SelectedScopes.length} scopes).`);
        }}
      />

      <MJBindingRequestDrawer
        Visible={drawerOpen}
        Account={CONNECTED_ACCOUNT}
        Agents={[PEPPER]}
        Applications={[INBOX_APP]}
        Bindings={drawerBindings}
        RequestModel={model}
        RequireTrustedClick={false}
        OnCommitBatch={async (ops) => {
          setLastEvent(`Drawer committed ${ops.length} batch operation(s).`);
          return { Success: true };
        }}
        OnClosed={() => setDrawerOpen(false)}
        OnRequestPrimaryAction={handlePrimaryAction}
      />
    </section>
  );
}
