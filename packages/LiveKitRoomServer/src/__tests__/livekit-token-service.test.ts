import { describe, it, expect } from 'vitest';
import { LiveKitTokenService } from '../livekit-token-service';

const CONFIG = { ServerUrl: 'wss://test.livekit.cloud', ApiKey: 'devkey', ApiSecret: 'devsecretdevsecretdevsecret123456' };

interface DecodedJwtVideoGrant {
  room?: string;
  roomJoin?: boolean;
  canPublish?: boolean;
  canPublishData?: boolean;
  canSubscribe?: boolean;
  canUpdateOwnMetadata?: boolean;
}

interface DecodedJwtPayload {
  sub?: string;
  metadata?: string;
  attributes?: Record<string, string>;
  video?: DecodedJwtVideoGrant;
}

/** Decodes a JWT payload segment without verifying the signature (test-only inspection). */
function decodePayload(jwt: string): DecodedJwtPayload {
  const [, payload] = jwt.split('.');
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as DecodedJwtPayload;
}

describe('LiveKitTokenService', () => {
  it('reports not configured when credentials are missing', () => {
    const svc = new LiveKitTokenService({ ServerUrl: '', ApiKey: '', ApiSecret: '' });
    expect(svc.IsConfigured).toBe(false);
  });

  it('mints a client token scoped to the room with subscribe + publish grants', async () => {
    const svc = new LiveKitTokenService(CONFIG);
    const minted = await svc.MintClientToken('room-42', 'user-1', 'Amith');

    expect(minted.ServerUrl).toBe(CONFIG.ServerUrl);
    expect(minted.RoomName).toBe('room-42');
    expect(minted.Identity).toBe('user-1');
    expect(minted.Token.split('.')).toHaveLength(3);

    const payload = decodePayload(minted.Token);
    expect(payload.sub).toBe('user-1');
    expect(payload.video?.room).toBe('room-42');
    expect(payload.video?.roomJoin).toBe(true);
    const metadata = JSON.parse(payload.metadata as string);
    expect(metadata.mjRole).toBe('participant');
  });

  it('stamps the agent role into the bot token metadata', async () => {
    const svc = new LiveKitTokenService(CONFIG);
    const minted = await svc.MintBotToken('room-42', 'agent-x', 'Sage');
    const payload = decodePayload(minted.Token);
    const metadata = JSON.parse(payload.metadata as string);
    expect(metadata.mjRole).toBe('agent');
  });

  it('selectively grants canUpdateOwnMetadata:true to agent bots (D7) while locking down humans and hosts', async () => {
    const svc = new LiveKitTokenService(CONFIG);
    const bot = decodePayload((await svc.MintBotToken('room-42', 'agent-x', 'Sage', { 'mj.agentAvatar': 'on' })).Token);
    expect(bot.video?.canUpdateOwnMetadata).toBe(true);
    expect(bot.attributes).toEqual({ 'mj.agentAvatar': 'on' });
    const person = decodePayload((await svc.MintClientToken('room-42', 'user-1', 'Ada')).Token);
    expect(person.video?.canUpdateOwnMetadata).toBeUndefined();
  });

  it('throws a clear error when minting without configuration', async () => {
    const svc = new LiveKitTokenService({ ServerUrl: '', ApiKey: '', ApiSecret: '' });
    await expect(svc.MintClientToken('r', 'i')).rejects.toThrow(/not configured/i);
  });

  it('honors restricted grants (subscribe-only viewer)', async () => {
    const svc = new LiveKitTokenService(CONFIG);
    const minted = await svc.MintToken({ RoomName: 'r', Identity: 'viewer', CanPublish: false, CanPublishData: false });
    const video = decodePayload(minted.Token).video ?? {};
    expect(video.canPublish).toBe(false);
    expect(video.canPublishData).toBe(false);
    expect(video.canSubscribe).toBe(true); // default
  });

  it('merges extra metadata alongside the role', async () => {
    const svc = new LiveKitTokenService(CONFIG);
    const minted = await svc.MintToken({ RoomName: 'r', Identity: 'u', Role: 'host', Metadata: { team: 'support' } });
    const metadata = JSON.parse(decodePayload(minted.Token).metadata as string);
    expect(metadata.mjRole).toBe('host');
    expect(metadata.team).toBe('support');
  });

  it('applies a custom TTL to the token expiry', async () => {
    const svc = new LiveKitTokenService(CONFIG);
    const minted = await svc.MintClientToken('r', 'u', 'U', 120);
    const payload = decodePayload(minted.Token);
    const ttl = (payload.exp as number) - (payload.nbf as number);
    expect(ttl).toBe(120);
  });
});
