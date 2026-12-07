import { describe, expect, it } from 'vitest';
import { isSecureTransport } from '../src/lib/transport.js';

describe('secure transport detection', () => {
  it('accepts HTTPS even through a proxy', () => {
    expect(isSecureTransport('https', '203.0.113.10', true)).toBe(true);
  });

  it('accepts direct loopback HTTP only', () => {
    expect(isSecureTransport('http', '127.0.0.1', false)).toBe(true);
    expect(isSecureTransport('http', '::1', false)).toBe(true);
    expect(isSecureTransport('http', '::ffff:127.0.0.1', false)).toBe(true);
  });

  it('rejects plain HTTP from the network', () => {
    expect(isSecureTransport('http', '203.0.113.10', false)).toBe(false);
  });

  it('rejects loopback HTTP when a proxy forwarded the request', () => {
    expect(isSecureTransport('http', '127.0.0.1', true)).toBe(false);
  });
});
