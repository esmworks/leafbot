import { describe, expect, it } from 'vitest';
import { shellBody, shellScript } from '../src/services/shell-parts';

describe('a command run through a shell of its own', () => {
  it('is the script the shell runs', () => {
    expect(shellScript("/usr/bin/bash -lc 'pwd; ls -la'")).toBe('pwd; ls -la');
    expect(shellScript(`/usr/bin/bash -lc "sed -n '55,100p' build.cjs"`)).toBe("sed -n '55,100p' build.cjs");
    expect(shellScript('bash -c "echo \\"hi\\""')).toBe('echo "hi"');
    expect(shellScript(`/bin/sh -c 'sed -i '"'"'s/a/b/'"'"' f'`)).toBe("sed -i 's/a/b/' f");
    expect(shellScript("zsh -lc 'git push origin main'")).toBe('git push origin main');
  });

  it('stays as it was when the line does more than start the shell', () => {
    for (const line of [
      'ls -la',
      "/usr/bin/bash -lc 'ls' && rm x",
      "/usr/bin/bash -lc 'ls' extra",
      '/usr/bin/bash -lc "echo $HOME"',
      '/usr/bin/bash -lc "echo `id`"',
      "/usr/bin/bash -lc 'unclosed",
      'bash -lc ls;id',
      'python3 -c "print(1)"',
    ]) {
      expect(shellScript(line)).toBe(line);
    }
  });

  it('loosely, for rules that must not be stepped around, whatever the quoting', () => {
    expect(shellBody('/usr/bin/bash -lc "git push origin $BRANCH"')).toBe('git push origin $BRANCH');
    expect(shellBody("bash -c 'rm -rf x'")).toBe('rm -rf x');
    expect(shellBody('git push')).toBeNull();
  });
});
