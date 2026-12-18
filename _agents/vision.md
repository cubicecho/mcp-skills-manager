# Vision

What MCP Skills Manager is for. This file lives at `_agents/vision.md`. It is the owner's
statement of purpose: change a goal or a non-goal only with their agreement. What the project is
made of is in [domain-model.md](domain-model.md); where its code is, in [map.md](map.md).

## Purpose

Agents work better with the right instructions, playbooks and references at hand. MCP Skills
Manager keeps those as skills in one place, lets people and agents write and improve them, and
serves them to any MCP client, the whole set or a workspace's share of it.

## Who uses it

| Who | Uses it to |
|---|---|
| A person running agents (the operator) | Write, organize, version and protect skills in a web app, and choose which agent gets which ones |
| An AI agent (an MCP client) | Find a skill by intent, load it as a tool, a resource or a prompt, and write or refine its own skills |
| A person on their own computer | Run the `mcp-skills` command with nothing to set up, and connect local clients over stdio |
| A team or home lab self-hosting it | Run one server, in Docker on Postgres or on a local network, that every agent shares, signed in through their own OpenID Connect provider |
| Tools such as mcp-router | Find the server's endpoints through its discovery documents and mDNS |

## Goals

- Every skill reaches an agent the way its client prefers: a tool, a resource or a prompt, over
  HTTP or stdio.
- An agent finds the right skill, and the right section of it, before loading anything.
- Agents improve their own skills, and the operator decides which skills they may not touch.
- No edit is lost: every save keeps the version before it, and a stale edit is refused rather than
  undoing someone else's.
- Skills stay portable: ordinary `SKILL.md` folders in and out, a whole-server backup, and skills
  that follow a folder in a git repo.
- Safe to put on a network: people sign in, agents have keys of their own that can be revoked, and
  nothing is open unless the network is trusted.
- Nothing to install for one person on one computer.

## Non-goals

What it deliberately does not do, and what does it instead.

- Not an agent or a model client: it serves documents and never runs a model. The MCP client does
  the work.
- Not a public marketplace or registry of skills: each server holds its owner's skills. Share them
  as files, a backup or a git repo.
- Not a git host or a mirror: a linked skill follows one folder of a repo, synced on request, and
  never pushes back. Edit it in the repo.
- No timed or automatic git sync: a sync happens when someone asks for it.
- Skill files on disk are not the store: nothing reads or watches them. Use export and import to
  work on skills as files.
- Not multi-tenant: one server serves one owner's skills, with one admin, and everyone who signs
  in may change every skill.
- Not an MCP router or proxy for other servers: that is mcp-router's job.

## Stage

In use, and maintained: released on every merge to `main` (5.x), as a Docker image and a docs
site. A change keeps the MCP surface (endpoints, tools, resources, prompts) compatible with
existing clients, and any breaking change to data, settings or the API is a major release with
upgrade steps in the README.
