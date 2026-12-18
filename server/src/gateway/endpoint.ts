import type { Skill, SkillToolMode } from '@mcp-skills/shared';
import type { ConfigStore } from '../config/store.ts';
import { SkillSearchIndex } from '../skills/search-index.ts';
import type { ResourceSubscriptions, SkillServerDeps } from './skill-server.ts';

/** The search index of each store, shared by all its endpoints and by every request to them. */
const SEARCH_INDEXES = new WeakMap<ConfigStore, SkillSearchIndex>();

/**
 * Finds the search index of a store, building it the first time.
 *
 * @param store - The config store.
 * @returns One index over every skill of the store, whichever endpoint serves it.
 */
function searchIndexFor(store: ConfigStore): SkillSearchIndex {
  let index = SEARCH_INDEXES.get(store);
  if (index === undefined) {
    index = new SkillSearchIndex({
      getSkills: () => store.getSkills(),
      readFile: (name, relPath) => store.readSupportingFile(name, relPath),
    });
    SEARCH_INDEXES.set(store, index);
  }
  return index;
}

/** Which skills an endpoint serves and which changes it pushes to the client. */
export interface EndpointOptions {
  /** Serve only this workspace's skills; omit for the root aggregate of every global skill. */
  workspaceSlug?: string;
  /** True where the client is told when the resource and prompt lists change. */
  liveUpdates: boolean;
  /** Where the client's resource subscriptions are kept, when it can be sent their updates. */
  subscriptions?: ResourceSubscriptions;
}

/**
 * Builds the skill-server dependencies for one endpoint, backed by the store.
 *
 * @param store - The config store the endpoint reads skills from and authors into.
 * @param options - The workspace to scope to, if any, and which changes are pushed.
 * @returns The dependencies to pass to `createSkillServer`.
 */
export function endpointDeps(store: ConfigStore, options: EndpointOptions): SkillServerDeps {
  const { workspaceSlug, liveUpdates, subscriptions } = options;

  // Root aggregate: every globally-visible skill (skills flagged `global: false` are workspace-only).
  const getSkills = (): Skill[] => {
    if (!workspaceSlug) {
      return store.getGlobalSkills();
    }
    const workspace = store.getWorkspace(workspaceSlug);
    return workspace ? store.getSkillsForWorkspace(workspace) : [];
  };

  // A workspace endpoint honors that workspace's own mode override, falling back to the global default.
  const getSkillToolMode = (): SkillToolMode => {
    if (!workspaceSlug) {
      return store.getSkillToolMode();
    }
    const workspace = store.getWorkspace(workspaceSlug);
    return workspace ? store.getSkillToolModeForWorkspace(workspace) : store.getSkillToolMode();
  };

  return {
    label: workspaceSlug ?? 'all',
    getSkills,
    // Skills authored via a workspace endpoint are scoped to the workspace (global:false + added to it).
    authoring: { store, workspaceSlug },
    getSkillToolMode,
    getSearchAutoLoad: () => store.isSearchAutoLoadOn(),
    getLoaderInstructions: () => store.isLoaderInstructionsOn(),
    readSupportingFile: (name, relPath) => store.readSupportingFile(name, relPath),
    onSkillLoaded: (name) => store.recordSkillUse(name),
    searchIndex: searchIndexFor(store),
    announcesChanges: liveUpdates,
    ...(subscriptions === undefined ? {} : { subscriptions }),
  };
}
