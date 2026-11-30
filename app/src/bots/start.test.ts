import { describe, expect, it } from 'vitest';
import type { ServerEntry } from './account';
import { startSignedOut } from './start';

const here: ServerEntry = {
  id: 'this-computer',
  name: 'This computer',
  role: 'owner',
  publicKey: '',
  seenAt: 0,
};

describe('startSignedOut', () => {
  it("lists this computer's server alone and opens it, with the sign-in left for later", () => {
    expect(startSignedOut(here)).toEqual({ at: 'servers', servers: [here], pick: here, signedIn: false });
  });

  it('asks for the sign-in where there is no server on this computer', () => {
    expect(startSignedOut(null)).toEqual({ at: 'signIn' });
  });
});
