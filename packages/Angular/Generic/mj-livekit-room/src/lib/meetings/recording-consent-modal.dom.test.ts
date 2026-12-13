import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { RecordingConsentModalComponent, RecordingPolicyService } from './recording-policy.service';

describe('RecordingPolicyService & RecordingConsentModalComponent (REQ-7.4)', () => {
  const service = new RecordingPolicyService();

  afterEach(() => {
    service.ResetConsent('room-a');
    service.ResetConsent('room-b');
  });

  it('requires blocking consent for Automatic or active recording unless already accepted', () => {
    expect(service.RequiresBlockingConsent('Off', true, 'room-a', 'user-1')).toBe(false);
    expect(service.RequiresBlockingConsent('Allowed', false, 'room-a', 'user-1')).toBe(false);
    expect(service.RequiresBlockingConsent('Automatic', false, 'room-a', 'user-1')).toBe(true);
    expect(service.RequiresBlockingConsent('Allowed', true, 'room-a', 'user-1')).toBe(true);

    service.AcceptConsent('room-a', 'user-1');
    expect(service.RequiresBlockingConsent('Automatic', true, 'room-a', 'user-1')).toBe(false);
    expect(service.GetConsentState('Automatic', true, 'room-a', 'user-1')).toBe('accepted');

    service.DeclineConsent('room-a', 'user-1');
    expect(service.RequiresBlockingConsent('Automatic', true, 'room-a', 'user-1')).toBe(true);
    expect(service.GetConsentState('Automatic', true, 'room-a', 'user-1')).toBe('declined');
  });

  it('safely handles PlayConsentChime in headless/non-WebAudio DOM contexts', async () => {
    const played = await service.PlayConsentChime();
    expect(typeof played).toBe('boolean');
  });

  it('renders blocking ARIA consent dialog and emits Accepted / Declined events', () => {
    const fixture = renderComponentFixture(RecordingConsentModalComponent, {
      inputs: {
        Visible: true,
        MeetingTitle: 'Quarterly Town Hall',
        RecordingPolicy: 'Automatic',
        ChimePlayed: true,
      },
    });
    const inst = fixture.componentInstance;
    let acceptedCount = 0;
    let declinedCount = 0;
    inst.Accepted.subscribe(() => {
      acceptedCount++;
    });
    inst.Declined.subscribe(() => {
      declinedCount++;
    });

    const dialog = fixture.nativeElement.querySelector('[data-testid="recording-consent-modal"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute('role')).toBe('dialog');
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(fixture.nativeElement.textContent).toContain('Quarterly Town Hall');
    expect(fixture.nativeElement.querySelector('[data-testid="recording-consent-chime-note"]')).not.toBeNull();

    (fixture.nativeElement.querySelector('[data-testid="recording-consent-accept"]') as HTMLButtonElement).click();
    expect(acceptedCount).toBe(1);

    (fixture.nativeElement.querySelector('[data-testid="recording-consent-decline"]') as HTMLButtonElement).click();
    expect(declinedCount).toBe(1);
  });

  it('uses only semantic --mj-* CSS custom properties with zero raw hex/rgb/hsl color literals', () => {
    const src = readFileSync(resolve(__dirname, 'recording-policy.service.ts'), 'utf8');
    expect(/#[0-9a-fA-F]{3,8}\b/.test(src)).toBe(false);
    expect(/\brgba?\s*\(/.test(src)).toBe(false);
    expect(/\bhsla?\s*\(/.test(src)).toBe(false);
  });
});
