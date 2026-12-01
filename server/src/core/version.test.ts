import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { SERVER_VERSION } from './version.ts';

it('is the version semantic-release writes', () => {
  expect(SERVER_VERSION).toBe(createRequire(import.meta.url)('../../../package.json').version);
});
