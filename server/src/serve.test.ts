import { describe, expect, it } from 'vitest';
import { Access } from './auth/access.ts';
import { signInLines } from './serve.ts';

const STATE = { access: Access.Guarded, appUrl: 'https://skills.example.com', providers: 1, isClaimed: true };

describe('what the boot log says about signing in', () => {
  it('warns once of a token that is ignored, without saying it', () => {
    const lines = signInLines(STATE, { MCP_SKILLS_TOKEN: 'the-old-token' });
    expect(lines.filter((line) => line.includes('MCP_SKILLS_TOKEN'))).toHaveLength(1);
    expect(lines.join('\n')).not.toContain('the-old-token');
    expect(signInLines(STATE, { MCP_SKILLS_TOKEN: '' }).join('\n')).not.toContain('MCP_SKILLS_TOKEN');
  });

  it('says what keeps everybody out', () => {
    const lines = signInLines({ ...STATE, providers: 0, isClaimed: false }, {}).join('\n');
    expect(lines).toContain('nobody can sign in yet: pair a provider at https://skills.example.com/login');
    expect(signInLines({ ...STATE, providers: 0 }, {}).join('\n')).not.toContain('pair a provider');
    expect(signInLines(STATE, {}).join('\n')).not.toContain('nobody can');
  });

  it('says where nobody is asked', () => {
    expect(signInLines({ ...STATE, access: Access.TrustedNetwork }, {}).join('\n')).toContain('Private networks only');
    expect(signInLines({ ...STATE, access: Access.Loopback }, {}).join('\n')).toContain('only this computer');
  });
});
