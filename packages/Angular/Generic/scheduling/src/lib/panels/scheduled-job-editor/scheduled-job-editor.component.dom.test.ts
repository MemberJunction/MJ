import { describe, it, expect, vi, afterEach } from 'vitest';
import { FormsModule } from '@angular/forms';
import { renderComponentFixture, query, queryAll, capture, StubLoadingComponent } from '@memberjunction/ng-test-utils';
import { ScheduledJobEditorComponent } from './scheduled-job-editor.component';
import { ScheduledJobService } from '../../services/scheduled-job.service';
import { MJNotificationService } from '@memberjunction/ng-notifications';

/**
 * DOM coverage for <mj-scheduled-job-editor> — the create/edit form for a scheduled job (~5×). It is
 * template-driven (ngModel over public fields). ngOnInit loads job types (faked) then resolves/creates
 * the job entity (loadOrCreateJob, stubbed so setup-provided field values survive). Save hits a
 * notification singleton so it isn't exercised; these cover the form fields + job-type dropdown, the
 * Save enable-gate (CanSave), Cancel → Cancelled, and the delete-confirmation open/close.
 */

const tick = () => new Promise((r) => setTimeout(r, 0));
type LoadJobProto = { loadOrCreateJob: () => Promise<void> };

interface FormState { Name?: string; SelectedJobTypeID?: string; CronExpression?: string; AlertChannel?: string }
async function render(state: FormState = {}) {
  // loadOrCreateJob would overwrite the form fields on init — stub it so our setup values survive.
  vi.spyOn(ScheduledJobEditorComponent.prototype as unknown as LoadJobProto, 'loadOrCreateJob').mockResolvedValue(undefined);
  const f = renderComponentFixture(ScheduledJobEditorComponent, {
    imports: [FormsModule, StubLoadingComponent],
    declarations: [ScheduledJobEditorComponent],
    providers: [{ provide: ScheduledJobService, useValue: { LoadJobTypes: async () => [{ ID: 'jt1', Name: 'Cleanup' }, { ID: 'jt2', Name: 'Sync' }] } }],
    setup: (c) => {
      if (state.Name !== undefined) c.Name = state.Name;
      if (state.SelectedJobTypeID !== undefined) c.SelectedJobTypeID = state.SelectedJobTypeID;
      if (state.CronExpression !== undefined) c.CronExpression = state.CronExpression;
      if (state.AlertChannel !== undefined) c.AlertChannel = state.AlertChannel;
    },
  });
  await tick(); // ngOnInit's async LoadJobTypes + (stubbed) loadOrCreateJob
  f.detectChanges(false);
  return f;
}
type Fx = Awaited<ReturnType<typeof render>>;

/** Minimal stand-in for a saved `MJ: Scheduled Jobs` record. */
function savedJob(alertChannel: string | null) {
  const fields: Record<string, string | boolean | null> = { ConcurrencyMode: 'Skip', NotifyOnSuccess: false, NotifyOnFailure: true };
  return {
    ID: 'job-1', Name: 'Nightly', Description: '', JobTypeID: 'jt1', CronExpression: '0 0 * * *', Timezone: 'UTC',
    Status: 'Active', Configuration: '', RunImmediatelyIfNeverRun: false, AlertChannel: alertChannel,
    Get: (name: string) => fields[name],
    Save: vi.fn().mockResolvedValue(true),
  };
}

/** Renders the editor for an existing job, loaded through the service. */
async function renderExisting(job: ReturnType<typeof savedJob>) {
  const f = renderComponentFixture(ScheduledJobEditorComponent, {
    imports: [FormsModule, StubLoadingComponent],
    declarations: [ScheduledJobEditorComponent],
    providers: [{
      provide: ScheduledJobService,
      useValue: { LoadJobTypes: async () => [{ ID: 'jt1', Name: 'Cleanup' }], LoadJob: async () => job, LoadJobRuns: async () => [] },
    }],
    setup: (c) => { c.ScheduledJobID = job.ID; },
  });
  await tick();
  f.detectChanges(false);
  await tick(); // ngModel writes input values after the first change detection
  f.detectChanges(false);
  return f;
}

function stubNotifications(): void {
  vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({ CreateSimpleNotification: vi.fn() } as unknown as MJNotificationService);
}

const saveBtn = (f: Fx) => query(f, '.btn-primary') as HTMLButtonElement;

afterEach(() => vi.restoreAllMocks());

describe('ScheduledJobEditorComponent (DOM)', () => {
  it('renders the name field and the job-type dropdown options from the service', async () => {
    const f = await render();
    expect(query(f, '#jobName')).not.toBeNull();
    const opts = queryAll(f, 'option').map((o) => o.textContent?.trim());
    expect(opts).toContain('Cleanup');
    expect(opts).toContain('Sync');
  });

  it('disables Save when the form is incomplete', async () => {
    const f = await render({ Name: '', SelectedJobTypeID: '', CronExpression: '' });
    expect(saveBtn(f).disabled).toBe(true);
  });

  it('enables Save when name + job type + cron are all set', async () => {
    const f = await render({ Name: 'Nightly', SelectedJobTypeID: 'jt1', CronExpression: '0 0 * * *' });
    expect(saveBtn(f).disabled).toBe(false);
  });

  it('emits Cancelled when Cancel is clicked', async () => {
    const f = await render();
    const out = capture(f.componentInstance.Cancelled);
    (query(f, '.btn-secondary') as HTMLElement).click();
    expect(out.length).toBe(1);
  });

  it('opens and closes the delete confirmation dialog', async () => {
    const f = await render();
    f.componentInstance.ConfirmDelete();
    f.detectChanges(false);
    expect(query(f, '.confirm-dialog')).not.toBeNull();
    f.componentInstance.CancelDelete();
    f.detectChanges(false);
    expect(query(f, '.confirm-dialog')).toBeNull();
  });

  describe('chat channel for failed runs', () => {
    it('shows the channel field in the Notifications section, with a hint about the default channel', async () => {
      const f = await render();
      const input = query(f, '#jobAlertChannel') as HTMLInputElement | null;
      expect(input).not.toBeNull();
      expect(query(f, 'label[for="jobAlertChannel"]')?.textContent).toContain('Post failures to chat channel');
      expect(input?.closest('.form-section')?.querySelector('.section-title')?.textContent).toContain('Notifications');
      expect(input?.parentElement?.querySelector('.hint')?.textContent).toContain('Leave empty to use the default alert channel.');
    });

    it('shows the channel of an existing job', async () => {
      const f = await renderExisting(savedJob('teams:19:job@thread.tacv2'));
      expect((query(f, '#jobAlertChannel') as HTMLInputElement).value).toBe('teams:19:job@thread.tacv2');
    });

    it('saves the channel without the spaces around it', async () => {
      stubNotifications();
      const job = savedJob(null);
      const f = await renderExisting(job);
      f.componentInstance.AlertChannel = '  teams:19:job@thread.tacv2  ';

      await f.componentInstance.Save();

      expect(job.Save).toHaveBeenCalledTimes(1);
      expect(job.AlertChannel).toBe('teams:19:job@thread.tacv2');
    });

    it('saves no channel when the field is empty', async () => {
      stubNotifications();
      const job = savedJob('teams:19:job@thread.tacv2');
      const f = await renderExisting(job);
      f.componentInstance.AlertChannel = '   ';

      await f.componentInstance.Save();

      expect(job.Save).toHaveBeenCalledTimes(1);
      expect(job.AlertChannel).toBeNull();
    });
  });
});
