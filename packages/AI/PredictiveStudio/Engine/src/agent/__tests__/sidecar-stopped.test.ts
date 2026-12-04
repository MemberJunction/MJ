/**
 * PR 5 code review F-031 (G4.8): a failed profile or build ends the turn as "the ML sidecar stopped" only when the
 * sidecar did stop — it is remote, or this process started it — and no longer answers. A managed sidecar this process
 * never started (a cold MJAPI, a refusal before `Start()`: a row read, a pin, an assembly) did not stop, so the
 * failure keeps its own reason; the health probe is not even asked.
 */
import { describe, it, expect, vi } from 'vitest';
import { PredictiveStudioModelDevAgent, type SidecarStopState } from '../model-dev-orchestrator-agent';

function sidecar(state: { IsRemote: boolean; HasStarted: boolean; Answers: boolean }): SidecarStopState & { Probe: ReturnType<typeof vi.fn> } {
  const probe = vi.fn(async () => state.Answers);
  return { IsRemote: state.IsRemote, HasStarted: state.HasStarted, Reachable: probe, Probe: probe };
}

describe('F-031: PredictiveStudioModelDevAgent.SidecarStopped', () => {
  it('a managed sidecar this process never started has not stopped (no probe)', async () => {
    const s = sidecar({ IsRemote: false, HasStarted: false, Answers: false });
    expect(await PredictiveStudioModelDevAgent.SidecarStopped(s)).toBe(false);
    expect(s.Probe).not.toHaveBeenCalled();
  });

  it('a managed sidecar this process started that no longer answers has stopped', async () => {
    expect(await PredictiveStudioModelDevAgent.SidecarStopped(sidecar({ IsRemote: false, HasStarted: true, Answers: false }))).toBe(true);
  });

  it('a started sidecar that answers has not stopped', async () => {
    expect(await PredictiveStudioModelDevAgent.SidecarStopped(sidecar({ IsRemote: false, HasStarted: true, Answers: true }))).toBe(false);
  });

  it('a remote sidecar that does not answer has stopped', async () => {
    expect(await PredictiveStudioModelDevAgent.SidecarStopped(sidecar({ IsRemote: true, HasStarted: false, Answers: false }))).toBe(true);
  });
});
