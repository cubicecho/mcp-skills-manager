import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialWatch } from '../auth/credential-watch.ts';
import { createMcpRouter } from '../gateway/routes.ts';
import { useTempStore } from '../test/temp-store.ts';
import { findSkillTools, HOOK_DEFAULTS, HookMode, hookContext, parseHookArgs, runPromptHook } from './prompt-hook.ts';

describe('parseHookArgs', () => {
  it('fills in the defaults and reads the flags', () => {
    expect(parseHookArgs(['--url', 'http://h/mcp'])).toEqual({ url: 'http://h/mcp', ...HOOK_DEFAULTS });
    expect(parseHookArgs(['--url', 'http://h/mcp', '--mode', 'load', '--limit', '5', '--key', 'k'])).toMatchObject({
      mode: HookMode.Load,
      limit: 5,
      key: 'k',
    });
  });

  it('refuses a missing url, an unknown mode and a limit below 1', () => {
    expect(() => parseHookArgs([])).toThrow(/--url/);
    expect(() => parseHookArgs(['--url', 'u', '--mode', 'all'])).toThrow(/hint or load/);
    expect(() => parseHookArgs(['--url', 'u', '--limit', '0'])).toThrow(/--limit/);
  });

  it('reads the search tool to call', () => {
    expect(parseHookArgs(['--url', 'u', '--tool', 'skills__search_skills']).tool).toBe('skills__search_skills');
  });
});

describe('findSkillTools', () => {
  const withLoadBest = { inputSchema: { properties: { query: {}, load_best: {} } } };

  it('finds the bare tools of a skills endpoint, and whether the search can load the best match', () => {
    expect(findSkillTools([{ name: 'search_skills', ...withLoadBest }, { name: 'load_skill' }])).toEqual({
      search: 'search_skills',
      load: 'load_skill',
      loadsBest: true,
    });
    // Tools mode has no load tool, and an older server no load_best.
    expect(findSkillTools([{ name: 'search_skills', inputSchema: { properties: { query: {} } } }])).toEqual({
      search: 'search_skills',
      loadsBest: false,
    });
  });

  it('finds them under an aggregate such as mcp-router, which prefixes each server', () => {
    const tools = [
      { name: 'context7__query-docs' },
      { name: 'mcp_skills__search_skills', ...withLoadBest },
      { name: 'mcp_skills__load_skill' },
    ];
    expect(findSkillTools(tools)).toEqual({
      search: 'mcp_skills__search_skills',
      load: 'mcp_skills__load_skill',
      loadsBest: true,
    });
  });

  it('asks for --tool when several servers search, and refuses an endpoint with none', () => {
    const tools = [
      { name: 'work__search_skills' },
      { name: 'work__load_skill' },
      { name: 'home__search_skills' },
      { name: 'home__load_skill' },
    ];
    expect(() => findSkillTools(tools)).toThrow(/work__search_skills, home__search_skills.*--tool/);
    expect(findSkillTools(tools, 'home__search_skills')).toMatchObject({
      search: 'home__search_skills',
      load: 'home__load_skill',
    });
    expect(() => findSkillTools([{ name: 'other' }])).toThrow(/no search_skills tool/);
    expect(() => findSkillTools(tools, 'nope')).toThrow(/no nope tool/);
  });
});

describe('hookContext', () => {
  it('adds nothing when nothing matched', () => {
    expect(hookContext(['No skills.'], 'u')).toBeUndefined();
    expect(hookContext([], 'u')).toBeUndefined();
  });

  it('lists the matches, and says when the best is loaded below them', () => {
    expect(hookContext(['skills: 1\na: b'], 'http://h/mcp')).toMatch(
      /^Skills that may cover this request.*with its own tool.*\n\nskills: 1/s,
    );
    expect(hookContext(['skills: 1\na: b'], 'http://h/mcp', 'mcp_skills__load_skill')).toContain(
      'with `mcp_skills__load_skill` and its name',
    );
    const loaded = hookContext(['skills: 1\na: b', '# A\n\nbody'], 'http://h/mcp');
    expect(loaded).toContain('loaded below');
    expect(loaded?.endsWith('# A\n\nbody')).toBe(true);
  });
});

describe('runPromptHook', () => {
  const temp = useTempStore();
  let url: string;
  let close: () => Promise<void>;

  beforeEach(async () => {
    await temp.store.createSkill({
      name: 'feature-flags',
      description: 'How to add, name and retire feature flags.',
      body: '# Feature flags\n\nGive every flag an owner and an expiry date.',
    });
    const app = express();
    app.use(express.json());
    app.use('/mcp', createMcpRouter({ store: temp.store, watch: new CredentialWatch(temp.db) }));
    const server: HttpServer = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    close = () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
  });

  // Registered after the store's own hook, so it runs first: the server closes before its store.
  afterEach(async () => {
    await close();
  });

  const event = (prompt: string) => JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt });
  const contextOf = (answer: string) =>
    (JSON.parse(answer) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;

  it('hints at the matches, or loads the clear best one, as UserPromptSubmit context', async () => {
    const prompt = event('add a feature flag with an owner and expiry');
    const hint = await runPromptHook({ ...HOOK_DEFAULTS, url }, prompt);
    expect(JSON.parse(hint).hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
    expect(contextOf(hint)).toContain('feature-flags');
    expect(contextOf(hint)).not.toContain('expiry date.');

    const load = await runPromptHook({ ...HOOK_DEFAULTS, url, mode: HookMode.Load }, prompt);
    expect(contextOf(load)).toContain('Give every flag an owner and an expiry date.');
  });

  it('keeps to the list in hint mode when the server loads the best match itself', async () => {
    await temp.store.updateSettings({ searchAutoLoad: true });
    const hint = await runPromptHook({ ...HOOK_DEFAULTS, url }, event('add a feature flag with an owner and expiry'));
    expect(contextOf(hint)).toContain('feature-flags');
    expect(contextOf(hint)).not.toContain('expiry date.');
  });

  it('adds nothing for an empty prompt, no match, or a server that is not there', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await runPromptHook({ ...HOOK_DEFAULTS, url }, event('  '))).toBe('');
    expect(await runPromptHook({ ...HOOK_DEFAULTS, url }, event('zzzqqq'))).toBe('');
    expect(await runPromptHook({ ...HOOK_DEFAULTS, url }, JSON.stringify({ prompt: 42 }))).toBe('');
    const gone = 'http://127.0.0.1:9/mcp';
    expect(await runPromptHook({ ...HOOK_DEFAULTS, url: gone, timeoutMs: 1000 }, event('feature flag'))).toBe('');
    expect(quiet).toHaveBeenCalledWith(expect.stringMatching(/^mcp-skills hook: .*; nothing added$/));
    quiet.mockRestore();
  });
});
