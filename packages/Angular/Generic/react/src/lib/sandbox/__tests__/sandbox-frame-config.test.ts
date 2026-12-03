import { describe, it, expect } from 'vitest';
import {
  BuildSandboxCspString,
  BuildSandboxFrameConfig,
  BuildSandboxSrcDocHtml,
  FORBIDDEN_SANDBOX_TOKENS,
  ParseAndValidateSandboxOrigin,
  REQUIRED_SANDBOX_ATTRIBUTE,
  ResolveSandboxAttribute,
  SandboxFrameConfigError,
  ValidateCspNonce,
  ValidateSandboxAttribute,
} from '../sandbox-frame-config';

describe('SandboxFrameConfig', () => {
  describe('sandbox attribute enforcement', () => {
    it('strictly emits sandbox="allow-scripts" and rejects every unsafe token', () => {
      expect(ResolveSandboxAttribute()).toBe(REQUIRED_SANDBOX_ATTRIBUTE);
      expect(ResolveSandboxAttribute(['allow-scripts'])).toBe('allow-scripts');

      expect(ValidateSandboxAttribute('allow-scripts').Valid).toBe(true);
      expect(ValidateSandboxAttribute('allow-scripts allow-same-origin').Valid).toBe(false);
      expect(ValidateSandboxAttribute('allow-scripts allow-top-navigation').Valid).toBe(false);
      expect(ValidateSandboxAttribute('allow-scripts allow-forms').Valid).toBe(false);
      expect(ValidateSandboxAttribute('').Valid).toBe(false);

      for (const forbidden of FORBIDDEN_SANDBOX_TOKENS) {
        expect(() => ResolveSandboxAttribute(['allow-scripts', forbidden])).toThrow(SandboxFrameConfigError);
      }
      expect(() => ResolveSandboxAttribute([])).toThrow(SandboxFrameConfigError);
    });
  });

  describe('CSP generation for HTTPS and packaged app:// protocols', () => {
    it('supports https:// and app:// origins while locking down egress, frames, forms, and base-uri', () => {
      const csp = BuildSandboxCspString({
        ScriptNonce: 'abc123XYZ_-',
        ScriptOrigins: ['https://assets.example.com:8443', 'app://mj-desktop/libs'],
        StyleOrigins: ['https://assets.example.com:8443', 'app://mj-desktop'],
        ImgOrigins: ['https://cdn.example.com'],
        FontOrigins: ['app://mj-mobile'],
      });

      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("connect-src 'none'");
      expect(csp).toContain("frame-src 'none'");
      expect(csp).toContain("form-action 'none'");
      expect(csp).toContain("base-uri 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("script-src 'nonce-abc123XYZ_-' https://assets.example.com:8443 app://mj-desktop/libs");
      expect(csp).toContain('style-src https://assets.example.com:8443 app://mj-desktop');
      expect(csp).toContain('img-src https://cdn.example.com');
      expect(csp).toContain('font-src app://mj-mobile');
      expect(csp).not.toContain('unsafe-eval');
    });

    it('defaults script-src, style-src, img-src, and font-src to none when omitted', () => {
      const config = BuildSandboxFrameConfig();
      expect(config.SandboxAttribute).toBe('allow-scripts');
      expect(config.AllowNetworkEgress).toBe(false);
      expect(config.AllowSameOrigin).toBe(false);
      expect(config.AllowTopNavigation).toBe(false);
      expect(config.AllowForms).toBe(false);

      expect(config.ContentSecurityPolicy).toContain("script-src 'none'");
      expect(config.ContentSecurityPolicy).toContain("style-src 'none'");
      expect(config.ContentSecurityPolicy).toContain("img-src 'none'");
      expect(config.ContentSecurityPolicy).toContain("font-src 'none'");
    });

    it('rejects insecure schemes, wildcards, credentials, traversal, and header injection', () => {
      expect(() => ParseAndValidateSandboxOrigin('http://insecure.example.com')).toThrow(SandboxFrameConfigError);
      expect(() => ParseAndValidateSandboxOrigin('ws://socket.example.com')).toThrow(SandboxFrameConfigError);
      expect(() => ParseAndValidateSandboxOrigin('javascript:alert(1)')).toThrow(SandboxFrameConfigError);
      expect(() => ParseAndValidateSandboxOrigin('data:text/javascript,alert(1)')).toThrow(SandboxFrameConfigError);
      expect(() => ParseAndValidateSandboxOrigin('https://*.example.com')).toThrow(SandboxFrameConfigError);
      expect(() => ParseAndValidateSandboxOrigin('https://user:pass@example.com')).toThrow(SandboxFrameConfigError);
      expect(() => ParseAndValidateSandboxOrigin('https://example.com/../secret')).toThrow(SandboxFrameConfigError);
      expect(() => ParseAndValidateSandboxOrigin('https://example.com;connect-src *')).toThrow(SandboxFrameConfigError);
      expect(() => ValidateCspNonce('bad;nonce"')).toThrow(SandboxFrameConfigError);
    });
  });

  describe('BuildSandboxSrcDocHtml', () => {
    it('produces escaped CSP meta tag, no-referrer meta, and nonce-protected bootstrap script', () => {
      const nonce = 'nonce-MjSandbox-2026';
      const config = BuildSandboxFrameConfig({
        ScriptNonce: nonce,
        ScriptOrigins: ['app://mj-desktop'],
      });

      const html = BuildSandboxSrcDocHtml({
        ChannelId: 'chan-99',
        Config: config,
        ScriptNonce: nonce,
        Title: 'Widget "A" <Test>',
        ScriptUrls: ['app://mj-desktop/runtime.js'],
        StyleUrls: ['https://cdn.example.com/theme.css'],
      });

      expect(html).toContain('<meta http-equiv="Content-Security-Policy"');
      expect(html).toContain('<meta name="referrer" content="no-referrer">');
      expect(html).toContain('<title>Widget &quot;A&quot; &lt;Test&gt;</title>');
      expect(html).toContain(`<script nonce="${nonce}">`);
      expect(html).toContain('app://mj-desktop/runtime.js');
      expect(html).toContain('https://cdn.example.com/theme.css');
      expect(html).toContain('mj-sandbox-root');
    });

    it('generates an internal bootstrap nonce and updates script-src when ScriptNonce is omitted (CR-1)', () => {
      const config = BuildSandboxFrameConfig();
      expect(config.ContentSecurityPolicy).toContain("script-src 'none'");

      const html = BuildSandboxSrcDocHtml({
        ChannelId: 'chan-no-nonce',
        Config: config,
      });

      const scriptMatch = html.match(/<script nonce="([0-9a-f]+)">/);
      expect(scriptMatch).not.toBeNull();
      const generatedNonce = scriptMatch![1];
      expect(generatedNonce.length).toBe(32);
      expect(html).toContain(`'nonce-${generatedNonce}'`);
      expect(html).not.toContain("script-src 'none'");
      expect(html).toContain("Type !== 'port-transfer'");
      expect(html).toContain('"chan-no-nonce"');
    });

    it('includes independent BootstrapScriptNonce alongside caller ScriptNonce and ScriptOrigins', () => {
      const callerNonce = 'caller-runtime-nonce';
      const bootstrapNonce = 'boot-internal-nonce';
      const config = BuildSandboxFrameConfig({
        ScriptNonce: callerNonce,
        BootstrapScriptNonce: bootstrapNonce,
        ScriptOrigins: ['https://cdn.example.com'],
      });

      expect(config.ContentSecurityPolicy).toContain(`script-src 'nonce-${callerNonce}' 'nonce-${bootstrapNonce}' https://cdn.example.com`);

      const html = BuildSandboxSrcDocHtml({
        ChannelId: 'chan-dual-nonce',
        Config: config,
        ScriptNonce: callerNonce,
        BootstrapScriptNonce: bootstrapNonce,
      });

      expect(html).toContain(`<script nonce="${bootstrapNonce}">`);
      expect(html).not.toContain(`<script nonce="${callerNonce}">`);
    });

    it('omits bootstrap script when IncludeBootstrapScript is false', () => {
      const config = BuildSandboxFrameConfig();
      const html = BuildSandboxSrcDocHtml({
        ChannelId: 'chan-custom-transport',
        Config: config,
        IncludeBootstrapScript: false,
      });

      expect(html).not.toContain('port-transfer');
      expect(html).toContain("script-src 'none'");
    });
  });
});
