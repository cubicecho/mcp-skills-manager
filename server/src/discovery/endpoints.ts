import { hostname } from 'node:os';
import {
  type AdvertisedEndpoint,
  airIdentifier,
  createServerCard,
  hostSlug,
  type KeyValueInput,
} from '@cubicecho/mcp-discovery';
import type { ConfigStore } from '../config/store.ts';
import { SERVER_VERSION } from '../core/version.ts';

/** The reverse-DNS namespace every card's name starts with; the host's slug is appended to it. */
const CARD_NAMESPACE = 'io.github.cubicecho.mcp-skills';

/** The project's source, shown on every card. */
const REPOSITORY = { url: 'https://github.com/cubicecho/mcp-skills-manager', source: 'github' } as const;

/** The path of the endpoint that serves every global skill. */
const ROOT_PATH = '/mcp';

/** The header a client must send where /mcp is not open; its value is never in the card. */
const AUTH_HEADER: KeyValueInput = {
  name: 'Authorization',
  description: 'Bearer <API key>, made in the web app under Settings',
  isRequired: true,
  isSecret: true,
};

/**
 * Names a workspace's MCP endpoint.
 *
 * @param slug - Its slug.
 * @returns The path.
 */
export function workspacePath(slug: string): string {
  return `${ROOT_PATH}/w/${slug}`;
}

/**
 * The MCP endpoints this server makes discoverable: `/mcp`, and `/mcp/w/<slug>` for each enabled workspace.
 *
 * @param store - Where the workspaces are read from; read on every call.
 * @param isOpen - Whether /mcp answers without a key.
 * @param [host] - The machine's hostname, which keeps card names apart when two servers share a network.
 * @returns The endpoints, each with a card builder that names the URL the request came in on.
 */
export function discoveryEndpoints(store: ConfigStore, isOpen: boolean, host = hostname()): AdvertisedEndpoint[] {
  const slug = hostSlug(host);
  const headers = isOpen ? [] : [AUTH_HEADER];
  const endpoint = (path: string, name: string, description: string, title: string): AdvertisedEndpoint => ({
    path,
    identifier: airIdentifier(`${slug}.mcp-skills`, name),
    card: ({ endpointUrl }) =>
      createServerCard({
        name: `${CARD_NAMESPACE}.${slug}/${name}`,
        version: SERVER_VERSION,
        title,
        description,
        repository: REPOSITORY,
        remotes: [{ type: 'streamable-http', url: endpointUrl, headers }],
      }),
  });
  const workspaces = store
    .getWorkspaces()
    .filter((workspace) => workspace.enabled)
    .map((workspace) =>
      endpoint(
        workspacePath(workspace.slug),
        `w-${workspace.slug}`,
        'One workspace of skills for agents, served over MCP.',
        workspace.name,
      ),
    );
  return [endpoint(ROOT_PATH, 'skills', 'Skills for agents, served over MCP.', `MCP Skills on ${host}`), ...workspaces];
}
