import { describe, expect, it } from 'vitest';
import { isLocalAddress, localCandidate, localOnlySdp } from '../src/tunnel/lan';

describe('addresses that stay on the local network', () => {
  it('takes loopback, private and link-local IPv4', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.20', '169.254.7.7'])
      expect(isLocalAddress(ip), ip).toBe(true);
  });

  it('refuses public IPv4, including the ranges next to the private ones', () => {
    for (const ip of ['8.8.8.8', '172.15.0.1', '172.32.0.1', '192.169.0.1', '100.64.0.1', '169.255.0.1'])
      expect(isLocalAddress(ip), ip).toBe(false);
  });

  it('takes loopback, unique-local and link-local IPv6, also as mapped IPv4', () => {
    for (const ip of [
      '::1',
      'fd12:3456::1',
      'fc00::5',
      'fe80::1',
      'febf::1',
      '[fe80::1]',
      'fe80::1%en0',
      '::ffff:192.168.1.4',
    ])
      expect(isLocalAddress(ip), ip).toBe(true);
  });

  it('refuses global IPv6', () => {
    for (const ip of ['2001:db8::1', '2a00:1450::1', 'fec0::1', '::ffff:8.8.8.8'])
      expect(isLocalAddress(ip), ip).toBe(false);
  });

  it('takes the mDNS names browsers use for their local addresses, and no other name', () => {
    expect(isLocalAddress('3f0c2a8e-1c2b-4d5e-9f00-0123456789ab.local')).toBe(true);
    expect(isLocalAddress('example.com')).toBe(false);
    expect(isLocalAddress('local')).toBe(false);
  });
});

describe('candidates', () => {
  it('takes host candidates on local addresses, with or without the SDP prefix', () => {
    expect(localCandidate('candidate:1 1 UDP 2122 192.168.1.5 5000 typ host')).toBe(true);
    expect(localCandidate('a=candidate:1 1 udp 2122 fd00::7 5000 typ host generation 0')).toBe(true);
    expect(localCandidate('candidate:1 1 tcp 1 10.0.0.2 9 typ host tcptype passive')).toBe(true);
    expect(localCandidate('candidate:1 1 udp 1 abcd-ef.local 5000 typ host')).toBe(true);
  });

  it('refuses anything that is not a host candidate, even on a local address', () => {
    expect(localCandidate('candidate:1 1 udp 1 192.168.1.5 5000 typ srflx raddr 0.0.0.0 rport 0')).toBe(
      false,
    );
    expect(localCandidate('candidate:1 1 udp 1 10.0.0.2 5000 typ relay raddr 0.0.0.0 rport 0')).toBe(false);
    expect(localCandidate('candidate:1 1 udp 1 10.0.0.2 5000 typ prflx')).toBe(false);
  });

  it('refuses host candidates on public addresses and anything malformed', () => {
    expect(localCandidate('candidate:1 1 udp 1 8.8.8.8 5000 typ host')).toBe(false);
    expect(localCandidate('candidate:1 1 udp 1 2001:db8::1 5000 typ host')).toBe(false);
    expect(localCandidate('')).toBe(false);
    expect(localCandidate('candidate:1 1 udp')).toBe(false);
  });
});

describe('an SDP for this network only', () => {
  it('drops the candidate lines that are not local and keeps the rest', () => {
    const sdp = [
      'v=0',
      'a=ice-ufrag:abcd',
      'a=candidate:1 1 udp 1 192.168.1.5 5000 typ host',
      'a=candidate:2 1 udp 1 203.0.113.9 5000 typ srflx raddr 0.0.0.0 rport 0',
      'a=candidate:3 1 udp 1 10.0.0.2 5000 typ relay raddr 0.0.0.0 rport 0',
      'a=end-of-candidates',
      'a=fingerprint:sha-256 AA:BB',
      '',
    ].join('\r\n');
    expect(localOnlySdp(sdp)).toBe(
      [
        'v=0',
        'a=ice-ufrag:abcd',
        'a=candidate:1 1 udp 1 192.168.1.5 5000 typ host',
        'a=end-of-candidates',
        'a=fingerprint:sha-256 AA:BB',
        '',
      ].join('\r\n'),
    );
  });
});
