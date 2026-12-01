import { defineRelations } from 'drizzle-orm';
import * as schema from './schema.ts';

/** Drizzle v2 relations. */
export const relations = defineRelations(schema, (relate) => ({
  skills: {
    files: relate.many.skillFiles(),
    versions: relate.many.skillVersions(),
    source: relate.one.skillSources({ from: relate.skills.id, to: relate.skillSources.skillId }),
    usage: relate.one.skillUsage({ from: relate.skills.id, to: relate.skillUsage.skillId }),
  },
  skillFiles: { skill: relate.one.skills({ from: relate.skillFiles.skillId, to: relate.skills.id }) },
  skillVersions: {
    skill: relate.one.skills({ from: relate.skillVersions.skillId, to: relate.skills.id }),
    files: relate.many.skillVersionFiles(),
  },
  skillVersionFiles: {
    version: relate.one.skillVersions({ from: relate.skillVersionFiles.versionId, to: relate.skillVersions.id }),
  },
  workspaces: { skills: relate.many.workspaceSkills() },
  workspaceSkills: {
    workspace: relate.one.workspaces({ from: relate.workspaceSkills.workspaceId, to: relate.workspaces.id }),
    skill: relate.one.skills({ from: relate.workspaceSkills.skillId, to: relate.skills.id }),
  },
}));
