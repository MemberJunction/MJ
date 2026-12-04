import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';

interface CannedResponse {
  statusCode?: number;
  body?: string;
  error?: string;
}
const responseQueue: CannedResponse[] = [];

class MockClientRequest extends EventEmitter {
  constructor(
    private readonly _options: { method?: string; path?: string },
    private readonly onResponse: (res: EventEmitter & { statusCode: number }) => void,
  ) {
    super();
  }
  end() {
    const canned = responseQueue.shift();
    queueMicrotask(() => {
      if (!canned || canned.error) {
        this.emit('error', new Error(canned?.error ?? 'ECONNREFUSED'));
        return;
      }
      const res = Object.assign(new EventEmitter(), { statusCode: canned.statusCode ?? 200 });
      this.onResponse(res);
      res.emit('data', Buffer.from(canned.body ?? ''));
      res.emit('end');
    });
  }
  destroy() {
    /* no-op */
  }
}

vi.mock('node:http', () => ({
  default: {
    request: (
      options: { method?: string; path?: string },
      cb: (res: EventEmitter & { statusCode: number }) => void,
    ) => new MockClientRequest(options, cb),
  },
}));

const spawnMock = vi.fn();
vi.mock('node:child_process', () => ({
  spawn: (...args: unknown[]) => spawnMock(...args),
}));

let fakeVenvExists = false;
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    existsSync: (target: Parameters<typeof actual.existsSync>[0]) => {
      if (String(target).endsWith('.venv/bin/python')) return fakeVenvExists;
      return actual.existsSync(target);
    },
  };
});

import { MLSidecar } from '../ml-sidecar.js';

describe('MLSidecar.Readiness', () => {
  beforeEach(() => {
    responseQueue.length = 0;
    spawnMock.mockClear();
    fakeVenvExists = false;
    vi.stubEnv('PREDICTIVE_STUDIO_SIDECAR_URL', '');
    vi.stubEnv(MLSidecar.PythonEnvVar, '');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('in remote mode, returns Ready: true when /health responds without spawning', async () => {
    responseQueue.push({ statusCode: 200, body: JSON.stringify({ status: 'ok' }) });
    const sidecar = new MLSidecar({ url: 'http://localhost:8000' });
    expect(await sidecar.Readiness()).toEqual({ Ready: true });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('in remote mode, returns Ready: false naming PREDICTIVE_STUDIO_SIDECAR_URL when unreachable', async () => {
    responseQueue.push({ error: 'ECONNREFUSED' });
    vi.stubEnv('PREDICTIVE_STUDIO_SIDECAR_URL', 'http://localhost:8999');
    const sidecar = new MLSidecar();
    const res = await sidecar.Readiness();
    expect(res.Ready).toBe(false);
    if (!res.Ready) {
      expect(res.Detail).toContain('PREDICTIVE_STUDIO_SIDECAR_URL');
    }
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('in managed mode with no venv, no PREDICTIVE_STUDIO_PYTHON, and no URL, returns Ready: false naming setup:python and PREDICTIVE_STUDIO_PYTHON', async () => {
    const sidecar = new MLSidecar();
    const res = await sidecar.Readiness();
    expect(res.Ready).toBe(false);
    if (!res.Ready) {
      expect(res.Detail).toContain('npm run setup:python');
      expect(res.Detail).toContain('PREDICTIVE_STUDIO_PYTHON');
      expect(res.Detail).not.toContain('\n');
    }
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('honours PREDICTIVE_STUDIO_PYTHON without spawning', async () => {
    vi.stubEnv(MLSidecar.PythonEnvVar, '  /opt/python311/bin/python  ');
    const sidecar = new MLSidecar();
    expect(await sidecar.Readiness()).toEqual({ Ready: true });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('honours explicit pythonPath option without spawning', async () => {
    const sidecar = new MLSidecar({ pythonPath: '/custom/python' });
    expect(await sidecar.Readiness()).toEqual({ Ready: true });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('returns Ready: true when the bundled .venv exists without spawning', async () => {
    fakeVenvExists = true;
    const sidecar = new MLSidecar();
    expect(await sidecar.Readiness()).toEqual({ Ready: true });
    expect(spawnMock).not.toHaveBeenCalled();
  });
});
