import { describe, expect, it } from 'vitest';
import {
  buildAddRuleArgs,
  buildDefaultsCommands,
  isValidAddressOrCidr,
  isValidPortOrRange,
  parseBridgeRequest,
  parseUfwStatus,
} from '../src/parser.js';

describe('ufw-bridge parser', () => {
  it('validates IPv4, IPv6, CIDR, and any', () => {
    expect(isValidAddressOrCidr('any')).toBe(true);
    expect(isValidAddressOrCidr('192.168.1.10')).toBe(true);
    expect(isValidAddressOrCidr('10.0.0.0/8')).toBe(true);
    expect(isValidAddressOrCidr('2001:db8::/32')).toBe(true);
    expect(isValidAddressOrCidr('999.999.1.1')).toBe(false);
    expect(isValidAddressOrCidr('10.0.0.0/33')).toBe(false);
    expect(isValidAddressOrCidr('10.0.0.0; rm -rf /')).toBe(false);
  });

  it('validates ports and port ranges', () => {
    expect(isValidPortOrRange('22')).toBe(true);
    expect(isValidPortOrRange('8000:8100')).toBe(true);
    expect(isValidPortOrRange('0')).toBe(false);
    expect(isValidPortOrRange('70000')).toBe(false);
    expect(isValidPortOrRange('8100:8000')).toBe(false);
    expect(isValidPortOrRange('22;id')).toBe(false);
  });

  it('builds safe argv arrays for add_rule', () => {
    expect(
      buildAddRuleArgs({
        action: 'allow',
        direction: 'in',
        protocol: 'tcp',
        port: '443',
        from: '192.168.1.0/24',
        interfaceName: 'eth0',
        comment: 'HTTPS LAN',
        insertAt: 1,
      }),
    ).toEqual([
      'insert',
      '1',
      'allow',
      'in',
      'on',
      'eth0',
      'from',
      '192.168.1.0/24',
      'to',
      'any',
      'port',
      '443',
      'proto',
      'tcp',
      'comment',
      'HTTPS LAN',
    ]);

    expect(
      buildAddRuleArgs({
        action: 'allow',
        direction: 'in',
        protocol: 'any',
        appProfile: 'OpenSSH',
      }),
    ).toEqual(['allow', 'in', 'from', 'any', 'to', 'any', 'app', 'OpenSSH']);
  });

  it('builds defaults commands', () => {
    expect(
      buildDefaultsCommands({ incoming: 'deny', outgoing: 'allow', logging: 'medium' }),
    ).toEqual([
      ['default', 'deny', 'incoming'],
      ['default', 'allow', 'outgoing'],
      ['logging', 'medium'],
    ]);
  });

  it('rejects invalid bridge requests', () => {
    expect(() =>
      parseBridgeRequest(
        JSON.stringify({
          id: '1',
          action: 'add_rule',
          payload: { action: 'allow', direction: 'in', protocol: 'tcp', port: '22;whoami' },
        }),
      ),
    ).toThrow();
  });

  it('parses ufw status verbose, numbered rules, and app list', () => {
    const verbose = `Status: active
Logging: on (low)
Default: deny (incoming), allow (outgoing), disabled (routed)
New profiles: skip`;

    const numbered = `Status: active

     To                         Action      From
     --                         ------      ----
[ 1] 22/tcp                     ALLOW IN    Anywhere                   # SSH access
[ 2] 80/tcp on eth0             ALLOW IN    192.168.1.0/24
[ 3] 443                        ALLOW OUT   Anywhere                   (out)
[ 4] 22/tcp (v6)                ALLOW IN    Anywhere (v6)`;

    const apps = `Available applications:
  Nginx Full
  OpenSSH`;

    const parsed = parseUfwStatus(verbose, numbered, apps);
    expect(parsed.active).toBe(true);
    expect(parsed.logging).toBe('low');
    expect(parsed.defaultIncoming).toBe('deny');
    expect(parsed.defaultOutgoing).toBe('allow');
    expect(parsed.defaultRouted).toBeNull();
    expect(parsed.appProfiles).toEqual(['Nginx Full', 'OpenSSH']);
    expect(parsed.rules).toHaveLength(4);
    expect(parsed.rules[0]).toMatchObject({
      number: 1,
      to: '22/tcp',
      action: 'ALLOW',
      direction: 'in',
      from: 'Anywhere',
      ipv6: false,
      comment: 'SSH access',
    });
    expect(parsed.rules[1]).toMatchObject({
      number: 2,
      to: '80/tcp',
      interfaceIn: 'eth0',
      from: '192.168.1.0/24',
    });
    expect(parsed.rules[2]).toMatchObject({
      number: 3,
      direction: 'out',
      from: 'Anywhere',
    });
    expect(parsed.rules[3]).toMatchObject({
      number: 4,
      ipv6: true,
    });
  });
});
