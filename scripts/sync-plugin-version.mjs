// Gives the Claude Code plugin the package's version. npm runs it as the `version` script, after `npm version` has
// written the new one to package.json: @semantic-release/npm does that on every release, and @semantic-release/git
// commits the manifest with it. Claude Code goes by the manifest's version to tell an installed plugin is out of date,
// so a release that left it alone would reach nobody who has the plugin. No dependencies: the release job installs none.
import { readFileSync, writeFileSync } from 'node:fs';

const MANIFEST = new URL('../integrations/claude-code/mcp-skills/.claude-plugin/plugin.json', import.meta.url);
const PACKAGE = new URL('../package.json', import.meta.url);
// Only the value is replaced, so the manifest keeps the layout Biome gives it.
const VERSION_FIELD = /("version"\s*:\s*")[^"]*(")/;

const { version } = JSON.parse(readFileSync(PACKAGE, 'utf8'));
const text = readFileSync(MANIFEST, 'utf8');
const current = JSON.parse(text).version;
if (VERSION_FIELD.test(text) === false) {
  throw new Error('plugin.json has no "version" field to set');
}
if (current !== version) {
  writeFileSync(MANIFEST, text.replace(VERSION_FIELD, `$1${version}$2`));
  console.log(`plugin.json: ${current} → ${version}`);
}
