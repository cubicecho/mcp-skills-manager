---
status: accepted
date: 2026-11-30
decision-makers: vantreeseba
---

# The first person to sign in is the admin, and a provider pairs within 15 minutes of a start

## Context and Problem Statement

A new server has no accounts and no sign-in provider. Someone must set one up without a password
in the environment, and a stranger who reaches a new server must not be able to take it over
later (`4ab3707`).

## Considered Options

| Option | Why not |
|---|---|
| While nobody has an account, anyone may pair a provider for 15 minutes after a start; the first to sign in becomes the admin, who alone changes sign-in afterwards | Chosen |
| An admin password in the environment | A secret to make, store and rotate, beside the provider |
| Pairing open until someone signs in | A forgotten server stays open to anyone who finds it |

## Decision Outcome

Chosen option: "first signer is admin, in a window", because whoever starts the server is there at
the start. `server/src/auth/admin.ts` holds it: `claimFirstAdmin`, `setupWindowEnd`,
`mayChangeSignIn`. A restart opens the window again; everyone else the provider vouches for may
sign in and change everything but sign-in.

### Consequences

* Good, because the setup is one pasted URL.
* Bad, because anyone the provider vouches for can sign in: use a provider you run or trust.
