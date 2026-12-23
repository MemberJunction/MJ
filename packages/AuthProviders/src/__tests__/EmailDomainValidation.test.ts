import { describe, it, expect } from 'vitest';
import { PUBLIC_EMAIL_DOMAINS, ValidateOrganizationEmailDomain } from '../index.js';

describe('ValidateOrganizationEmailDomain', () => {
  it('accepts and normalizes valid corporate domains', () => {
    expect(ValidateOrganizationEmailDomain('Acme.ORG')).toEqual({
      Valid: true,
      Normalized: 'acme.org',
    });
    expect(ValidateOrganizationEmailDomain('  @sub.acme-corp.co.uk  ')).toEqual({
      Valid: true,
      Normalized: 'sub.acme-corp.co.uk',
    });
  });

  it('rejects public consumer email providers and their subdomains', () => {
    for (const domain of [
      'gmail.com',
      'OUTLOOK.COM',
      '@yahoo.com',
      'proton.me',
      'mailinator.com',
      'mail.gmail.com',
      'sub.corp.mailinator.com',
      'team.outlook.com',
    ]) {
      const result = ValidateOrganizationEmailDomain(domain);
      expect(result.Valid).toBe(false);
      expect(result.Error).toMatch(/public email provider/i);
    }
    expect(PUBLIC_EMAIL_DOMAINS.has('gmail.com')).toBe(true);
  });

  it('accepts punycode TLDs and rejects mixed alphanumeric non-punycode TLDs', () => {
    expect(ValidateOrganizationEmailDomain('acme.xn--p1ai')).toEqual({
      Valid: true,
      Normalized: 'acme.xn--p1ai',
    });
    expect(ValidateOrganizationEmailDomain('acme.1com').Valid).toBe(false);
    expect(ValidateOrganizationEmailDomain('acme.c0m').Valid).toBe(false);
  });

  it('rejects smuggling inputs, full emails, URLs, whitespace, and malformed labels', () => {
    const invalidInputs = [
      '',
      '   ',
      'alice@acme.org',
      'https://acme.org',
      'acme.org/login',
      'acme.org\\path',
      'acme org.com',
      '.acme.org',
      'acme.org.',
      '-acme.org',
      'acme-.org',
      'acme..org',
      'localhost',
      'acme.123',
      'a'.repeat(64) + '.com',
      'a.'.repeat(130) + 'com',
    ];

    for (const bad of invalidInputs) {
      expect(ValidateOrganizationEmailDomain(bad).Valid).toBe(false);
    }
  });
});
