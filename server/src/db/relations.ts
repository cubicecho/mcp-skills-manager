import { defineRelations } from 'drizzle-orm';
import * as schema from './schema.ts';

/** Drizzle v2 relations. */
export const relations = defineRelations(schema, (relate) => ({
  workspaces: { skills: relate.many.workspaceSkills() },
  workspaceSkills: {
    workspace: relate.one.workspaces({ from: relate.workspaceSkills.workspaceId, to: relate.workspaces.id }),
  },
}));
