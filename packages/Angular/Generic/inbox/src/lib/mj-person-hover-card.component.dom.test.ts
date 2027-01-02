import { Component } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import type {
  InboxPersonIdentitySeed,
  InboxPersonProfileModel,
  RecordOpenRequestedEventArgs,
} from '@memberjunction/inbox-core';
import {
  MJPersonHoverCardComponent,
  PersonHoverCardComposeEventArgs,
  PersonHoverCardCopyEventArgs,
} from './mj-person-hover-card.component';

@Component({
  standalone: true,
  imports: [MJPersonHoverCardComponent],
  template: `
    <mj-person-hover-card
      [Person]="Person"
      [Profile]="Profile"
      [HoverDelayMs]="0"
      [CloseDelayMs]="0"
      (ComposeEmail)="OnCompose($event)"
      (RecordOpenRequested)="OnOpenRecord($event)"
      (FieldCopied)="OnCopied($event)"
    >
      <span data-testid="host-trigger-label">Elena Rossi</span>
    </mj-person-hover-card>
  `,
})
class PersonHoverCardHostComponent {
  public Person: InboxPersonIdentitySeed = {
    Email: 'elena@acme.example',
    DisplayName: 'Elena Rossi',
    IsExternal: false,
  };
  public Profile: InboxPersonProfileModel = {
    DisplayName: 'Elena Rossi',
    Email: 'elena@acme.example',
    JobTitle: 'Staff Engineer',
    Department: 'Platform',
    CompanyName: 'Acme Corp',
    BusinessPhones: ['+1 555-0100'],
    MobilePhone: null,
    OfficeLocation: 'Zurich',
    AvatarDataUrl: null,
    IsExternal: false,
    ProviderSource: 'MicrosoftGraph',
    ProviderEnriched: true,
    LinkedRecords: [
      {
        EntityName: 'MJ: Users',
        RecordID: 'user-elena-1',
        DisplayName: 'Elena Rossi',
        Subtitle: 'Staff Engineer',
        Icon: 'fa-solid fa-user',
      },
    ],
  };

  public Composed: PersonHoverCardComposeEventArgs[] = [];
  public Opened: RecordOpenRequestedEventArgs[] = [];
  public Copied: PersonHoverCardCopyEventArgs[] = [];

  public OnCompose(e: PersonHoverCardComposeEventArgs): void {
    this.Composed.push(e);
  }
  public OnOpenRecord(e: RecordOpenRequestedEventArgs): void {
    this.Opened.push(e);
  }
  public OnCopied(e: PersonHoverCardCopyEventArgs): void {
    this.Copied.push(e);
  }
}

describe('MJPersonHoverCardComponent (L1A Angular wrapper)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('wraps projected trigger content, opens on focus/click, emits ComposeEmail / RecordOpenRequested / FieldCopied, and dismisses on Escape', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const fixture = RenderComponentFixture(PersonHoverCardHostComponent, {
      imports: [PersonHoverCardHostComponent],
    });
    try {
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      const trigger = root.querySelector<HTMLElement>('[data-testid="mj-person-hover-card-trigger"]')!;
      expect(trigger).not.toBeNull();
      expect(trigger.textContent).toContain('Elena Rossi');

      // Focus opens immediately.
      trigger.dispatchEvent(new FocusEvent('focus'));
      const card = root.querySelector<HTMLElement>('[data-testid="inbox-person-hovercard"]');
      expect(card).not.toBeNull();
      expect(card!.textContent).toContain('Staff Engineer');
      expect(card!.textContent).toContain('MemberJunction Records');

      // Copy email emits FieldCopied.
      root.querySelector<HTMLButtonElement>('[data-testid="inbox-person-hc-copy-email-0"]')!.click();
      await Promise.resolve();
      await Promise.resolve();
      expect(writeText).toHaveBeenCalledWith('elena@acme.example');
      expect(fixture.componentInstance.Copied).toHaveLength(1);

      // Escape closes cleanly.
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(root.querySelector('[data-testid="inbox-person-hovercard"]')).toBeNull();

      // Click opens and emits RecordOpenRequested on linked record click.
      trigger.click();
      root.querySelector<HTMLButtonElement>('[data-testid="inbox-person-hc-record-user-elena-1"]')!.click();
      expect(fixture.componentInstance.Opened).toHaveLength(1);
      expect(fixture.componentInstance.Opened[0]!.EntityName).toBe('MJ: Users');
      expect(fixture.componentInstance.Opened[0]!.RecordID).toBe('user-elena-1');

      // Click opens and emits ComposeEmail on Compose button click.
      trigger.click();
      root.querySelector<HTMLButtonElement>('[data-testid="inbox-person-hc-compose"]')!.click();
      expect(fixture.componentInstance.Composed).toHaveLength(1);
      expect(fixture.componentInstance.Composed[0]!.Email).toBe('elena@acme.example');

      // Live Person input update while open updates card content without stale data.
      trigger.click();
      expect(root.querySelector('[data-testid="inbox-person-hc-name"]')?.textContent).toBe('Elena Rossi');
      fixture.componentInstance.Profile = {
        ...fixture.componentInstance.Profile,
        DisplayName: 'Marcus Vance',
        Email: 'marcus@partner.io',
      };
      fixture.componentInstance.Person = {
        Email: 'marcus@partner.io',
        DisplayName: 'Marcus Vance',
        IsExternal: true,
      };
      fixture.detectChanges();
      expect(root.querySelector('[data-testid="inbox-person-hc-name"]')?.textContent).toBe('Marcus Vance');
    } finally {
      fixture.destroy();
    }
  });

  it('avoids nested interactive role="button" when projected content contains a native <button>', () => {
    @Component({
      standalone: true,
      imports: [MJPersonHoverCardComponent],
      template: `
        <mj-person-hover-card [Person]="Person" [HoverDelayMs]="0" [CloseDelayMs]="0">
          <button type="button" data-testid="inner-native-btn">Elena Rossi</button>
        </mj-person-hover-card>
      `,
    })
    class NestedButtonHostComponent {
      public Person: InboxPersonIdentitySeed = {
        Email: 'elena@acme.example',
        DisplayName: 'Elena Rossi',
      };
    }

    const fixture = RenderComponentFixture(NestedButtonHostComponent, {
      imports: [NestedButtonHostComponent],
    });
    try {
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      const wrapper = root.querySelector<HTMLElement>('[data-testid="mj-person-hover-card-trigger"]')!;
      const innerBtn = root.querySelector<HTMLButtonElement>('[data-testid="inner-native-btn"]')!;
      expect(wrapper.getAttribute('role')).toBeNull();
      expect(wrapper.getAttribute('tabindex')).toBeNull();
      expect(innerBtn.dataset['personHoverTrigger']).toBe('true');

      innerBtn.click();
      expect(root.querySelector('[data-testid="inbox-person-hovercard"]')).not.toBeNull();
    } finally {
      fixture.destroy();
    }
  });
});
