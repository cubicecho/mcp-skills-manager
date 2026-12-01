/** Signing in, the signed-in person, and the keys agents use. */
export const AUTH_TYPE_DEFS = `
  "A provider the sign-in page has a button for."
  type SignInProvider {
    id: String!
    "What its button says."
    name: String!
    "Where the button sends the browser: a navigation, not a fetch."
    signInUrl: String!
  }

  "How people sign in here."
  type AuthConfig {
    "Whoever opens the web app is signed in as the local admin: on this computer, or on a network the server is told to trust."
    isLocal: Boolean!
    providers: [SignInProvider!]!
  }

  "Where a provider comes from."
  enum SsoSource {
    "Paired from a setup URL."
    PAIRED
    "OIDC_ISSUER in the server's environment, and changed only there."
    ENV
  }

  "A provider, as someone setting sign-in up sees it."
  type SsoProviderSetup {
    id: String!
    name: String!
    source: SsoSource!
    "Only for a caller who may pair."
    issuer: String
    "What the provider sends the browser back to. For the environment's provider, register it there by hand."
    redirectUri: String!
  }

  "How sign-in is set up."
  type SsoSetup {
    providers: [SsoProviderSetup!]!
    "Whether the caller may pair and unpair: the admin, or anyone while there are no accounts and the window is open."
    canPair: Boolean!
    maxProviders: Int!
    "While there are no accounts: until when a provider may be paired without one. A restart opens the window again."
    setupEndsAt: DateTime
  }

  enum UserRole { ADMIN USER }

  "The signed-in person."
  type Me {
    id: UUID!
    email: String!
    name: String
    "Only an admin may change how people sign in."
    role: UserRole!
  }

  "One of the caller's sessions: a browser that is signed in."
  type MySession {
    id: UUID!
    createdAt: DateTime!
    expiresAt: DateTime!
    userAgent: String
    "Whether it is the one asking."
    isCurrent: Boolean!
  }

  "A key an agent, an MCP client or a script sends. Never the key itself."
  type ApiKey {
    id: UUID!
    name: String!
    "Its first characters, to tell keys apart."
    start: String
    createdAt: DateTime!
    "Null for one that never expires."
    expiresAt: DateTime
    "When it last let a request in."
    lastUsedAt: DateTime
  }

  "A key just made."
  type CreatedApiKey {
    "The whole key, shown this once: only its hash is kept."
    key: String!
    apiKey: ApiKey!
  }

  "A session, as the web app keeps it."
  type IssuedSession {
    "Sent back as Authorization: Bearer."
    token: String!
    userId: UUID!
  }

  extend type Query {
    "Readable signed out, for the sign-in page."
    authConfig: AuthConfig!
    "Readable signed out, so a new server can be set up from its sign-in page."
    ssoSetup: SsoSetup!
    me: Me!
    "Every key, newest first."
    apiKeys: [ApiKey!]!
    mySessions: [MySession!]!
  }

  extend type Mutation {
    "Signs whoever opened the web app in as the local admin. FORBIDDEN unless AuthConfig.isLocal."
    signInLocally: IssuedSession!
    "The end of a sign-in through a provider: spends the one-time token the browser came back with."
    verifySignIn(token: String!): IssuedSession!
    "Ends the caller's session."
    signOut: Boolean!
    "Ends one of the caller's sessions. Returns its id."
    endSession(id: UUID!): UUID!
    "Ends every session of the caller but the one asking."
    endOtherSessions: Boolean!
    "Makes a key for an agent. Its key is shown this once."
    createApiKey(name: String!, expiresInDays: Int): CreatedApiKey!
    "Revokes a key at once: its next request is refused and what it has open ends. Returns its id."
    revokeApiKey(id: UUID!): UUID!
    "Pairs with the provider a setup URL names. FORBIDDEN unless SsoSetup.canPair."
    pairSso(setupUrl: String!): SsoSetup!
    "Forgets a paired provider, deleting this server's client there. FORBIDDEN unless SsoSetup.canPair."
    unpairSso(id: String!): SsoSetup!
  }
`;
