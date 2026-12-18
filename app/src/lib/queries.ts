import type { GitSource, ImportSkillRequest, SkillFileContent } from '@mcp-skills/shared';
import {
  type QueryClient,
  type QueryKey,
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { CreateWorkspaceInput, UpdateSettingsInput, UpdateWorkspaceInput } from '@/__generated__/graphql';
import * as api from './api';
import { POLLING_DEFAULTS } from './defaults';
import { useIsLive } from './live-updates';
import { queryKeys } from './query-keys';
import { forgetSession, startSession } from './session';

/**
 * Says how often a list polls.
 *
 * @returns The interval in ms, or false while the server says when something changes.
 */
function usePolling(): number | false {
  const isLive = useIsLive();
  return isLive ? false : POLLING_DEFAULTS.fallbackMs;
}

/**
 * Caches a just-created skill and refreshes the lists and counts that now include it.
 *
 * @param queryClient - The query client holding the cache.
 * @param skill - The skill the server returned.
 */
function cacheNewSkill(queryClient: QueryClient, skill: api.SkillDetail): void {
  queryClient.setQueryData(queryKeys.skill(skill.id), skill);
  void queryClient.invalidateQueries({ queryKey: queryKeys.skillList });
  void queryClient.invalidateQueries({ queryKey: queryKeys.status });
}

/**
 * Tells whether a query holds a file the skill no longer has, which the server would answer with a 404.
 *
 * @param key - The query's key.
 * @param skill - The skill as the server last returned it.
 * @returns True for a file-content query of this skill whose path is not among the skill's files.
 */
function isGoneFile(key: QueryKey, skill: api.SkillDetail): boolean {
  const [, kind, owner, filePath] = key;
  return kind === 'file' && owner === skill.id && skill.files.some((file) => file.path === filePath) === false;
}

/**
 * Caches a skill that was changed, and refreshes the lists, its open files and its versions.
 *
 * @param queryClient - The query client holding the cache.
 * @param skill - The skill the server returned.
 *
 * @remarks
 * A file the change moved or deleted may still be on screen for a moment; it is left alone, not refetched. So is the
 * skill itself, which the server has just returned.
 */
function cacheChangedSkill(queryClient: QueryClient, skill: api.SkillDetail): void {
  queryClient.setQueryData(queryKeys.skill(skill.id), skill);
  void queryClient.invalidateQueries({
    queryKey: queryKeys.skills,
    predicate: ({ queryKey }) => {
      const isFresh = queryKey[1] === 'one' && queryKey[2] === skill.id;
      return isFresh === false && isGoneFile(queryKey, skill) === false;
    },
  });
  // Workspaces name their members.
  void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces });
}

/**
 * Reads the server status, every 15 seconds.
 *
 * @returns The status query.
 */
export function useServerStatus() {
  return useQuery({
    queryKey: queryKeys.status,
    queryFn: api.getStatus,
    refetchInterval: POLLING_DEFAULTS.statusMs,
  });
}

/**
 * Reads the settings.
 *
 * @returns The settings query.
 */
export function useSettings() {
  return useQuery({
    queryKey: queryKeys.settings,
    queryFn: api.getSettings,
  });
}

/**
 * Lists the skills.
 *
 * @returns The skill-summaries query.
 */
export function useSkills() {
  return useQuery({
    queryKey: queryKeys.skillList,
    queryFn: api.listSkills,
    refetchInterval: usePolling(),
  });
}

/** A skill a page has open. */
interface OpenSkill {
  /** The name in the URL it was opened by. */
  name: string;
  id: string;
}

/**
 * Reads the skill a page is for. The name finds it once; from then on it is that skill, whatever it is called, until the
 * page is for another name.
 *
 * @param name - The name in the URL.
 * @returns `skill`, with the name it has now; `error`, beside the skill when it could not be read again; and `reopen`,
 * which finds the name again.
 */
export function useOpenSkill(name: string) {
  const queryClient = useQueryClient();
  const refetchInterval = usePolling();
  const [opened, setOpened] = useState<OpenSkill>();

  const own = useQuery({
    queryKey: queryKeys.skill(opened?.id),
    queryFn: opened === undefined ? skipToken : () => api.getSkill(opened.id),
    // Finding it has just fetched it, and what changes it says so.
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval,
  });
  // Another page's skill is let go of. This one's may have been renamed, before the URL follows it.
  const isOpened = opened !== undefined && (opened.name === name || own.data?.name === name);

  const named = useQuery({
    queryKey: queryKeys.skillNamed(name),
    queryFn: async () => {
      const skill = await api.getSkillNamed(name);
      queryClient.setQueryData(queryKeys.skill(skill.id), skill);
      return skill.id;
    },
    enabled: isOpened === false,
    staleTime: 0,
    gcTime: 0,
  });
  const foundId = named.isFetching ? undefined : named.data;

  useEffect(() => {
    if (isOpened && opened.name !== name) {
      setOpened({ id: opened.id, name });
    }
    if (isOpened === false && foundId !== undefined) {
      setOpened({ id: foundId, name });
    }
  }, [isOpened, opened, name, foundId]);

  return {
    skill: isOpened ? own.data : undefined,
    error: isOpened ? own.error : named.error,
    reopen: () => {
      setOpened(undefined);
      void named.refetch();
    },
  };
}

