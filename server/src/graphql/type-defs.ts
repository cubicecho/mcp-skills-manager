/** What the generated schema is extended with: derived fields, and the writes, which all go through the store. */
export const TYPE_DEFS = `
  "A supporting file or folder of a skill."
  type SkillEntry {
    "Relative to the skill's folder."
    path: String!
    isFolder: Boolean!
    "Bytes; 0 for a folder."
    size: Int!
    "Whether an export marks it executable."
    executable: Boolean!
  }

  "A supporting file with its content."
  type SkillFileContent {
    path: String!
    "Text, or base64 when \`encoding\` says so."
    content: String!
    "utf8 or base64."
    encoding: String!
    size: Int!
    "Whether it is no text, and so not for a text editor."
    binary: Boolean!
    "The skill's version it was read at, to send back as \`baseVersion\`."
    version: Int!
  }

  "How the server stands."
  type ServerStatus {
    version: String!
    uptimeSeconds: Int!
    skillCount: Int!
    workspaceCount: Int!
    port: Int!
  }

  type SyncSkillResult {
    skill: Skill!
    "Whether the source had moved since the last sync."
    changed: Boolean!
  }

  "Which parts of the server's state changed. Fetch those again."
  type StateChange {
    skills: Boolean!
    workspaces: Boolean!
    settings: Boolean!
    "How often skills were loaded."
    usage: Boolean!
  }

  extend type Skill {
    "Where an export puts its document."
    path: String!
    "Every supporting file and folder, by path."
    files: [SkillEntry!]!
  }

  extend type SkillVersion {
    "Every supporting file and folder it had, by path."
    files: [SkillEntry!]!
  }

  extend type Workspace {
    "Its MCP endpoint, such as /mcp/w/backend."
    path: String!
  }

  extend type Query {
    serverStatus: ServerStatus!
    "Reads one supporting file."
    skillFileContent(skillId: UUID!, path: String!): SkillFileContent!
  }

  input CreateSkillInput {
    "Lowercase letters, digits, dashes and underscores. Left out, \`title\` makes it."
    name: String
    title: String
    description: String
    body: String
    "file (the default) or dir."
    format: String
    "Whether it is served on the root /mcp. Left out, it is."
    global: Boolean
    tags: [String!]
  }

  "The fields to change; one left out, or null, is kept."
  input UpdateSkillInput {
    "Renames it. Versions, usage and memberships follow."
    name: String
    description: String
    body: String
    global: Boolean
    "Whether agents are barred from changing it."
    readOnly: Boolean
    "An empty list clears them."
    tags: [String!]
    "The version the edit was based on. It is refused when a content field it changes has changed since."
    baseVersion: Int
  }

  input GitSourceInput {
    repo: String!
    "A branch, tag or commit."
    ref: String
    "A folder in the repo."
    path: String
  }

  input WriteSkillFileInput {
    path: String!
    content: String!
    "utf8 (the default) or base64. Upload a large file with PUT /api/skills/:id/files instead."
    encoding: String
    "Left out, a file it replaces decides."
    executable: Boolean
    "The version the write was based on. It is refused when the file has changed since."
    baseVersion: Int
    "Refuse it when the path already holds a file or folder, whoever made it."
    mustBeNew: Boolean
  }

  "Swaps one exact passage for another."
  input TextEditInput {
    "It must be there exactly once, unless \`replaceAll\`."
    oldText: String!
    "Empty deletes the passage."
    newText: String!
    replaceAll: Boolean
  }

  input CreateWorkspaceInput {
    name: String!
    "Left out, \`name\` makes it."
    slug: String
    enabled: Boolean
    description: String
    "Names of skills, in order."
    skills: [String!]
    "The members by id, instead of \`skills\`. A skill deleted since is left out."
    skillIds: [UUID!]
    "per-skill or loader. Left out, the server's setting holds."
    skillToolMode: String
  }

  "The fields to change; one left out, or null, is kept."
  input UpdateWorkspaceInput {
    "Renames it, its slug and endpoint too."
    name: String
    enabled: Boolean
    description: String
    "Every member by name, in order."
    skills: [String!]
    "Every member by id, in order, instead of \`skills\`. A skill deleted since is left out."
    skillIds: [UUID!]
    "Null clears the override."
    skillToolMode: String
    "The version the edit was based on. It is refused when the workspace, or which skills it lists, has changed since."
    baseVersion: Int
  }

  "The fields to change; one left out, or null, is kept."
  input UpdateSettingsInput {
    authoringEnabled: Boolean
    disabledAuthoringTools: [String!]
    "per-skill or loader."
    skillToolMode: String
    httpLiveUpdates: Boolean
    lanAdvertise: Boolean
    "Whether search_skills returns the best match's whole skill when it clearly outranks the rest."
    searchAutoLoad: Boolean
    "Whether a loader endpoint sends MCP instructions to search it first."
    loaderInstructions: Boolean
  }

  extend type Mutation {
    createSkill(input: CreateSkillInput!): Skill!
    "Creates a skill linked to a folder in a git repo, fetching it right away."
    importGitSkill(source: GitSourceInput!, name: String, global: Boolean): Skill!
    updateSkill(id: UUID!, input: UpdateSkillInput!): Skill!
    "Swaps passages of a skill's body, or of a supporting text file, in order; all of them or none."
    editSkill(id: UUID!, edits: [TextEditInput!]!, path: String): Skill!
    "Deletes a skill with its files and versions. This cannot be undone. Refused when its content has changed since \`baseVersion\`. Returns its id."
    deleteSkill(id: UUID!, baseVersion: Int): UUID!
    "Puts a kept version's content back, as a new version. Refused when the content has changed since \`baseVersion\`."
    restoreSkillVersion(id: UUID!, version: Int!, baseVersion: Int): Skill!
    "Links a skill to a folder in a git repo and replaces its content with that folder. Refused when the content has changed since \`baseVersion\`."
    linkSkillSource(id: UUID!, source: GitSourceInput!, baseVersion: Int): Skill!
    "Drops a skill's git link, leaving its content."
    unlinkSkillSource(id: UUID!): Skill!
    "Replaces a linked skill's content with the newest copy from its source."
    syncSkill(id: UUID!): SyncSkillResult!
    "Adds or overwrites a supporting file."
    writeSkillFile(id: UUID!, input: WriteSkillFileInput!): Skill!
    createSkillFolder(id: UUID!, path: String!, baseVersion: Int): Skill!
    "Renames or moves a supporting file or folder."
    moveSkillPath(id: UUID!, from: String!, to: String!, baseVersion: Int): Skill!
    "Deletes a supporting file, or a folder with its contents."
    deleteSkillPath(id: UUID!, path: String!, baseVersion: Int): Skill!
    createWorkspace(input: CreateWorkspaceInput!): Workspace!
    updateWorkspace(id: UUID!, input: UpdateWorkspaceInput!): Workspace!
    "Appends a skill to a workspace; one already listed stays where it is."
    addSkillToWorkspace(id: UUID!, skillId: UUID!): Workspace!
    "Returns the id of the workspace it deleted. Refused when it has changed since \`baseVersion\`."
    deleteWorkspace(id: UUID!, baseVersion: Int): UUID!
    updateSettings(input: UpdateSettingsInput!): Setting!
    "Reads everything from the database again, for changes another server made."
    reload: ServerStatus!
  }

  extend schema {
    subscription: Subscription
  }

  type Subscription {
    "Says when the skills, the workspaces, the settings or the use counts have changed. It carries no data: fetch that again."
    stateChanged: StateChange!
  }
`;
