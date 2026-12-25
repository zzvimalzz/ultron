<div align="center">

<img src="build/ultron.png" alt="Ultron logo" width="128">

# Ultron

**A live map, launcher and usage dashboard for your Claude, ChatGPT and OpenCode accounts.**

**[ultron.swymble.com](https://ultron.swymble.com)**

![Windows](https://img.shields.io/badge/Windows-11-0078d4?logo=windows&logoColor=white)
![Electron](https://img.shields.io/badge/Electron-45-47848f?logo=electron&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-green)
![Personal project](https://img.shields.io/badge/Personal%20project-use%20at%20your%20own%20risk-orange)

[Website](https://ultron.swymble.com) · [Download](../../releases/latest) · [Features](#features) · [Install](#install) · [Privacy](#privacy) · [Development](#development) · [License](#license)

<br>

<img src="docs/screenshots/map.png" alt="The Ultron live map: three accounts, their sessions, folders, tool calls and shared memory" width="900">

</div>

> Screenshots on this page show synthetic demo data, not a real account.

## A personal project

I built Ultron for my own PC, to keep track of several Claude and ChatGPT accounts. It isn't a product and nobody is paid to maintain it. It's shared in case it's useful, under the [MIT license](LICENSE):

- It comes **as is**, with no warranty or promise of support.
- It's built and used on **Windows 11**. The installer is **not code-signed**, so Windows will warn you.
- It reads your Claude Code and Codex transcripts and edits their config so they share its memory and skills. See [Privacy](#privacy).

## Features

| | |
| --- | --- |
| **Accounts** | One card per account with its plan, usage limits and update tags. Open it as the desktop app, terminal, Remote Control, VS Code or browser. |
| **Live map** | Every session, folder and tool call as it happens, with a Live panel of each session's latest actions. |
| **Forecast** | Warns before a limit runs out, says whether a job fits in what's left, and suggests how to use expiring room. |
| **Usage** | Tokens, models, active time and a when-you-work heatmap, per account and project. Can combine several PCs. |
| **Delegation** | One account gives another a job (explore, review, plan, implement or generate) and you follow the conversation. |
| **Memory** | One Markdown vault and shared skills for Claude Code and Codex, with a Health tab that checks each account's setup. |

### Accounts

Several Claude, ChatGPT and OpenCode accounts side by side. OpenCode accounts can be opened and show their plan and Go limits; their sessions aren't counted or given work yet. Each card shows the plan, how much of the 5-hour and weekly limits is spent, and an **Update** tag when the CLI or the desktop app is out of date (click it to update).

<p align="center">
  <img src="docs/screenshots/accounts.png" alt="The Accounts page in the dark theme" width="49%">
  <img src="docs/screenshots/accounts-light.png" alt="The Accounts page in the light theme" width="49%">
</p>

### Live map

<p align="center">
  <img src="docs/screenshots/map-live.png" alt="The live map with the Live panel open" width="900">
</p>

### Forecast

<p align="center">
  <img src="docs/screenshots/forecast.png" alt="The Forecast page: which accounts are on pace to run out, and jobs to use up expiring room" width="900">
</p>

When an account is paused or heading past a limit, **Continue on another account** hands a session to one with room.

### Usage

<p align="center">
  <img src="docs/screenshots/usage.png" alt="The Usage page: totals, token mix and tokens over time" width="49%">
  <img src="docs/screenshots/usage-heatmap.png" alt="The Usage page: heatmap, models and accounts" width="49%">
</p>

Usage comes from the sessions stored on this PC. Chat in the apps isn't stored locally, so it isn't counted.

### Delegation

An agent can hand a job to another account through the hub. A job runs in that account's own CLI, on its own plan. It can start up to four at once as a team, and a job can wait for the answers of others, so plan → review runs on its own. An implement job's tests run on its copy and failing ones go back to the delegate, and it can also be checked by a review from another provider before you merge. With no account named, Ultron picks the one with room whose jobs of that kind have gone best. Each answer comes with a one-line summary, how sure the delegate is and what it could not check, and a request can carry a token budget that stops it when passed. A job can wait for the next limit reset instead of being refused, and a review can get a second opinion from another provider. **Implement** jobs ask first and work in a separate copy of the repository on their own branch, so you decide what gets merged. An account keeps one session for everything one chat hands it, whatever the kind of job, and only runs jobs side by side, each in a session of its own, when you ask. The page shows who asked whom, the model, the tokens, and everything that was said. Jobs that share a delegate session, such as a plan, its implementation and its review, are one card and one chronological conversation, each message labelled with its job; separate sessions stay separate. Jobs can be paused, stopped or answered from here. A running job carries on if you close Ultron, and shows up again when you reopen it.

To apply a finished plan, choose **Implement this plan** in Ultron or tell the asking agent to go ahead with the changes. The agent can call `delegation_reply` with `implement: true`. After you approve, the delegate resumes the same chat with its plan and references while editing a separate worktree. For ChatGPT delegates, `delegate` and `delegation_reply` accept up to four local PNG, JPEG, or WebP file paths in `images`. Save any chat-only image to a file first and keep it available until the delegate runs.

<p align="center">
  <img src="docs/screenshots/delegation.png" alt="The Delegation page: a job waiting for permission, running jobs and finished ones" width="49%">
  <img src="docs/screenshots/delegation-job.png" alt="A finished review job and its conversation" width="49%">
  <img src="docs/screenshots/delegation-team.png" alt="A team's page: a timeline row for each job, a dashed bar for the one running in parallel" width="49%">
  <img src="docs/screenshots/delegation-conversation.png" alt="One conversation: a plan, its implementation and its review in a single chat, with both accounts, the time, the tokens and the folder" width="49%">
</p>

### Memory and health

<p align="center">
  <img src="docs/screenshots/memory.png" alt="The Memory tab: notes to confirm, the inbox and recent changes" width="49%">
  <img src="docs/screenshots/health.png" alt="The Health tab: each account's setup and last use" width="49%">
</p>

Facts about you wait under **To confirm** until you review them. Skills (the built-in `kiss` and `repo-structure`, plus your own) are copied into every account's Claude Code and Codex.

## Install

You need Windows and at least one of the [Claude](https://claude.ai/download), [ChatGPT](https://chatgpt.com/download) or [OpenCode](https://opencode.ai/download) desktop apps. The Claude Code, Codex and OpenCode CLIs are optional, but plans, usage and the live map come from them.

1. Download `Ultron-Setup-<version>.exe` from [ultron.swymble.com](https://ultron.swymble.com) or [Releases](../../releases/latest).
2. Run it. If Windows shows "Windows protected your PC", choose **More info → Run anyway**.
3. Open Ultron and follow setup (every step can be skipped).

Closing the window keeps Ultron in the tray so limit warnings still arrive. It checks for updates every six hours.

To run from source you need [Node.js](https://nodejs.org) 22.12+ and Git, on a short path (Windows' 260-character limit breaks Electron otherwise):

```powershell
npm install
npm start
```

After that, double-clicking `Start Ultron.bat` does the same, closing any Ultron that is running first.

## Privacy

Everything stays on your PC unless you turn on device sharing, which uses a server you set up.

- Usage is read from `~/.claude/projects`, `~/.codex/sessions` and each account's CLI folder. Plans and limits come from the account's own CLI, with no model call. Of OpenCode's database, only the time of the last sign-in is read.
- Usage history keeps token counts, models, times and folder names, never conversation text.
- The memory vault is plain Markdown in a folder you choose. Secret-looking notes are refused.
- The activity log in `~/.ultron/logs` records what ran and how long it took, never message or note text.
- Device sharing uploads usage totals and labels only. Transcripts, paths, titles and emails stay local.
- Ultron edits your agents' config (`~/.claude.json`, `~/.codex/config.toml`, `CLAUDE.md` / `AGENTS.md`) to add its hub, memory note and skills. Uninstalling removes all of it; your vault and your own skills stay.

## Development

```powershell
npm test               # unit tests, and every screen opened once in the real app
npm run lint:personal  # fail on personal details in the repo
npm run package        # build dist/Ultron-Setup-<version>.exe
```

Electron 45, no framework and no bundler: CommonJS in `src/main/` and `src/hub/`, vanilla ES modules in `src/renderer/`, `node:test` with synthetic fixtures. Never point development at your real memory vault. Pushing a `v*` tag publishes the installer through GitHub Actions.

## License

Ultron is a [Swymble](https://swymble.com) project.

Ultron is released under the [MIT License](LICENSE): do what you like with it, but it comes with no warranty.

Ultron is an independent project. It isn't affiliated with, endorsed by or sponsored by Anthropic, OpenAI, OpenCode or xAI. Claude, Claude Code, ChatGPT, Codex, OpenCode and Grok are trademarks of their respective owners.
