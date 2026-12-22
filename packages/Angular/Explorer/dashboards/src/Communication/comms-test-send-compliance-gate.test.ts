/**
 * A test send skips the compliance gate unless asked to check it. Marketing content is what the
 * gate exists for, so both test-send forms check it by default for the Marketing class and leave
 * it off for the others, until the user sets the checkbox themselves.
 */
import '@angular/compiler';
import { describe, expect, it } from 'vitest';
import { CommunicationsNewMessageResource } from './communication-new-message-resource.component';
import { CommsSendTestModalComponent } from './comms-send-test-modal.component';

type GateForm = { MessageClass: string; Gate: boolean };

function newMessageForm(): GateForm {
  const component = Object.create(CommunicationsNewMessageResource.prototype) as CommunicationsNewMessageResource;
  return {
    get MessageClass() { return component.MessageClass; },
    set MessageClass(value: string) { component.MessageClass = value as CommunicationsNewMessageResource['MessageClass']; },
    get Gate() { return component.SingleCheckComplianceGate; },
    set Gate(value: boolean) { component.SingleCheckComplianceGate = value; },
  };
}

function sendTestModal(): GateForm {
  const component = Object.create(CommsSendTestModalComponent.prototype) as CommsSendTestModalComponent;
  return {
    get MessageClass() { return component.MessageClass; },
    set MessageClass(value: string) { component.MessageClass = value as CommsSendTestModalComponent['MessageClass']; },
    get Gate() { return component.CheckComplianceGate; },
    set Gate(value: boolean) { component.CheckComplianceGate = value; },
  };
}

describe.each<[string, () => GateForm]>([
  ['New Message single/test mode', newMessageForm],
  ['Send Test modal', sendTestModal],
])('%s: compliance gate default', (_name, build) => {
  it('checks the gate by default for Marketing and not for the other classes', () => {
    const form = build();

    form.MessageClass = 'Marketing';
    expect(form.Gate).toBe(true);
    form.MessageClass = 'Transactional';
    expect(form.Gate).toBe(false);
    form.MessageClass = 'Operational';
    expect(form.Gate).toBe(false);
  });

  it("keeps the user's own choice when the message class changes afterwards", () => {
    const form = build();

    form.MessageClass = 'Marketing';
    form.Gate = false;
    expect(form.Gate).toBe(false);
    form.MessageClass = 'Transactional';
    form.Gate = true;
    form.MessageClass = 'Operational';
    expect(form.Gate).toBe(true);
  });
});
