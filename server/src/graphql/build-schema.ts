import { forbidden, OPERATION_LIMIT_DEFAULTS } from '@cubicecho/server-kit/graphql';
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { applyPermissions } from '@vantreeseba/graphql-casl';
import { extendSchema, type GraphQLFieldMap, GraphQLObjectType, GraphQLSchema, parse } from 'graphql';
import type { DB } from '../db/database.ts';
import { AUTH_TYPE_DEFS } from './auth-defs.ts';
import { authMutations, authQueries } from './auth-resolvers.ts';
import type { Context } from './context.ts';
import { asGraphQLError } from './errors.ts';
import { permissions } from './permissions.ts';
import { derivedFields, mutations, queries, subscribeToChanges, syncedSkill } from './resolvers.ts';
import { TYPE_DEFS } from './type-defs.ts';

/** Columns that are never served: what says how the row is kept. */
const PRIVATE_COLUMNS = { settings: ['singleton', 'skillsImportedAt'] };

/**
 * Tables that are never served. They are how files are stored: `Skill.files`, `SkillVersion.files` and
 * `skillFileContent` say what is in them, and no list carries a file's bytes. And those of signing in, which hold
 * secrets: `me`, `mySessions`, `apiKeys` and `ssoSetup` say what may be said of them.
 */
const PRIVATE_TABLES = [
  ...['fileBlobs', 'skillFiles', 'skillVersionFiles'],
  ...['users', 'accounts', 'sessions', 'verifications', 'apikeys', 'ssoProviders'],
];

/** What a field that runs a query of its own costs. */
const QUERY_COST = 5;

/**
 * Finds an object type whose fields are about to get resolvers.
 *
 * @param schema - The extended schema.
 * @param name - The type's name.
 * @returns Its fields. Throws when there is no such type, which means the SDL and the code disagree.
 */
function fieldsOf(schema: GraphQLSchema, name: string): GraphQLFieldMap<unknown, Context> {
  const type = schema.getType(name);
  if (type instanceof GraphQLObjectType === false) {
    throw new Error(`The schema has no object type "${name}". Check the SDL that extends it.`);
  }
  return type.getFields();
}

/**
 * Gives a type's fields their resolvers.
 *
 * @param schema - The extended schema.
 * @param typeName - The type.
 * @param resolvers - The resolvers by field.
 * @param [cost] - What each of the fields costs, on top of what it selects.
 */
function resolveFields(
  schema: GraphQLSchema,
  typeName: string,
  resolvers: Readonly<Record<string, (typeof queries)[string]>>,
  cost?: number,
): void {
  const fields = fieldsOf(schema, typeName);
  for (const [name, resolve] of Object.entries(resolvers)) {
    const target = fields[name];
    if (target === undefined) {
      throw new Error(`The schema has no field ${typeName}.${name}. Check the SDL that extends it.`);
    }
    target.resolve = resolve as typeof target.resolve;
    if (cost !== undefined) {
      const complexity = ({ childComplexity }: { childComplexity: number }) => cost + childComplexity;
      target.extensions = { ...target.extensions, complexity };
    }
  }
}

/**
 * Builds the served schema: reads generated from the tables, and hand-written writes.
 *
 * @param db - The database the generated reads query. Tests pass PGlite.
 * @returns The schema, with its permissions applied.
 *
 * @remarks
 * No write is generated. One would go around the store, and with it the guards, the version history, the copy in
 * memory and the live updates.
 */
export function createSchema(db: DB): GraphQLSchema {
  const { defaultPageSize, maxPageSize } = OPERATION_LIMIT_DEFAULTS;
  const { schema: generated } = buildSchema(db, {
    // Table keys are plural (`skills`). Types and single-row fields are singular (Skill, skill).
    typeNameMapper: 'singularize',
    exclude: { tables: PRIVATE_TABLES, columns: PRIVATE_COLUMNS },
    features: { insert: false, update: false, updateMany: false, delete: false, upsert: false, nestedWrites: false },
    limits: { defaultLimit: defaultPageSize, maxLimit: maxPageSize },
    // Publishes each field's cost for useOperationLimits. On by default, and stated so nobody turns it off.
    complexity: true,
    onError: (error) => asGraphQLError(error) as Error,
  });
  // With every generated write off there is no Mutation root to extend.
  const mutation = new GraphQLObjectType({ name: 'Mutation', fields: {} });
  const base = new GraphQLSchema({ ...generated.toConfig(), mutation });
  const schema = extendSchema(extendSchema(base, parse(TYPE_DEFS)), parse(AUTH_TYPE_DEFS));
  resolveFields(schema, 'Query', { ...queries, ...authQueries });
  resolveFields(schema, 'Mutation', { ...mutations, ...authMutations });
  for (const [typeName, resolvers] of Object.entries(derivedFields)) {
    resolveFields(schema, typeName, resolvers, typeName === 'SkillVersion' ? QUERY_COST : undefined);
  }
  resolveFields(schema, 'SyncSkillResult', { skill: syncedSkill as (typeof queries)[string] });
  const { stateChanged } = fieldsOf(schema, 'Subscription');
  if (stateChanged === undefined) {
    throw new Error('The schema has no field Subscription.stateChanged.');
  }
  stateChanged.subscribe = subscribeToChanges as typeof stateChanged.subscribe;
  stateChanged.resolve = (change) => change;
  return applyPermissions(schema, permissions, {
    fallbackError: (_original, _parent, _args, _context, info) =>
      forbidden(`Not authorized to call ${info.parentType.name}.${info.fieldName}.`),
  });
}
