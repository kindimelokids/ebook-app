# AGENTS.md — ebook-app (code only)

> Every agentic tool reads this file: Codex reads `AGENTS.md` itself, Claude Code reaches it
> through `CLAUDE.md` (which imports it), and any other tool is told to read it first.

> **All specs, ADRs, standards, agents, and the board live in `../knowledge-repo`.**
> This repo holds application code and nothing else. If you are about to write a
> spec, a plan, or research here, you are in the wrong repo.

## INDEX — load only your row

| Situation | Load, in this order |
|---|---|
| **Starting any session** | `../knowledge-repo/projects/ebook-generator/board/HANDOFF.md` |
| **Taking work** | `../knowledge-repo/factory/standards/claim-protocol.md` → `claim.sh <id>` |
| **Writing code** | your card → `../knowledge-repo/factory/agents/implementer.md` → the card's `Files to load` |
| **Why is it built this way** | `../knowledge-repo/projects/ebook-generator/adr/` (the specific ADR only) |
| **What a module may do** | `../knowledge-repo/projects/ebook-generator/architecture/module-map.md` |
| **What the behaviour must be** | `../knowledge-repo/projects/ebook-generator/specs/features/feature-NN-*.md` |
| **How to write it** | `../knowledge-repo/factory/standards/design-principles.md` |
| **Finishing** | `../knowledge-repo/factory/standards/definition-of-done.md` |

Router for everything else: `../knowledge-repo/AGENTS.md`. If your tool is not Claude Code,
read its §Working in any tool first: roles, skills, asking the owner and model tiers.

## Branching

One card = one branch = one worktree. Never work on `master` directly.

Here, `../knowledge-repo` is the **main** checkout. A second parallel session has its own
(`../kr-sess-b`, say) and calls the scripts of that one, until it is inside its worktree.

```sh
../knowledge-repo/factory/scripts/worktree.sh create <card-id>   # branch card/<id>
cd <the path it prints>      # there, ../knowledge-repo is your own checkout
# ... work, commit with the card id in every message ...
# after the review passes: merge, release to done, and only then clean up
# (order: ../knowledge-repo/factory/standards/definition-of-done.md#closing-order)
../knowledge-repo/factory/scripts/cleanup.sh --card <card-id> --apply
```

## Rules for code in this repo

1. **Tests first.** Write the test, watch it fail, then write the code. A bug fix
   starts with a regression test that fails without the fix.
2. **Stay inside the card's declared modules.** If you must touch an undeclared
   module: stop, record it in the card's handoff log, release the card to `todo/`
   and let the planner re-cut it. Editing an undeclared module can corrupt a
   concurrent session's work.
3. **Module boundaries are real.** One entry file per module is public; nothing
   else is imported from outside. One behaviour change should touch one module.
4. **Vendor types stay in adapters.** Core module signatures never mention an SDK type.
5. **No new dependency without an ADR.**
6. **AI produces content JSON only**; layout is deterministic template code. Never
   let a model decide layout — that is the consistency guarantee.
7. **No dead code, no commented-out code, no `TODO` without a card id.**
8. Run the **full** suite before releasing, not just your tests.

## Stack

Next.js full-stack, deployed on Vercel (KICKOFF.md §3). Everything else —
database, payment provider, PDF renderer, image model, background jobs — is
**undecided until Phase 4** and will arrive as ADRs. Do not assume one.

## Status

Scaffolding has not started. Phase 6 fills this repo slice by slice. Until then
the only files here are this router, `CLAUDE.md` (which imports it) and the Claude Code
settings in `.claude/`. How each tool reaches `../knowledge-repo`: `../knowledge-repo/README.md` §First time setup.
