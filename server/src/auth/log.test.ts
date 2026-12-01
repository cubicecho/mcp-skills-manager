import { DrizzleQueryError } from 'drizzle-orm/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { logAuth } from './log.ts';

const FAILED = new DrizzleQueryError('insert into sessions values ($1)', ['the-token'], new Error('it is full'));

describe("better-auth's log", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps what went wrong, and none of the values it went wrong with', () => {
    const write = vi.spyOn(console, 'error').mockImplementation(() => {});
    logAuth('error', FAILED.message, { token: 'the-token' }, 'the-token');
    logAuth('error', 'Could not sign in', FAILED, { session: 'the-token' });
    const output = write.mock.calls.flat().join('\n');
    expect(output).toContain('[auth] Failed query: insert into sessions');
    expect(output).toContain('[auth] Could not sign in A database query failed: it is full');
    expect(output).not.toContain('the-token');
  });

  it('says nothing of a key that does not hold, which is an ordinary refusal', () => {
    const write = vi.spyOn(console, 'error').mockImplementation(() => {});
    logAuth('error', 'Failed to validate API key:', new Error('not found'));
    expect(write).not.toHaveBeenCalled();
  });
});