/**
 * Reads one supporting file's content, uncached, so it is fetched afresh each time it is opened.
 *
 * @param id - The skill's id.
 * @param filePath - File path relative to the skill root; null leaves the query disabled.
 * @returns The file-content query.
 */
export function useSkillFileContent(id: string, filePath: string | null) {
  return useQuery({
    queryKey: queryKeys.skillFile(id, filePath),
    queryFn: filePath === null ? skipToken : () => api.readSkillFile(id, filePath),
    staleTime: 0,
    gcTime: 0,
  });
}

/**
 * Fetches a skill afresh, for what another editor saved meanwhile.
 *
 * @param id - The skill's id.
 * @returns A function that fetches it, caches it and resolves to it.
 */
export function useFetchSkill(id: string) {
  const queryClient = useQueryClient();
  return () => queryClient.fetchQuery({ queryKey: queryKeys.skill(id), queryFn: () => api.getSkill(id), staleTime: 0 });
}

/**
 * Finds the skill that has a name now.
 *
 * @returns A function that fetches it and resolves to it. It throws 404 when no skill has the name.
 */
export function useFindSkill() {
  const queryClient = useQueryClient();
  return async (name: string) => {
    const skill = await api.getSkillNamed(name);
    queryClient.setQueryData(queryKeys.skill(skill.id), skill);
    return skill;
  };
}

/**
 * Lists a skill's earlier versions, uncached, so it is fetched afresh each time it is opened.
 *
 * @param id - The skill's id.
 * @returns The versions query.
 */
export function useSkillVersions(id: string) {
  return useQuery({
    queryKey: queryKeys.skillVersions(id),
    queryFn: () => api.listSkillVersions(id),
    staleTime: 0,
    gcTime: 0,
  });
}

/**
 * Reads one earlier version of a skill.
 *
 * @param id - The skill's id.
 * @param version - The version; null leaves the query disabled.
 * @returns The version query.
 */
export function useSkillVersion(id: string, version: number | null) {
  return useQuery({
    queryKey: queryKeys.skillVersion(id, version),
    queryFn: version === null ? skipToken : () => api.getSkillVersion(id, version),
  });
}

/**
 * Puts an earlier version's content back.
 *
 * @returns The mutation.
 */
export function useRestoreSkillVersion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ skill, version }: { skill: api.SkillBase; version: number }) =>
      api.restoreSkillVersion(skill, version),
    onSuccess: (skill) => cacheChangedSkill(queryClient, skill),
  });
}

/**
 * Lists the workspaces.
 *
 * @returns The workspaces query.
 */
export function useWorkspaces() {
  return useQuery({
    queryKey: queryKeys.workspaces,
    queryFn: api.listWorkspaces,
    refetchInterval: usePolling(),
  });
}

/**
 * Patches the settings and refreshes the status.
 *
 * @returns The mutation.
 */
export function useUpdateSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateSettingsInput) => api.updateSettings(input),
    onSuccess: (settings) => {
      queryClient.setQueryData(queryKeys.settings, settings);
      void queryClient.invalidateQueries({ queryKey: queryKeys.status });
    },
  });
}

/**
 * Asks the server to re-read its database, then marks every cached resource stale: a reload can change any of them.
 *
 * @returns The mutation, resolving to the status with the reloaded skill and workspace counts.
 */
export function useReloadConfig() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.reloadConfig(),
    onSuccess: () => {
      void queryClient.invalidateQueries();
    },
  });
}

/**
 * Creates a skill and caches its detail.
 *
 * @returns The mutation.
 */
export function useCreateSkill() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.createSkill,
    onSuccess: (skill) => cacheNewSkill(queryClient, skill),
  });
}

/**
 * Imports an uploaded skill, or replaces one with it.
 *
 * @returns The mutation.
 */
export function useImportSkill() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: ImportSkillRequest) => api.importSkill(body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.skills });
      void queryClient.invalidateQueries({ queryKey: queryKeys.status });
    },
  });
}

