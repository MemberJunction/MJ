import { describe, expect, it } from 'vitest';
import {
  ClassifyMJAPIError,
  DEFAULT_MJAPI_BASE_URL,
  NormalizeMJAPIEndpoints,
  ResolveInitialConnectionSettings,
} from '../lib/mjapi-config.js';

describe('mjapi-config', () => {
  describe('NormalizeMJAPIEndpoints', () => {
    it('appends /graphql and derives ws url from base http URL', () => {
      const result = NormalizeMJAPIEndpoints('http://localhost:4085');
      expect(result).toEqual({
        BaseUrl: 'http://localhost:4085',
        GraphQLUrl: 'http://localhost:4085/graphql',
        WsUrl: 'ws://localhost:4085/graphql',
      });
    });

    it('preserves existing /graphql path and upgrades https to wss', () => {
      const result = NormalizeMJAPIEndpoints('https://api.example.com/mj/graphql/');
      expect(result).toEqual({
        BaseUrl: 'https://api.example.com/mj',
        GraphQLUrl: 'https://api.example.com/mj/graphql',
        WsUrl: 'wss://api.example.com/mj/graphql',
      });
    });

    it('uses explicit WS URL when provided', () => {
      const result = NormalizeMJAPIEndpoints('http://localhost:4085', 'ws://custom.local:9000/ws');
      expect(result.WsUrl).toBe('ws://custom.local:9000/ws');
    });

    it('rejects empty and non-HTTP URLs', () => {
      expect(() => NormalizeMJAPIEndpoints('  ')).toThrow(/required/i);
      expect(() => NormalizeMJAPIEndpoints('ftp://localhost:4085')).toThrow(/unsupported/i);
      expect(() => NormalizeMJAPIEndpoints('not-a-url')).toThrow(/invalid/i);
    });
  });

  describe('ResolveInitialConnectionSettings', () => {
    it('defaults to localhost:4085 when env and query params are absent', () => {
      const settings = ResolveInitialConnectionSettings({});
      expect(settings.BaseUrl).toBe(DEFAULT_MJAPI_BASE_URL);
      expect(settings.GraphQLUrl).toBe(`${DEFAULT_MJAPI_BASE_URL}/graphql`);
      expect(settings.Token).toBe('');
      expect(settings.UserApiKey).toBe('');
    });

    it('prefers ?mjapi= query parameter over VITE_MJAPI_URL while preserving env auth', () => {
      const settings = ResolveInitialConnectionSettings(
        {
          BaseUrl: 'http://localhost:4000',
          Token: 'jwt-value',
          UserApiKey: 'mj_sk_example',
        },
        '?mjapi=http://localhost:4085',
      );
      expect(settings.BaseUrl).toBe('http://localhost:4085');
      expect(settings.Token).toBe('jwt-value');
      expect(settings.UserApiKey).toBe('mj_sk_example');
    });
  });

  describe('ClassifyMJAPIError', () => {
    it('classifies auth, network, graphql, and unknown errors accurately', () => {
      expect(ClassifyMJAPIError('401 Unauthorized: invalid JWT')).toBe('auth');
      expect(ClassifyMJAPIError('User has no roles assigned')).toBe('auth');
      expect(ClassifyMJAPIError('Failed to fetch')).toBe('network');
      expect(ClassifyMJAPIError('connect ECONNREFUSED 127.0.0.1:4085')).toBe('network');
      expect(ClassifyMJAPIError('GraphQL validation error')).toBe('graphql');
      expect(ClassifyMJAPIError('Unexpected runtime issue')).toBe('unknown');
    });
  });
});
