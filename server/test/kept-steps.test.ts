import { describe, expect, it } from 'vitest';
import { KeptSteps } from '../src/runtime/kept-steps';

describe('the steps a turn keeps', () => {
  it('marks the step of a call that failed', () => {
    const s = new KeptSteps(10);
    s.keep('Read', { path: 'a' }, { tool: 'Read', step: 'Read a' });
    s.keep('Bash', { command: 'ls' }, { tool: 'Bash', step: 'Run ls' });
    s.mark('Bash', { command: 'ls' }, 'failed');
    expect(s.list).toEqual([
      { tool: 'Read', step: 'Read a' },
      { tool: 'Bash', step: 'Run ls', outcome: 'failed' },
    ]);
  });

  it('marks the latest unmarked one when the same call ran twice', () => {
    const s = new KeptSteps(10);
    s.keep('Bash', { command: 'make' }, { tool: 'Bash', step: 'make' });
    s.mark('Bash', { command: 'make' }, 'failed');
    s.keep('Bash', { command: 'make' }, { tool: 'Bash', step: 'make' });
    s.mark('Bash', { command: 'make' }, 'failed');
    expect(s.list.map((x) => x.outcome)).toEqual(['failed', 'failed']);
  });

  it('keeps a refusal when the engine later reports it as a failure', () => {
    const s = new KeptSteps(10);
    s.keep('send_mail', { to: 'x' }, { tool: 'send_mail', step: 'Send' });
    s.mark('send_mail', { to: 'x' }, 'refused');
    s.mark('send_mail', { to: 'x' }, 'failed');
    expect(s.list[0]!.outcome).toBe('refused');
  });

  it('marks nothing for another call, or for one past the limit', () => {
    const s = new KeptSteps(1);
    s.keep('Read', { path: 'a' }, { tool: 'Read', step: 'Read a' });
    s.keep('Read', { path: 'b' }, { tool: 'Read', step: 'Read b' });
    s.mark('Read', { path: 'b' }, 'failed');
    s.mark('Read', { path: 'c' }, 'failed');
    expect(s.list).toEqual([{ tool: 'Read', step: 'Read a' }]);
  });
});
