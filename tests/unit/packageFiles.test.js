import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';

// The agent skill (skills/shumi/SKILL.md) teaches agents the workflows, freshness checks and
// when to stop. It was left out of the npm package because "files" listed only bin/ and src/.
describe('npm package contents', () => {
  it('ships the agent skill', () => {
    const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { encoding: 'utf8' });
    const files = JSON.parse(out)[0].files.map((f) => f.path);
    expect(files).toContain('skills/shumi/SKILL.md');
  });
});
