import { describe, it, expect } from 'vitest';
import { CHANNEL_ICON_CLASSES, IsEmailOrSmsChannel, ResolveCommunicationProviderVisual } from './communication-provider-registry';

describe('ResolveCommunicationProviderVisual', () => {
  it.each([
    ['Twilio', 'twilio', 'SMS', 'fa-solid fa-comment-sms', 'twilio'],
    ['Telnyx', 'telnyx', 'SMS', 'fa-solid fa-comment-sms', 'sms'],
    ['SignalWire', 'signalwire', 'SMS', 'fa-solid fa-comment-sms', 'sms'],
    ['Vonage Messages', 'vonage', 'SMS', 'fa-solid fa-comment-sms', 'sms'],
    ['SendGrid', 'sendgrid', 'Email', 'fa-solid fa-envelope', 'sendgrid'],
    ['Postmark', 'postmark', 'Email', 'fa-solid fa-envelope', 'postmark'],
    ['Microsoft Graph', 'msgraph', 'Email', 'fa-brands fa-microsoft', 'msgraph'],
    ['Gmail', 'gmail', 'Email', 'fa-brands fa-google', 'gmail'],
    ['Expo Push', 'expo', 'Push', 'fa-solid fa-mobile-screen-button', 'expo-push'],
    ['Slack', 'slack', 'Messaging', 'fa-brands fa-slack', ''],
    ['Amazon SES', 'aws-ses', 'Email', 'fa-brands fa-aws', ''],
  ])('%s → key %s, %s', (name, key, channel, icon, logo) => {
    expect(ResolveCommunicationProviderVisual(name)).toEqual({ Key: key, Channel: channel, IconClass: icon, LogoClass: logo });
  });

  it('keeps the historical Twilio presentation unchanged', () => {
    expect(ResolveCommunicationProviderVisual('TWILIO')).toMatchObject({ Key: 'twilio', LogoClass: 'twilio' });
  });

  it('does not treat "ses" inside another word as Amazon SES', () => {
    expect(ResolveCommunicationProviderVisual('Messages Hub').Key).toBe('messages-hub');
  });

  it('classifies an unknown provider from its base message types (SMS wins over Email)', () => {
    expect(ResolveCommunicationProviderVisual('Acme Carrier', ['Email', 'SMS'])).toEqual({
      Key: 'acme-carrier',
      Channel: 'SMS',
      IconClass: CHANNEL_ICON_CLASSES.SMS,
      LogoClass: 'sms',
    });
    expect(ResolveCommunicationProviderVisual('Acme Notify', ['Push']).Channel).toBe('Push');
  });

  it('falls back to name keywords, then to a neutral generic icon', () => {
    expect(ResolveCommunicationProviderVisual('Regional SMS Gateway').Channel).toBe('SMS');
    expect(ResolveCommunicationProviderVisual('Acme SIP Voice').Channel).toBe('Voice');
    expect(ResolveCommunicationProviderVisual('Acme Mailer').Channel).toBe('Email');
    expect(ResolveCommunicationProviderVisual('Mystery')).toEqual({ Key: 'mystery', Channel: 'Other', IconClass: 'fa-solid fa-server', LogoClass: '' });
    expect(ResolveCommunicationProviderVisual('').Key).toBe('provider');
    expect(ResolveCommunicationProviderVisual(null).Channel).toBe('Other');
  });

  it('IsEmailOrSmsChannel', () => {
    expect(IsEmailOrSmsChannel('SMS')).toBe(true);
    expect(IsEmailOrSmsChannel('Email')).toBe(true);
    expect(IsEmailOrSmsChannel('Push')).toBe(false);
  });
});
