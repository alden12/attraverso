<p align="center">
  <img src="roadmap/favicon.svg" alt="The attraverso logo: a robot crossing a hanging rope bridge" width="120">
</p>

# attraverso

Context manager for AI agents, against context decay. **Stop throwing away valuable context**: attraverso builds a
durable, structured memory of your project over [MCP](https://modelcontextprotocol.io) (Model Context Protocol), and
it grows as the project does, so coming back to a topic weeks later picks up where it was left rather than starting
over.

That context is version-controlled in your repo: the plan, the reasoning behind it and what was decided. The agent
gets just the slice it needs, and the viewer shows you all of it as a graph, a board and a calendar, so your
projects' context is there whenever you or your agents need it.

## Why

An agent's context window is small, and what it worked out fades as the window fills and is gone once it moves on.
The usual workaround is
a `CLAUDE.md` file that grows unmaintainably, cannot be queried, and rots. Attraverso manages that context
instead: everything worth remembering goes into a real store, and the agent gets back a budget-bounded
slice of what matters now, with the rest a tool call away rather than dumped in wholesale.

Without it, what was decided and why, what was tried and didn't work, and what comes next all decay with the
context that held them, and coming back to a topic means explaining it again, or the agent guessing. With it, you
come back weeks later, say "let's carry on", and the agent already knows the project's direction, what was done
last, what is next and why each choice was made.

The plan lives as version-controlled YAML committed alongside your code, so it is reviewable in a pull request
like any other file, and is rebuilt into an in-memory Postgres ([PGlite](https://pglite.dev)) on load.

And you can see it. The viewer draws the plan as a map, every item grouped by area and linked by what it depends
on, so it is both the way to explore your project and a window into what the agent remembers about it.

<p align="center">
  <img src="docs/screenshots/desktop-graph.jpg" alt="The graph: each area a coloured box of its items, summarised when zoomed out" width="760">
</p>

## Quick start

Needs Node 22 or newer. In your repo, with [Claude Code](https://claude.com/claude-code):

```bash
npm install --save-dev attraverso
claude mcp add --scope project attraverso -- node node_modules/attraverso/server.js
npx attraverso install-hooks
```

With yarn, `yarn add --dev attraverso` in place of the `npm install`. The three lines:

- **Install it as a dev dependency**, which pins its version in your `package.json` and lockfile, so everyone on
  the repo runs the same attraverso and it only changes when you upgrade it (see [Upgrading](#upgrading)).
- **Add its server to the repo's `.mcp.json`**, run by `node` from the installed package. That keeps the pin: it can
  only run the repo's own copy, and if that isn't installed (a fresh clone before `npm install`) it fails rather than
  fetching anything. `npx attraverso` would run the same copy, but where it isn't installed and nothing can ask you
  first, as when Claude Code starts a server, `npx` quietly downloads the latest release instead.
- **Add the compaction hook** to `.claude/settings.json` (alpha), so what was worked out before a compaction is kept:
  after each one, the agent files it into the plan (comments, context items) and leaves a LOG item linking to it.
  The hook runs the installed package with `node` too.

The commands you type yourself use `npx`: in a terminal it runs the repo's copy, and asks before downloading
anything when there isn't one. With Yarn's Plug'n'Play (no `node_modules` folder), use `yarn attraverso` for those,
and `yarn` with the args `["attraverso"]` in place of `node` for the server.

Claude Code loads its servers when a session starts, so start a new one (or restart one already open) and approve
the attraverso server when it asks. Then tell the agent something like:

> Create an attraverso project for this repo, and add items for what we're working on.

And see the plan:

```bash
npx attraverso viewer --open
```

Then ask the agent to set up the LOG area the hook writes to, so each LOG item stays a short past-tense note on what
happened, with its links in comments, and the newest few come back with the rest of the project's context:

> Set the LOG area's name to "Log", its max_body to 500 and its show_recent to 3.

| | | |
| :-: | :-: | :-: |
| <img src="docs/screenshots/desktop-board.jpg" alt="The board: status columns, area lanes, the agreed order first" width="340"> | <img src="docs/screenshots/desktop-calendar.jpg" alt="The calendar: items on their planned days, or when they were filed or last changed" width="340"> | <img src="docs/screenshots/mobile-graph.jpg" alt="The graph on a phone, with the views in a bar along the bottom" width="150"> |
| **Board**: status columns, the agreed order first | **Calendar**: planned dates, or when items were filed or changed | **Phone**: the same views, tabs along the bottom |

## Using it

### In Claude Code

The quick start's `claude mcp add` writes this to the `.mcp.json` at the root of your repo, which you can also
add by hand:

```json
{
  "mcpServers": {
    "attraverso": {
      "command": "node",
      "args": ["node_modules/attraverso/server.js"]
    }
  }
}
```

To try it without installing, make the command `npx` and the args `["-y", "attraverso"]`: `npx` then fetches the
latest release instead of using a pinned copy. That is fine for a look, but it upgrades without asking whenever a new release comes out, so
install it before relying on it.

The plan, `attraverso.yaml`, is created at the root of the repo on first run. Commit it: it is the source of
truth, and its diffs are the history of the plan. Readings, attachments and the graph's layout go in an
`.attraverso/` folder beside it, committed too.

Then ask the agent to call `get_project`, or just to create a project and start planning. The tools describe
themselves, and `get_project` returns the project's protocol - its operating manual - first.

### Seeing it

Ask the agent to open the viewer (the `open_viewer` tool), or open it yourself from a terminal, in the project:

```bash
npx attraverso viewer --open
```

Either way it serves the plan on a `127.0.0.1` address, so it only opens on the machine running it. The terminal
command finds the plan the way the server does (or takes `--store <path>`), prints the URL, and opens it with
`--open`. `--project <key>` picks which project it lands on. It can edit the plan as the agent's viewer can, and
is safe to run beside a connected server on the same file. Ctrl+C stops it.

### Where a claim came from

When something in the plan rests on more than the agent's own reasoning, it can say so. A claim is followed by a
short pointer, and the agent records what stands behind it:

```markdown
The production database runs Postgres 18.4 [ref pg18].
```

A source is one of `user` (your words, verbatim), `test` (the command that checks it), `search` (the URL), `docs`
(the file or page) or `code` (lines of a file at a commit, `src/db/schema.ts:120-140@345a746`). A claim can gather
several over time. It is all optional: anything without a pointer is simply the agent's own reasoning.

When the agent reads the item, each pointer comes back with its sources beside the claim. If the claim has been
edited since a source vouched for it, or the code a `code` source points at has changed, it says so. In the viewer,
references show as numbers - **[1]**, or **[2?]** when one deserves a second look - and clicking one highlights the
claim and shows where it came from. Nothing is ever refused over a reference; it is there to help, not to gate.

### Where the plan lives

In order of precedence:

1. `--store <path>` (repeatable: a plan can span several files), or `APM_STORE_PATH`.
2. The nearest `attraverso.yaml` found walking up from the working directory, like `tsconfig.json`. Inside a git
   repo the search stops at the repo's root.
3. In a git repo with no plan yet, `attraverso.yaml` at the repo's root, created on first run.
4. Outside any repo, `~/.ai-project-manager/attraverso.yaml`, for a personal project with no repo to live in.

To keep the plan somewhere else - under another name, in a subfolder, or one file shared by several repos -
name it with `--store`. A relative path is resolved from the repo root, where Claude Code starts the server:

```json
"args": ["node_modules/attraverso/server.js", "--store", "../plans/shared.yaml"]
```

Repeat `--store` to load a plan split across files; the first one named is where new projects go.

### Upgrading

Upgrade on purpose, and commit the result like any other dependency bump:

```bash
npm install --save-dev attraverso@latest   # or: yarn add --dev attraverso@latest
```

Then restart Claude Code (or reconnect the server from its `/mcp` menu), since it keeps the server running across a
session.

A compaction hook installed before 1.0 runs `npx -y attraverso`, which fetches the latest release when the repo has no
copy of its own; `npx attraverso install-hooks --force` replaces it with one that runs the installed package.

### Upgrading from 0.x

attraverso 1.0 reads only the current plan format, and refuses a plan that 0.x wrote with a message saying so.
Install 1.0 first (as above: the `upgrade` command is new in it, so a pinned 0.x copy doesn't have it), then run this
once, in the folder holding your plan:

```bash
npx attraverso upgrade
```

It converts every plan the server would load from there (or the files and folders you name after it), renames an
old `*.apm.yaml` to `attraverso.yaml` and its `.apm/` folder to `.attraverso/`, and leaves the result for you to look
over and commit. Two old plans sharing one folder are left alone, to merge into one by hand first. Each plan file
now records its format (`format: 1`), so a plan written by a newer attraverso is refused rather than half read, and
one without the line is refused until the upgrade adds it, even when nothing else in it needs converting.

### Claude Desktop

Claude Desktop starts servers without your shell's `PATH`, so a bare `npx` or `node` is often not found. See
[docs/claude-desktop.md](docs/claude-desktop.md) for the setup and the three ways it silently breaks.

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

```sh
yarn install
yarn verify          # typecheck, viewer build, unit tests
yarn verify:all      # plus the end-to-end suite (once: npx playwright install chromium)
yarn viewer          # the graph on http://localhost:5176
yarn build:standalone && yarn test:package   # the packed package, used from Node, NodeNext types and a browser
```

`yarn test:pg` runs the same suite against a server Postgres (`yarn pg:up` starts one in Docker).

To try a change against a real plan, run the server from source over any store: `yarn mcp:dev --store
<path>`, or point a `.mcp.json` at `node_modules/.bin/vite-node src/mcp/server.ts`.

Releasing is `yarn release` (`--dry-run` to rehearse), from an up-to-date checkout of this repo: it verifies,
builds, checks the build starts with clean stdout and that the library works once installed, publishes to npm
and tags the version. The server in the published package is a single self-contained build that needs nothing
installed but Node; the library beside it declares its own dependencies.

## How this repo is maintained

Attraverso is developed in a private repository alongside a hosted version, and the open core is mirrored here
automatically. Issues and pull requests are welcome here; a merged pull request is carried across to the
private repository with its authorship kept, and comes back out in the next export.

## Licence

[Apache-2.0](LICENSE).
