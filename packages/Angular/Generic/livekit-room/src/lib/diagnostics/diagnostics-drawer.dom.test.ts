import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { LiveKitConnectionStats } from '@memberjunction/livekit-room-core';
import { renderComponentFixture, query, clearOverlayContainers } from '@memberjunction/ng-test-utils';
import { LiveKitDiagnosticsDrawerComponent } from './livekit-diagnostics-drawer.component';

afterEach(() => {
  clearOverlayContainers();
});

function makeStats(over: Partial<LiveKitConnectionStats> = {}): LiveKitConnectionStats {
  return {
    CapturedAt: 1700000000000,
    RttMs: 24,
    PacketLossPercent: 0.4,
    JitterMs: 3.2,
    InboundBitrateKbps: 640,
    OutboundBitrateKbps: 320,
    TotalBitrateKbps: 960,
    AudioCodec: 'opus',
    VideoCodec: 'vp8',
    CodecSummary: 'opus / vp8',
    TransportMode: 'direct',
    LocalCandidateType: 'srflx',
    RemoteCandidateType: 'host',
    ConnectionQuality: 'excellent',
    ...over,
  };
}

describe('LiveKitDiagnosticsDrawerComponent diagnostics-drawer & GetConnectionStats (L1 DOM)', () => {
  it('renders collapsed summary pill and expands on click to show RTT, loss, jitter, bitrate, codec, and Direct status', () => {
    const f = renderComponentFixture(LiveKitDiagnosticsDrawerComponent, {
      inputs: {
        Stats: makeStats(),
        NoiseFilterBackend: 'rnnoise-worklet',
        E2EEEnabled: false,
      },
    });

    const expandedChanges: boolean[] = [];
    f.componentInstance.ExpandedChange.subscribe((val: boolean) => expandedChanges.push(val));

    expect(query(f, '[data-testid="diagnostics-toggle"]')?.textContent).toContain('Direct · 24 ms');
    expect(query(f, '[data-testid="diagnostics-drawer-body"]')).toBeNull();

    (query(f, '[data-testid="diagnostics-toggle"]') as HTMLButtonElement).click();
    f.detectChanges();

    expect(expandedChanges).toEqual([true]);
    expect(query(f, '[data-testid="diagnostics-drawer-body"]')).not.toBeNull();
    expect(query(f, '[data-testid="diagnostics-transport-mode"]')?.textContent?.trim()).toBe('Direct');
    expect(query(f, '[data-testid="diagnostics-rtt"]')?.textContent?.trim()).toBe('24 ms');
    expect(query(f, '[data-testid="diagnostics-packet-loss"]')?.textContent?.trim()).toBe('0.4%');
    expect(query(f, '[data-testid="diagnostics-jitter"]')?.textContent?.trim()).toBe('3.2 ms');
    expect(query(f, '[data-testid="diagnostics-bitrate"]')?.textContent?.trim()).toBe('↓ 640 / ↑ 320 kbps');
    expect(query(f, '[data-testid="diagnostics-codec"]')?.textContent?.trim()).toBe('opus / vp8');
    expect(query(f, '[data-testid="diagnostics-noise-filter"]')?.textContent?.trim()).toBe('RNNoise (OSS)');
    expect(query(f, '[data-testid="diagnostics-e2ee"]')?.textContent?.trim()).toBe('Standard (DTLS)');
  });

  it('displays Relay badge for TURN connections and emits RefreshRequested when refresh is clicked', () => {
    const f = renderComponentFixture(LiveKitDiagnosticsDrawerComponent, {
      inputs: {
        Stats: makeStats({ TransportMode: 'relay', RttMs: 78.5 }),
        Expanded: true,
        NoiseFilterBackend: 'krisp',
        E2EEEnabled: true,
      },
    });

    const refreshSpy = vi.fn();
    f.componentInstance.RefreshRequested.subscribe(refreshSpy);

    const transport = query(f, '[data-testid="diagnostics-transport-mode"]');
    expect(transport?.textContent?.trim()).toBe('Relay');
    expect(transport?.classList.contains('lk-diag__badge--relay')).toBe(true);
    expect(query(f, '[data-testid="diagnostics-noise-filter"]')?.textContent?.trim()).toBe('Krisp (Cloud)');
    expect(query(f, '[data-testid="diagnostics-e2ee"]')?.textContent?.trim()).toBe('E2EE Active');

    (query(f, '[data-testid="diagnostics-refresh"]') as HTMLButtonElement).click();
    expect(refreshSpy).toHaveBeenCalledOnce();
  });

  it('enforces L1 layering purity (zero MJ core imports) and uses semantic --mj-* tokens with zero raw colors', () => {
    const src = readFileSync(resolve(__dirname, './livekit-diagnostics-drawer.component.ts'), 'utf8');
    expect(src).not.toMatch(/@memberjunction\/(core|core-entities|ng-shared)/);
    expect(src).not.toMatch(/@angular\/router/);
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(src).not.toMatch(/\b(rgb|rgba|hsl|hsla)\s*\(/i);
    expect(src).toContain('var(--mj-');
  });
});
