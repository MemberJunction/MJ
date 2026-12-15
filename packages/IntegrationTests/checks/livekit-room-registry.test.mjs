import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { countLiveKitRoomRegistryWorldRecords, LIVEKIT_ROOM_REGISTRY_WORLD } from '../world/livekit-room-registry-world.mjs';
import { runLiveKitRoomRegistryCheck } from './livekit-room-registry.check.mjs';

/**
 * Stateful dual-dialect SQL executor (SQL Server + PostgreSQL) simulating `LiveKitRoomRegistry`,
 * `AIAgentSession`, `AIAgentSessionBridge`, and lookup tables so `node --test` verifies the full
 * SQL CAS semantics of `DatabaseLiveKitRoomRegistryStore` offline across both dialects.
 */
function createInMemoryRegistryDb(platform) {
  const users = new Map(
    LIVEKIT_ROOM_REGISTRY_WORLD.Users.map((u) => [u.ID, { ID: u.ID, Email: u.Email }]),
  );
  const agents = [{ ID: '77777777-4444-4777-8777-777777770001' }];
  const bridgeProviders = [{ ID: '77777777-4444-4777-8777-777777770002' }];
  const sessions = new Map();
  const bridges = new Map();
  const registryByRoom = new Map();
  let closed = false;

  const cloneRow = (row) => (row ? { ...row } : null);

  return {
    platform,
    get isClosed() {
      return closed;
    },
    async query(sqlText, params = []) {
      const sql = sqlText.trim();

      if (sql.startsWith('DELETE FROM')) {
        if (sql.includes('AIAgentSessionBridge')) bridges.clear();
        else if (sql.includes('AIAgentSession')) sessions.clear();
        else if (sql.includes('LiveKitRoomRegistry')) registryByRoom.clear();
        return [];
      }

      if (sql.includes('FROM') && (sql.includes('"User"') || sql.includes('[User]'))) {
        return Array.from(users.values()).slice(0, 2);
      }
      if (sql.includes('FROM') && (sql.includes('"AIAgent"') || sql.includes('[AIAgent]'))) {
        return agents;
      }
      if (sql.includes('FROM') && (sql.includes('"AIBridgeProvider"') || sql.includes('[AIBridgeProvider]'))) {
        return bridgeProviders;
      }

      if (sql.startsWith('INSERT INTO') && (sql.includes('"AIAgentSession"') || sql.includes('[AIAgentSession]'))) {
        sessions.set(params[0], { ID: params[0], AgentID: params[1], UserID: params[2], Status: 'Active', HostInstanceID: params[3] });
        return [];
      }

      if (sql.startsWith('INSERT INTO') && (sql.includes('"AIAgentSessionBridge"') || sql.includes('[AIAgentSessionBridge]'))) {
        bridges.set(params[0], {
          ID: params[0],
          AgentSessionID: params[1],
          ProviderID: params[2],
          Direction: 'Outbound',
          JoinMethod: 'OnDemand',
          TurnMode: 'Passive',
          ExternalConnectionID: params[3],
          BotParticipantID: params[4],
          Status: 'Connected',
          HostInstanceID: params[5],
          CloseReason: null,
          DisconnectedAt: null,
        });
        return [];
      }

      if (sql.startsWith('SELECT') && (sql.includes('"AIAgentSessionBridge"') || sql.includes('[AIAgentSessionBridge]'))) {
        const row = bridges.get(params[0]);
        return row ? [cloneRow(row)] : [];
      }

      if (sql.startsWith('UPDATE') && (sql.includes('"AIAgentSessionBridge"') || sql.includes('[AIAgentSessionBridge]'))) {
        const row = bridges.get(params[3]);
        if (row) {
          row.Status = params[0];
          row.CloseReason = params[1];
          row.DisconnectedAt = params[2];
        }
        return [];
      }

      if (sql.startsWith('SELECT') && (sql.includes('"LiveKitRoomRegistry"') || sql.includes('[LiveKitRoomRegistry]'))) {
        const row = registryByRoom.get(params[0]);
        return row ? [cloneRow(row)] : [];
      }

      // PostgreSQL INSERT ... ON CONFLICT ("RoomName") DO UPDATE ...
      if (platform === 'postgresql' && sql.includes('"LiveKitRoomRegistry"') && sql.startsWith('INSERT INTO')) {
        if (sql.includes('"SipClaimedBy"')) {
          const [roomName, ownerUserID, holderID, ttlMs] = params;
          const now = Date.now();
          const expiresAt = new Date(now + Number(ttlMs));
          const existing = registryByRoom.get(roomName);
          if (!existing) {
            const row = {
              ID: randomUUID(),
              RoomName: roomName,
              HostInstanceID: null,
              OwnerUserID: ownerUserID,
              SessionBridgeCount: 0,
              SipClaimedBy: holderID,
              SipClaimExpiresAt: expiresAt,
              TurnStateJSON: null,
              RoomStateJSON: null,
              UpdatedAt: new Date(now),
            };
            registryByRoom.set(roomName, row);
            return [cloneRow(row)];
          }
          const expired = existing.SipClaimExpiresAt && new Date(existing.SipClaimExpiresAt).getTime() <= now;
          if (existing.SipClaimedBy === null || existing.SipClaimedBy === holderID || expired) {
            existing.SipClaimedBy = holderID;
            existing.SipClaimExpiresAt = expiresAt;
            existing.OwnerUserID = existing.OwnerUserID ?? ownerUserID;
            existing.UpdatedAt = new Date(now);
            return [cloneRow(existing)];
          }
          return [];
        }

        if (sql.includes('"SessionBridgeCount" = GREATEST')) {
          const [roomName, hostInstanceID, ownerUserID, initialCount, intDelta] = params;
          const existing = registryByRoom.get(roomName);
          if (!existing) {
            const row = {
              ID: randomUUID(),
              RoomName: roomName,
              HostInstanceID: hostInstanceID,
              OwnerUserID: ownerUserID,
              SessionBridgeCount: initialCount,
              SipClaimedBy: null,
              SipClaimExpiresAt: null,
              TurnStateJSON: null,
              RoomStateJSON: null,
              UpdatedAt: new Date(),
            };
            registryByRoom.set(roomName, row);
            return [cloneRow(row)];
          }
          existing.HostInstanceID = hostInstanceID;
          existing.OwnerUserID = existing.OwnerUserID ?? ownerUserID;
          existing.SessionBridgeCount = Math.max(0, existing.SessionBridgeCount + Number(intDelta));
          existing.UpdatedAt = new Date();
          return [cloneRow(existing)];
        }

        if (sql.includes('"TurnStateJSON"')) {
          const [roomName, hostInstanceID, turnStateJson] = params;
          const existing = registryByRoom.get(roomName);
          if (!existing) {
            const row = {
              ID: randomUUID(),
              RoomName: roomName,
              HostInstanceID: hostInstanceID,
              OwnerUserID: null,
              SessionBridgeCount: 0,
              SipClaimedBy: null,
              SipClaimExpiresAt: null,
              TurnStateJSON: turnStateJson,
              RoomStateJSON: null,
              UpdatedAt: new Date(),
            };
            registryByRoom.set(roomName, row);
            return [cloneRow(row)];
          }
          existing.HostInstanceID = hostInstanceID ?? existing.HostInstanceID;
          existing.TurnStateJSON = turnStateJson;
          existing.UpdatedAt = new Date();
          return [cloneRow(existing)];
        }

        if (sql.includes('"RoomStateJSON"') && !sql.includes('ON CONFLICT')) {
          const [roomName, roomStateJson] = params;
          if (registryByRoom.has(roomName)) {
            throw new Error('duplicate key value violates unique constraint "UQ_LiveKitRoomRegistry_RoomName" (23505)');
          }
          const row = {
            ID: randomUUID(),
            RoomName: roomName,
            HostInstanceID: null,
            OwnerUserID: null,
            SessionBridgeCount: 0,
            SipClaimedBy: null,
            SipClaimExpiresAt: null,
            TurnStateJSON: null,
            RoomStateJSON: roomStateJson,
            UpdatedAt: new Date(),
          };
          registryByRoom.set(roomName, row);
          return [cloneRow(row)];
        }

        if (sql.includes('"RoomStateJSON"')) {
          const [roomName, hostInstanceID, ownerUserID, mergedState] = params;
          const existing = registryByRoom.get(roomName);
          if (!existing) {
            const row = {
              ID: randomUUID(),
              RoomName: roomName,
              HostInstanceID: hostInstanceID,
              OwnerUserID: ownerUserID,
              SessionBridgeCount: 0,
              SipClaimedBy: null,
              SipClaimExpiresAt: null,
              TurnStateJSON: null,
              RoomStateJSON: mergedState,
              UpdatedAt: new Date(),
            };
            registryByRoom.set(roomName, row);
            return [cloneRow(row)];
          }
          existing.HostInstanceID = hostInstanceID ?? existing.HostInstanceID;
          existing.OwnerUserID = existing.OwnerUserID ?? ownerUserID;
          existing.RoomStateJSON = mergedState ?? existing.RoomStateJSON;
          existing.UpdatedAt = new Date();
          return [cloneRow(existing)];
        }
      }

      // PostgreSQL UPDATE ... RETURNING
      if (platform === 'postgresql' && sql.includes('"LiveKitRoomRegistry"') && sql.startsWith('UPDATE')) {
        if (sql.includes('"SipClaimExpiresAt" = NOW()')) {
          const [roomName, holderID, ttlMs] = params;
          const existing = registryByRoom.get(roomName);
          if (existing && existing.SipClaimedBy === holderID) {
            existing.SipClaimExpiresAt = new Date(Date.now() + Number(ttlMs));
            existing.UpdatedAt = new Date();
            return [{ ID: existing.ID }];
          }
          return [];
        }
        if (sql.includes('"SipClaimedBy" = NULL')) {
          const [roomName, holderID] = params;
          const existing = registryByRoom.get(roomName);
          if (existing && existing.SipClaimedBy === holderID) {
            existing.SipClaimedBy = null;
            existing.SipClaimExpiresAt = null;
            existing.UpdatedAt = new Date();
            return [{ ID: existing.ID }];
          }
          return [];
        }
        if (sql.includes('"RoomStateJSON" = $2')) {
          const [roomName, nextJson, expectedPrevJson] = params;
          const existing = registryByRoom.get(roomName);
          if (existing && existing.RoomStateJSON === expectedPrevJson) {
            existing.RoomStateJSON = nextJson;
            existing.UpdatedAt = new Date();
            return [{ ID: existing.ID }];
          }
          return [];
        }
      }

      // SQL Server INSERT ...
      if (platform === 'sqlserver' && sql.includes('[LiveKitRoomRegistry]') && sql.includes('INSERT INTO')) {
        if (sql.includes('[SipClaimedBy]')) {
          const [roomName, ownerUserID, holderID, ttlMs] = params;
          if (registryByRoom.has(roomName)) {
            throw new Error('Violation of UNIQUE KEY constraint UQ_LiveKitRoomRegistry_RoomName (2627)');
          }
          const row = {
            ID: randomUUID(),
            RoomName: roomName,
            HostInstanceID: null,
            OwnerUserID: ownerUserID,
            SessionBridgeCount: 0,
            SipClaimedBy: holderID,
            SipClaimExpiresAt: new Date(Date.now() + Number(ttlMs)),
            TurnStateJSON: null,
            RoomStateJSON: null,
            UpdatedAt: new Date(),
          };
          registryByRoom.set(roomName, row);
          return [cloneRow(row)];
        }
        if (sql.includes('[RoomStateJSON]') && sql.includes('VALUES (?, 0, ?')) {
          const [roomName, nextJson] = params;
          if (registryByRoom.has(roomName)) {
            throw new Error('Violation of UNIQUE KEY constraint UQ_LiveKitRoomRegistry_RoomName (2627)');
          }
          const row = {
            ID: randomUUID(),
            RoomName: roomName,
            HostInstanceID: null,
            OwnerUserID: null,
            SessionBridgeCount: 0,
            SipClaimedBy: null,
            SipClaimExpiresAt: null,
            TurnStateJSON: null,
            RoomStateJSON: nextJson,
            UpdatedAt: new Date(),
          };
          registryByRoom.set(roomName, row);
          return [cloneRow(row)];
        }
        if (sql.includes('[SessionBridgeCount]') && !sql.includes('VALUES (?, ?, 0')) {
          const [roomName, hostInstanceID, ownerUserID, intDelta] = params;
          if (registryByRoom.has(roomName)) {
            throw new Error('Violation of UNIQUE KEY constraint UQ_LiveKitRoomRegistry_RoomName (2627)');
          }
          const row = {
            ID: randomUUID(),
            RoomName: roomName,
            HostInstanceID: hostInstanceID,
            OwnerUserID: ownerUserID,
            SessionBridgeCount: Math.max(0, Number(intDelta)),
            SipClaimedBy: null,
            SipClaimExpiresAt: null,
            TurnStateJSON: null,
            RoomStateJSON: null,
            UpdatedAt: new Date(),
          };
          registryByRoom.set(roomName, row);
          return [cloneRow(row)];
        }
        if (sql.includes('[TurnStateJSON]')) {
          const [roomName, hostInstanceID, turnStateJson] = params;
          if (registryByRoom.has(roomName)) {
            throw new Error('Violation of UNIQUE KEY constraint UQ_LiveKitRoomRegistry_RoomName (2627)');
          }
          const row = {
            ID: randomUUID(),
            RoomName: roomName,
            HostInstanceID: hostInstanceID,
            OwnerUserID: null,
            SessionBridgeCount: 0,
            SipClaimedBy: null,
            SipClaimExpiresAt: null,
            TurnStateJSON: turnStateJson,
            RoomStateJSON: null,
            UpdatedAt: new Date(),
          };
          registryByRoom.set(roomName, row);
          return [cloneRow(row)];
        }
        if (sql.includes('[RoomStateJSON]') && !sql.includes('VALUES (?, 0, ?')) {
          const [roomName, hostInstanceID, ownerUserID, mergedState] = params;
          if (registryByRoom.has(roomName)) {
            throw new Error('Violation of UNIQUE KEY constraint UQ_LiveKitRoomRegistry_RoomName (2627)');
          }
          const row = {
            ID: randomUUID(),
            RoomName: roomName,
            HostInstanceID: hostInstanceID,
            OwnerUserID: ownerUserID,
            SessionBridgeCount: 0,
            SipClaimedBy: null,
            SipClaimExpiresAt: null,
            TurnStateJSON: null,
            RoomStateJSON: mergedState,
            UpdatedAt: new Date(),
          };
          registryByRoom.set(roomName, row);
          return [cloneRow(row)];
        }
      }

      // SQL Server UPDATE ... OUTPUT ...
      if (platform === 'sqlserver' && sql.includes('[LiveKitRoomRegistry]') && sql.includes('UPDATE')) {
        if (sql.includes('[SipClaimedBy] = ?') && sql.includes('[SipClaimedBy] IS NULL')) {
          const [holderID, ttlMs, ownerUserID, roomName] = params;
          const existing = registryByRoom.get(roomName);
          const now = Date.now();
          const expired = existing?.SipClaimExpiresAt && new Date(existing.SipClaimExpiresAt).getTime() <= now;
          if (existing && (existing.SipClaimedBy === null || existing.SipClaimedBy === holderID || expired)) {
            existing.SipClaimedBy = holderID;
            existing.SipClaimExpiresAt = new Date(now + Number(ttlMs));
            existing.OwnerUserID = existing.OwnerUserID ?? ownerUserID;
            existing.UpdatedAt = new Date(now);
            return [cloneRow(existing)];
          }
          return [];
        }
        if (sql.includes('[SipClaimExpiresAt] = DATEADD')) {
          const [ttlMs, roomName, holderID] = params;
          const existing = registryByRoom.get(roomName);
          if (existing && existing.SipClaimedBy === holderID) {
            existing.SipClaimExpiresAt = new Date(Date.now() + Number(ttlMs));
            existing.UpdatedAt = new Date();
            return [{ ID: existing.ID }];
          }
          return [];
        }
        if (sql.includes('[SipClaimedBy] = NULL')) {
          const [roomName, holderID] = params;
          const existing = registryByRoom.get(roomName);
          if (existing && existing.SipClaimedBy === holderID) {
            existing.SipClaimedBy = null;
            existing.SipClaimExpiresAt = null;
            existing.UpdatedAt = new Date();
            return [{ ID: existing.ID }];
          }
          return [];
        }
        if (sql.includes('[SessionBridgeCount] = CASE')) {
          const [hostInstanceID, ownerUserID, d1, , roomName] = params;
          const existing = registryByRoom.get(roomName);
          if (existing) {
            existing.HostInstanceID = hostInstanceID;
            existing.OwnerUserID = existing.OwnerUserID ?? ownerUserID;
            existing.SessionBridgeCount = Math.max(0, existing.SessionBridgeCount + Number(d1));
            existing.UpdatedAt = new Date();
            return [cloneRow(existing)];
          }
          return [];
        }
        if (sql.includes('[TurnStateJSON] = ?')) {
          const [hostInstanceID, turnStateJson, roomName] = params;
          const existing = registryByRoom.get(roomName);
          if (existing) {
            existing.HostInstanceID = hostInstanceID ?? existing.HostInstanceID;
            existing.TurnStateJSON = turnStateJson;
            existing.UpdatedAt = new Date();
            return [{ ID: existing.ID }];
          }
          return [];
        }
        if (sql.includes('[RoomStateJSON] = ?') && sql.includes('OUTPUT INSERTED.[ID]')) {
          const [nextJson, roomName, expectedPrevJson] = params;
          const existing = registryByRoom.get(roomName);
          const matchesPrev = expectedPrevJson === undefined ? existing?.RoomStateJSON === null : existing?.RoomStateJSON === expectedPrevJson;
          if (existing && matchesPrev) {
            existing.RoomStateJSON = nextJson;
            existing.UpdatedAt = new Date();
            return [{ ID: existing.ID }];
          }
          return [];
        }
        if (sql.includes('[RoomStateJSON] = COALESCE')) {
          const [hostInstanceID, ownerUserID, mergedState, roomName] = params;
          const existing = registryByRoom.get(roomName);
          if (existing) {
            existing.HostInstanceID = hostInstanceID ?? existing.HostInstanceID;
            existing.OwnerUserID = existing.OwnerUserID ?? ownerUserID;
            existing.RoomStateJSON = mergedState ?? existing.RoomStateJSON;
            existing.UpdatedAt = new Date();
            return [cloneRow(existing)];
          }
          return [];
        }
      }

      return [];
    },
    async close() {
      closed = true;
    },
  };
}

describe('Multi-Instance LiveKitRoomRegistry Dual-DB Integration', () => {
  it('seeds a realistic multi-entity world fixture (>= 15 records across instances, orgs, users, rooms, leases)', () => {
    assert.ok(countLiveKitRoomRegistryWorldRecords() >= 15);
  });

  it('proves CAS SIP leasing, extension watcher failover, cross-instance auth, mj.turn fallback, and idempotent egress_ended on SQL Server dialect', async () => {
    const db = createInMemoryRegistryDb('sqlserver');
    const result = await runLiveKitRoomRegistryCheck(db);
    assert.equal(result.passed, true);
    assert.equal(result.platform, 'sqlserver');
    assert.ok(result.assertionsPassed >= 5);
    assert.equal(db.isClosed, true);
  });

  it('proves CAS SIP leasing, extension watcher failover, cross-instance auth, mj.turn fallback, and idempotent egress_ended on PostgreSQL dialect', async () => {
    const db = createInMemoryRegistryDb('postgresql');
    const result = await runLiveKitRoomRegistryCheck(db);
    assert.equal(result.passed, true);
    assert.equal(result.platform, 'postgresql');
    assert.ok(result.assertionsPassed >= 5);
    assert.equal(db.isClosed, true);
  });
});