/**
 * Restores a whole-server backup, which can change anything it carries.
 *
 * @returns The mutation.
 */
export function useImportBackup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ zip, replace }: { zip: Blob; replace: boolean }) => api.importBackup(zip, replace),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.skills });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces });
      void queryClient.invalidateQueries({ queryKey: queryKeys.settings });
      void queryClient.invalidateQueries({ queryKey: queryKeys.status });
    },
  });
}

/**
 * Imports a skill from a folder in a git repo and caches its detail.
 *
 * @returns The mutation.
 */
export function useImportGitSkill() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.importGitSkill,
    onSuccess: (skill) => cacheNewSkill(queryClient, skill),
  });
}

/**
 * Links a skill to a git source, replacing its content from it.
 *
 * @returns The mutation.
 */
export function useLinkSkillSource() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ skill, source }: { skill: api.SkillBase; source: GitSource }) => api.linkSkillSource(skill, source),
    onSuccess: (skill) => cacheChangedSkill(queryClient, skill),
  });
}

/**
 * Drops a skill's git link, keeping its content.
 *
 * @param id - The skill's id.
 * @returns The mutation.
 */
export function useUnlinkSkillSource(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.unlinkSkillSource(id),
    onSuccess: (skill) => cacheChangedSkill(queryClient, skill),
  });
}

/**
 * Refetches a linked skill from its git source.
 *
 * @param id - The skill's id.
 * @returns The mutation; it resolves with the skill and whether the source had moved on.
 */
export function useSyncSkill(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.syncSkill(id),
    onSuccess: ({ skill }) => cacheChangedSkill(queryClient, skill),
  });
}

/**
 * Adds or replaces a supporting text file on a skill, which may promote a `file` skill to a `dir`.
 *
 * @param id - The skill's id.
 * @returns The mutation.
 */
export function useWriteSkillFile(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Parameters<typeof api.writeSkillFile>[1]) => api.writeSkillFile(id, input),
    onSuccess: (skill) => cacheChangedSkill(queryClient, skill),
  });
}

/**
 * Uploads files to a skill, one after another: each is a version of its own, and the first promotes a `file` skill.
 *
 * @returns The mutation. It stops at the first file that is refused; those before it stay.
 */
export function useUploadSkillFiles() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ skill, files }: { skill: api.SkillBase; files: SkillFileContent[] }) => {
      let base = skill;
      for (const file of files) {
        const saved = await api.uploadSkillFile(base, file);
        // Only this upload's own saves are followed. Past anybody else's, a file they changed would no longer be noticed.
        const isOwnSave = saved.version <= base.version + 1;
        base = isOwnSave ? saved : base;
      }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.skills }),
  });
}

/**
 * Creates an empty folder inside a skill.
 *
 * @param id - The skill's id.
 * @returns The mutation.
 */
export function useCreateSkillFolder(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (change: Parameters<typeof api.createSkillFolder>[1]) => api.createSkillFolder(id, change),
    onSuccess: (skill) => cacheChangedSkill(queryClient, skill),
  });
}

/**
 * Renames or moves a file or folder inside a skill.
 *
 * @param id - The skill's id.
 * @returns The mutation.
 */
export function useMoveSkillPath(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (change: Parameters<typeof api.moveSkillPath>[1]) => api.moveSkillPath(id, change),
    onSuccess: (skill) => cacheChangedSkill(queryClient, skill),
  });
}

/**
 * Deletes a file or folder inside a skill.
 *
 * @param id - The skill's id.
 * @returns The mutation.
 */
export function useDeleteSkillFile(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (change: Parameters<typeof api.deleteSkillPath>[1]) => api.deleteSkillPath(id, change),
    onSuccess: (skill) => cacheChangedSkill(queryClient, skill),
  });
}

/** What changes a skill: the fields, and the version they were changed from. */
type SkillChanges = Parameters<typeof api.updateSkill>[1] & { baseVersion: number };

/**
 * Changes a skill.
 *
 * @param id - The skill's id.
 * @returns The mutation.
 */
export function useUpdateSkill(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ baseVersion, ...changes }: SkillChanges) => api.updateSkill({ id, version: baseVersion }, changes),
    onSuccess: (skill) => cacheChangedSkill(queryClient, skill),
  });
}

/**
 * Deletes a skill and refreshes the lists that showed it.
 *
 * @returns The mutation.
 */
