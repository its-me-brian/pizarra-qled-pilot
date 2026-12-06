

<!-- rsc-suggest:start -->
# rsc-suggest — always-on operations layer

If `02-DOCS/wiki/harness/user-profile.md` exists, read it before acting; otherwise use `02-DOCS/wiki/harness/installation-plan.md` and `02-DOCS/wiki/harness/decisions.md`. Use `orient` to keep the user situated and `suggest` to offer a missing skill only when the current task needs it and the skill is available. Close with the configured orientation block.

**rsc updates.** Claude Code, Codex, Gemini CLI, Cursor and OpenCode check for a new rsc on their own. In any other assistant, if `.rsc/auto-update.mjs` exists, run `node .rsc/auto-update.mjs` once on the first turn of a session and relay any notice it prints in one line; if it does not exist, skip this step. "up to date" needs no mention.

<!-- rsc-suggest:end -->
