import { describe, expect, it } from 'vitest';
import type { MediaDevice } from '@memberjunction/ai-realtime-client/media';
import { ResolveJoinDeviceId, ResolveShownDeviceId } from '../lib/meetings/greenroom-device-selection';

const mic = (DeviceID: string): MediaDevice => ({ DeviceID, Kind: 'microphone', Label: DeviceID, GroupID: 'g' });

describe('ResolveShownDeviceId (Green Room device dropdowns never render blank)', () => {
  const devices = [mic('default'), mic('usb-mic'), mic('headset')];

  it('keeps the first candidate that is an enumerated device', () => {
    expect(ResolveShownDeviceId(devices, ['headset', 'usb-mic'])).toBe('headset');
  });

  it('skips blank and unplugged candidates in favour of a later enumerated one (e.g. the active track)', () => {
    expect(ResolveShownDeviceId(devices, [null, '  ', 'unplugged-cam', 'usb-mic'])).toBe('usb-mic');
  });

  it('falls back to the first enumerated device (the system default) when nothing was chosen', () => {
    expect(ResolveShownDeviceId(devices, [null, undefined])).toBe('default');
    expect(ResolveShownDeviceId(devices, [])).toBe('default');
  });

  it('returns null only while nothing is enumerated yet', () => {
    expect(ResolveShownDeviceId([], ['usb-mic'])).toBeNull();
  });
});

describe('ResolveShownDeviceId — live track first', () => {
  const devices = [mic('default'), mic('usb-mic'), mic('headset')];

  it('names the device the live track kept after a failed switch, over the stale requested id', () => {
    // Candidates in the lobby's order: live track, requested choice, saved choice.
    expect(ResolveShownDeviceId(devices, ['default', 'usb-mic', 'usb-mic'])).toBe('default');
  });
});

describe('ResolveJoinDeviceId (Green Room join preferences)', () => {
  const devices = [mic('default'), mic('usb-mic'), mic('headset')];

  it('keeps "system default" (null) when nothing was chosen, even with a live track', () => {
    expect(ResolveJoinDeviceId(devices, null, 'default')).toBeNull();
    expect(ResolveJoinDeviceId(devices, '  ', null)).toBeNull();
  });

  it('submits an enumerated choice as is', () => {
    expect(ResolveJoinDeviceId(devices, 'headset', null)).toBe('headset');
    expect(ResolveJoinDeviceId(devices, 'headset', 'headset')).toBe('headset');
  });

  it('never submits an unplugged (not enumerated) device: null, the system default', () => {
    expect(ResolveJoinDeviceId(devices, 'unplugged-mic', null)).toBeNull();
  });

  it('submits the device the live track kept when the switch to the choice failed', () => {
    expect(ResolveJoinDeviceId(devices, 'usb-mic', 'default')).toBe('default');
    // A live track on an unplugged/unknown device never overrides the choice.
    expect(ResolveJoinDeviceId(devices, 'usb-mic', 'ghost')).toBe('usb-mic');
  });

  it('passes the choice through while nothing is enumerated yet (nothing to judge it against)', () => {
    expect(ResolveJoinDeviceId([], 'usb-mic', null)).toBe('usb-mic');
  });
});