export function useDeleteSkill() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (skill: api.SkillBase) => api.deleteSkill(skill),
    onSuccess: (_id, skill) => {
      // What was read of the skill itself is not asked for again: a page still showing it would find it missing.
      void queryClient.invalidateQueries({
        queryKey: queryKeys.skills,
        predicate: ({ queryKey }) => queryKey[2] !== skill.id,
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces });
      void queryClient.invalidateQueries({ queryKey: queryKeys.status });
    },
  });
}

/**
 * Creates a workspace.
 *
 * @returns The mutation.
 */
export function useCreateWorkspace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateWorkspaceInput) => api.createWorkspace(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces });
      void queryClient.invalidateQueries({ queryKey: queryKeys.status });
    },
  });
}

/**
 * Gives a way to read a workspace as it is now.
 *
 * @returns Reads it by id: the workspace, or undefined when it is gone.
 */
export function useLatestWorkspace() {
  const queryClient = useQueryClient();
  return async (id: string): Promise<api.Workspace | undefined> => {
    const workspaces = await queryClient.fetchQuery({
      queryKey: queryKeys.workspaces,
      queryFn: api.listWorkspaces,
      staleTime: 0,
    });
    return workspaces.find((workspace) => workspace.id === id);
  };
}

/**
 * Changes a workspace.
 *
 * @returns The mutation.
 */
export function useUpdateWorkspace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ workspace, changes }: { workspace: api.WorkspaceBase; changes: UpdateWorkspaceInput }) =>
      api.updateWorkspace(workspace, changes),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces });
    },
  });
}

/**
 * Deletes a workspace.
 *
 * @returns The mutation.
 */
export function useDeleteWorkspace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (workspace: api.WorkspaceBase) => api.deleteWorkspace(workspace),
    // After a failure too: one that came too late shows what the workspace is now.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces });
      void queryClient.invalidateQueries({ queryKey: queryKeys.status });
    },
  });
}

/**
 * Reads how to sign in, and how that is set up. Asked signed out, too.
 *
 * @returns The query.
 */
export function useSignInOptions() {
  return useQuery({ queryKey: queryKeys.signIn, queryFn: api.getSignInOptions });
}

/**
 * Reads who is signed in.
 *
 * @returns The query.
 */
export function useMe() {
  return useQuery({ queryKey: queryKeys.me, queryFn: api.getMe });
}

/**
 * Keeps a session that was just made, and has everything fetched again in it.
 *
 * @param queryClient - The query client holding the cache.
 * @param token - The session's token.
 */
function enter(queryClient: QueryClient, token: string): void {
  startSession(token);
  void queryClient.invalidateQueries();
}

/**
 * Signs in on the strength of where the app was opened.
 *
 * @returns The mutation.
 */
export function useSignInLocally() {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: api.signInLocally, onSuccess: (token) => enter(queryClient, token) });
}

/**
 * Ends a sign-in through a provider.
 *
 * @returns The mutation.
 */
export function useVerifySignIn() {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: api.verifySignIn, onSuccess: (token) => enter(queryClient, token) });
}

/**
 * Signs out. The browser forgets the session whether or not the server could be told.
 *
 * @returns The mutation.
 */
export function useSignOut() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.signOut,
    onSettled: () => {
      forgetSession();
      queryClient.clear();
    },
  });
}

/**
 * Lists the person's sessions.
 *
 * @returns The query.
 */
export function useMySessions() {
  return useQuery({ queryKey: queryKeys.mySessions, queryFn: api.listMySessions });
}

/**
 * Ends one of the person's sessions.
 *
 * @returns The mutation.
 */
export function useEndSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.endSession,
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.mySessions }),
  });
}

/**
 * Ends every session of the person but this one.
 *
 * @returns The mutation.
 */
export function useEndOtherSessions() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.endOtherSessions,
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.mySessions }),
  });
}

/**
 * Lists the API keys.
 *
 * @returns The query.
 */
export function useApiKeys() {
  return useQuery({ queryKey: queryKeys.apiKeys, queryFn: api.listApiKeys });
}

/**
 * Makes an API key. What it answers holds the key, so it is not kept.
 *
 * @returns The mutation.
 */
export function useCreateApiKey() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.createApiKey,
    gcTime: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys }),
  });
}

/**
 * Revokes an API key.
 *
 * @returns The mutation.
 */
export function useRevokeApiKey() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.revokeApiKey,
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys }),
  });
}

/**
 * Pairs with a sign-in provider. The setup URL holds a token, so it is not kept.
 *
 * @returns The mutation.
 */
export function usePairSso() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.pairSso,
    gcTime: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.signIn }),
  });
}

/**
 * Forgets a paired provider.
 *
 * @returns The mutation.
 */
export function useUnpairSso() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.unpairSso,
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.signIn }),
  });
}
