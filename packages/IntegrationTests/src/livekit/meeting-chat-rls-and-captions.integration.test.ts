import '../../../MJServer/node_modules/reflect-metadata/Reflect.js';

import { describe, it, expect } from 'vitest';
import {
  countMeetingCollaborationWorldRecords,
  createInMemoryMeetingChatDb,
} from '../../world/meeting-collaboration-world.mjs';
import { runMeetingChatRlsAndCaptionsCheck } from '../../checks/meeting-chat-rls-and-captions.check.mjs';

describe('Meeting Chat RLS, ChatPolicy, Live Captions (D6/D9) & Whiteboard Integration', () => {
  it('seeds >= 20 multi-entity collaboration world records', () => {
    expect(countMeetingCollaborationWorldRecords()).toBeGreaterThanOrEqual(20);
  });

  it(
    'proves DM RLS isolation, ChatPolicy, BaseSpeechToText captions + WebVTT (D6/D9), and Whiteboard Artifact persistence (SQL Server)',
    async () => {
      const useLiveDb = Boolean(process.env.DB_DATABASE && (process.env.DB_PLATFORM ?? 'sqlserver').toLowerCase() === 'sqlserver');
      const result = useLiveDb
        ? await runMeetingChatRlsAndCaptionsCheck()
        : await runMeetingChatRlsAndCaptionsCheck(createInMemoryMeetingChatDb('sqlserver'));
      expect(result.passed).toBe(true);
      expect(result.assertionsPassed).toBeGreaterThanOrEqual(6);
    },
    30_000,
  );

  it(
    'proves DM RLS isolation, ChatPolicy, BaseSpeechToText captions + WebVTT (D6/D9), and Whiteboard Artifact persistence (PostgreSQL)',
    async () => {
      const useLivePg = Boolean(process.env.PG_DATABASE && (process.env.DB_PLATFORM ?? '').toLowerCase() === 'postgresql');
      const result = useLivePg
        ? await runMeetingChatRlsAndCaptionsCheck()
        : await runMeetingChatRlsAndCaptionsCheck(createInMemoryMeetingChatDb('postgresql'));
      expect(result.passed).toBe(true);
      expect(result.assertionsPassed).toBeGreaterThanOrEqual(6);
    },
    30_000,
  );
});
