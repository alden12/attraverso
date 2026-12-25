<p align="center">
  <img src="roadmap/favicon.svg" alt="The attraverso logo: a robot crossing a hanging rope bridge" width="120">
</p>

# Attraverso

Context manager for AI agents: solve context decay once and for all. Stop throwing away valuable context.

A mind palace for you and your agent: every plan, decision and the reasoning behind it has its place, so you can
walk back in weeks later and find it where you left it. Automatically build a structured project memory graph over
[MCP](https://modelcontextprotocol.io) that grows with your projects. It stays version-controlled in your repo, and
the agent is handed just the slice it needs when it needs it.

Visualise all of your projects' context in a graph viewer. Fully searchable for whenever you or your agent needs it.

## Why

An agent's context window is small, and what it worked out fades as the window fills. The usual workaround is a
`CLAUDE.md` that grows unmaintainably, can't be queried, and rots. Attraverso keeps that context in a real store
instead, and hands the agent a budget-bounded slice of what matters now, with the rest a tool call away.

So you can come back to a topic weeks later, say "let's carry on", and the agent already knows the direction, what
was done last, what's next and why each choice was made.

The plan is YAML committed beside your code, reviewable in a pull request like any other file, and loaded into an
in-memory Postgres ([PGlite](https://pglite.dev)) to query.

<p align="center">
  <img src="docs/screenshots/desktop-graph.jpg" alt="The graph: each area a coloured box of its items, linked by what depends on what" width="760">
</p>

## Quick start

Needs Node 22 or newer. In your repo, with [Claude Code](https://claude.com/claude-code):

```bash
npm install --save-dev attraverso
claude mcp add --scope project attraverso -- node node_modules/attraverso/server.js
npx attraverso install-hooks
```

That installs Attraverso (its version pinned in your lockfile), adds its server to the repo's `.mcp.json`, and adds a
hook that files what the agent learned into the plan each time its context compacts. With yarn, the first line is
`yarn add --dev attraverso`.

Restart Claude Code, approve the Attraverso server when it asks, and tell the agent something like:

> Create an Attraverso project for this repo, and add items for what we're working on.

Then see the plan:

```bash
npx attraverso viewer --open
```

| | | |
| :-: | :-: | :-: |
| <img src="docs/screenshots/desktop-board.jpg" alt="The board: status columns, area lanes, the agreed order first" width="340"> | <img src="docs/screenshots/desktop-calendar.jpg" alt="The calendar: items on their planned days, or when they were filed or last changed" width="340"> | <img src="docs/screenshots/mobile-graph.jpg" alt="The graph on a phone, with the views in a bar along the bottom" width="150"> |
| **Board**: status columns, the agreed order first | **Calendar**: planned dates, or when items were filed or changed | **Phone**: the same views, tabs along the bottom |

## Using it

### The plan file

The plan, `attraverso.yaml`, is created at the root of the repo on first run, with an `.attraverso/` folder beside it
for readings, attachments and the graph's layout. Commit both: the plan is the source of truth, and its diffs are its
history.

The server finds it the way `tsconfig.json` is found: the nearest `attraverso.yaml` walking up from where it starts,
stopping at the repo's root. Outside any repo it uses `~/.ai-project-manager/attraverso.yaml`. To keep it somewhere
else, name it with `--store` in the server's args in `.mcp.json` (repeatable, for a plan split across files):

```json
{
  "mcpServers": {
    "attraverso": {
      "command": "node",
      "args": ["node_modules/attraverso/server.js", "--store", "../plans/shared.yaml"]
    }
  }
}
```

### The viewer

Ask the agent to open it (`open_viewer`), or run `npx attraverso viewer --open` in the project. It serves the plan
on `127.0.0.1`, can edit it, and is safe to run beside the agent's server. `--project <key>` picks the project it
opens on.

### Where a claim came from

When something in the plan rests on more than the agent's own reasoning, it can say so with a pointer after the
claim, and record the source: your words, a test command, a URL, a doc, or lines of code at a commit.

```markdown
The production database runs Postgres 18.4 [ref pg18].
```

Reading the item brings each source back beside its claim, flagged when the claim or the code has changed since. In
the viewer they show as **[1]**, or **[2?]** when one deserves a second look. It's all optional.

### Upgrading

```bash
npm install --save-dev attraverso@latest
```

Commit the lockfile, and restart Claude Code, which keeps the server running. The server and hook run the installed
copy with `node` rather than `npx`, so nothing changes until you upgrade: where the package is missing, `npx` would
quietly fetch the latest release. A hook installed before 1.0 still uses `npx`; `npx attraverso install-hooks --force`
replaces it.

The viewer says when a newer release is out. It asks npm at most once a day. To stop it asking, set `ATTRAVERSO_NO_UPDATE_CHECK=1` on a machine (it is off when `CI` is set), or turn it off for
a project that pins its version, in the plan file:

```yaml
settings:
  updateCheck: false
```

**From 0.x:** 1.0 refuses a plan 0.x wrote. Install 1.0, then run `npx attraverso upgrade` once in the folder
holding the plan, and look over and commit what it changes (it renames `*.apm.yaml` to `attraverso.yaml` and
`.apm/` to `.attraverso/`).

### Several repos from one folder

To manage all your projects from one place, keep a plan in the folder that holds your repos, and give each repo its
own plan too. From that folder the agent sees every repo's plan; from inside a repo it sees just that one.

```bash
cd ~/code                                  # the folder holding your repos
git init
printf '/*/\n!/.attraverso/\n!/.claude/\n' > .gitignore   # the repos are committed in their own right
npm init -y && npm install --save-dev attraverso
claude mcp add --scope project attraverso -- node node_modules/attraverso/server.js
npx attraverso install-hooks
```

To give a repo its own plan, ask the agent in `~/code` to create a project in that repo's folder, then reconnect the
server (Claude Code's `/mcp` menu) so it loads the new file.

Started in `~/code`, the server keeps its own plan there and loads every `attraverso.yaml` below it, including repos
the outer one ignores, up to three folders down. Each repo's plan stays in that repo, and what the agent changes there
from `~/code` is written to the repo's own file, to commit with it.

To keep the outer folder on GitHub, `git init` it first and then add the remote, rather than cloning it there:
`git clone` refuses a folder that isn't empty.

To search deeper or skip a folder, add `settings` to the outer plan:

```yaml
settings:
  nested:
    depth: 4
    ignore: [archive]
```

### Yarn Plug'n'Play

With no `node_modules` folder, run the commands as `yarn attraverso ...`, and give the server the command `yarn` and
the args `["attraverso"]`.

### Claude Desktop

Claude Desktop needs absolute paths, since it starts servers without your shell's `PATH`. See
[docs/claude-desktop.md](docs/claude-desktop.md).

### From a program

A program can open a plan in-process and call it with typed functions, without the MCP server. It runs in Node
and in a browser: the plan comes in as YAML text and goes out through a callback after every change, so where
it is kept (a file, IndexedDB, the origin-private file system) is up to you.

```ts
import { openPlan } from "attraverso/library";

const plan = await openPlan({ yaml: savedText, save: (yaml) => store(yaml) });
const project = await plan.project("spanish");
const item = await project.createItem({ area: "VERB", title: "The subjunctive" });
await project.addComment(item.ref, "Mixed it up with the conditional again.");
```

Keep one writer per plan: don't run the MCP server on the same file while a program has it open. In a Vite app,
add `optimizeDeps: { exclude: ["@electric-sql/pglite"] }` to the config so the dev server serves PGlite's WASM.

## Developing

See [docs/developing.md](docs/developing.md).

## How this repo is maintained

Attraverso is developed in a private repository alongside a hosted version, and the open core is mirrored here
automatically. Issues and pull requests are welcome here; a merged pull request is carried across to the
private repository with its authorship kept, and comes back out in the next export.

## Licence

[Apache-2.0](LICENSE). A copy or fork carries the attribution in [NOTICE](NOTICE).
