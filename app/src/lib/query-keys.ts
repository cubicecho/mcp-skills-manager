/**
 * TanStack Query keys for everything cached.
 *
 * @remarks
 * A skill's own keys are by id, which a rename leaves as it is, and put the id third: `useDeleteSkill` keeps the
 * deleted skill's keys out of its refetch by that position.
 */
export const queryKeys = {
  status: ['status'] as const,
  settings: ['settings'] as const,
  /** Everything about skills. */
  skills: ['skills'] as const,
  skillList: ['skills', 'list'] as const,
  /** The skill that had a name when the page for it was opened. */
  skillNamed: (name: string) => ['skills', 'named', name] as const,
  skill: (id: string | undefined) => ['skills', 'one', id] as const,
  skillFile: (id: string, filePath: string | null) => ['skills', 'file', id, filePath] as const,
  skillVersions: (id: string) => ['skills', 'versions', id] as const,
  skillVersion: (id: string, version: number | null) => ['skills', 'versions', id, version] as const,
  workspaces: ['workspaces'] as const,
  /** How to sign in, and how that is set up. */
  signIn: ['sign-in'] as const,
  me: ['me'] as const,
  apiKeys: ['api-keys'] as const,
  mySessions: ['my-sessions'] as const,
};
