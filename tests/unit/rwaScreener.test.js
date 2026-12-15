import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

const apiGet = vi.fn();
vi.mock('../../src/lib/api-client.js', async (orig) => ({ ...(await orig()), apiGet }));

const { registerRwaCommand } = await import('../../src/commands/rwa.js');

async function run(...args) {
  const program = new Command().exitOverride();
  registerRwaCommand(program);
  await program.parseAsync(['node', 'shumi', 'rwa', 'screener', ...args]);
}

describe('rwa screener', () => {
  beforeEach(() => {
    apiGet.mockReset().mockResolvedValue({ schemaVersion: 1, data: { count: 0, returned: 0, rows: [] }, meta: {} });
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  });
  afterEach(() => vi.restoreAllMocks());

  it('sends no limit by default, so the server default applies', async () => {
    await run();
    expect(apiGet).toHaveBeenLastCalledWith('rwa/screener', {});
  });

  it('sends --top as the limit, capped at what the server accepts', async () => {
    await run('--top', '300');
    expect(apiGet).toHaveBeenLastCalledWith('rwa/screener', { limit: 300 });
    await run('--top', '5000');
    expect(apiGet).toHaveBeenLastCalledWith('rwa/screener', { limit: 1000 });
  });

  it('sends sort and order', async () => {
    await run('--level', 'underlying', '--sort', 'change24h', '--order', 'asc', '--top', '10');
    expect(apiGet).toHaveBeenLastCalledWith('rwa/screener', { level: 'underlying', sort: 'change24h', order: 'asc', limit: 10 });
  });
});
