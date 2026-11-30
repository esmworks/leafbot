import { describe, expect, it } from 'vitest';
import { inboundBase } from './inbound-address';

describe('where another service calls the server', () => {
  const relay = 'https://signal.example.com/v1/in/host_aaaaaaaa';

  it('is the address the person set, even when the relay offers one', () => {
    expect(
      inboundBase({ publicUrl: 'https://bots.example.com', ingressUrl: relay }, 'http://127.0.0.1:4319'),
    ).toBe('https://bots.example.com');
  });

  it('is the relay entry when the server has no address of its own', () => {
    expect(inboundBase({ publicUrl: null, ingressUrl: relay }, 'http://127.0.0.1:4319')).toBe(relay);
    expect(inboundBase({ ingressUrl: relay })).toBe(relay);
    expect(inboundBase({ publicUrl: '', ingressUrl: relay })).toBe(relay);
  });

  it('falls back to this computer only for its own server, and otherwise is none', () => {
    expect(inboundBase({ publicUrl: null }, 'http://127.0.0.1:4319')).toBe('http://127.0.0.1:4319');
    expect(inboundBase({ publicUrl: null })).toBeNull();
    expect(inboundBase(undefined)).toBeNull();
  });
});
