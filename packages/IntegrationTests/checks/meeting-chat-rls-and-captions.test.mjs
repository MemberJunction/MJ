import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  countMeetingCollaborationWorldRecords,
  createInMemoryMeetingChatDb,
} from '../world/meeting-collaboration-world.mjs';
import { runMeetingChatRlsAndCaptionsCheck } from './meeting-chat-rls-and-captions.check.mjs';

describe('Meeting Chat RLS, ChatPolicy, Captions (D6/D9) & Whiteboard Integration', () => {
  it('seeds >= 20 multi-entity collaboration world records across companies, users, meetings, messages, captions, and whiteboard shapes', () => {
    assert.ok(countMeetingCollaborationWorldRecords() >= 20);
  });

  it('proves DM isolation, D9 Transcript/CaptionsFile FKs, BaseSpeechToText WebVTT, and ChatPolicy on SQL Server dialect', async () => {
    const useLiveDb = Boolean(process.env.DB_DATABASE && (process.env.DB_PLATFORM ?? 'sqlserver').toLowerCase() === 'sqlserver');
    const result = useLiveDb
      ? await runMeetingChatRlsAndCaptionsCheck()
      : await runMeetingChatRlsAndCaptionsCheck(createInMemoryMeetingChatDb('sqlserver'));
    assert.equal(result.passed, true);
    assert.equal(result.assertionsPassed, 6);
  });

  it('proves DM isolation, D9 Transcript/CaptionsFile FKs, BaseSpeechToText WebVTT, and ChatPolicy on PostgreSQL dialect', async () => {
    const useLivePg = Boolean(process.env.PG_DATABASE && (process.env.DB_PLATFORM ?? '').toLowerCase() === 'postgresql');
    const result = useLivePg
      ? await runMeetingChatRlsAndCaptionsCheck()
      : await runMeetingChatRlsAndCaptionsCheck(createInMemoryMeetingChatDb('postgresql'));
    assert.equal(result.passed, true);
    assert.equal(result.assertionsPassed, 6);
  });
});
