# AI Relay

AI Relay 是一个零依赖的本地 MCP 服务，让 Claude Code、Codex 和 Antigravity CLI 通过 `delegate` 互相派活。你只需和一个 AI 对话，它会把任务交给你已安装并登录的官方工具，再把结果带回来。日常派活无需手动维护交接文件，也能把主力 AI 的额度留给更重要的任务。

## What it does

AI Relay adds a single `delegate` tool to Claude Code, Codex, and Google Antigravity CLI (`agy`). Ask the AI you are already talking to for a second opinion, a batch edit, or a research brief. The relay starts the receiving CLI locally in a working directory and returns its reply to the caller through MCP. The receiving AI gets the task brief and can continue its own earlier conversation in that folder.

Each CLI uses its own sign-in and applicable plan allowance or billing. Delegating routine work can save the caller's quota while using access you already have. The relay passes ordinary tasks and replies directly. It keeps local records and saves very long Antigravity briefs to a task file for `agy` to read.

## Official CLIs and provider terms

AI Relay is designed to launch the official, unmodified CLIs that you install. Sign in through each provider's own CLI. The relay has no sign-in flow and does not read credential stores or exchange account tokens. Child processes inherit the launch environment, including any credentials set as environment variables. Task excerpts and replies can be stored locally, so keep credentials out of briefs and output.

- **Anthropic** documents scripting with Claude Code and allows users to sign in to the unmodified binary with their own subscription. Anthropic specifies additional conditions for offering Claude Code in a product or service and restricts how third-party developers can use consumer plan credentials on behalf of users. [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- **OpenAI** documents `codex exec` for non-interactive automation and supports signing in to Codex with a ChatGPT account. Use is subject to the terms and limits for your account or workspace. [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode), [Using Codex with your ChatGPT plan](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan), [OpenAI Terms of Use](https://openai.com/policies/terms-of-use/)
- **Google** expressly permits calling the unmodified Antigravity harness as a tool or subagent through supported interfaces, including running Antigravity CLI in headless mode. [Google Antigravity Additional Terms of Service](https://antigravity.google/terms/)

## Install

1. Install and sign in to at least two of the supported CLIs. Open `claude`, run `codex login`, or open `agy` and complete its sign-in, depending on which tools you use.
2. **Windows executable.** When a release is available, download `ai-relay.exe` from its assets and double-click it. The executable includes Node.js.

   **npm.** With Node.js 20 or later, run the following once the project's package is available in your npm registry.

   ```sh
   npx ai-relay setup
   ```

3. Setup detects the CLIs, updates their MCP registrations, and offers to create a shared workspace. Its default is `~/AI-Workspace`. Setup sends each detected CLI a short sign-in test. Pass `--no-test` to skip it.
4. Restart any client that was already open. On the first delegation from each client, review the approval prompt for `ai-relay`'s `delegate` tool. If you want to save that approval, choose **Always allow** or its equivalent when the client offers it. The receiving CLI's own file and command permissions still apply, and headless runs may skip an action that requires interactive approval.

## Use

Open a supported client in the project you want to work on and ask in plain language.

- In Claude Code, ask “Have Codex review the latest diff. Report the three most important issues with file and line references. Ask for read mode.”
- In Codex, ask “Ask Antigravity to summarize the release notes and bring back the changes that affect our project.”
- In Antigravity CLI, ask “Delegate a terminology review of `docs/` to Claude Code. Return a list of improvements for me to review.”

Include the goal, files, and how to check the result in the brief. If the client launches MCP servers from another directory, pass your project's absolute path as `cwd`. Set `new_conversation: true` when you want a fresh conversation. `mode` defaults to `write`. Use `read` for review or research tasks. Its enforcement depends on the CLI and its permissions, and AI Relay can still record a handoff locally.

Example `delegate` arguments:

```json
{
  "agent": "codex",
  "task": "Review the latest diff. List bugs with file and line references.",
  "mode": "read",
  "new_conversation": true
}
```

Agent IDs are `claude`, `codex`, and `gemini` (`agy`).

## Status and uninstall

```sh
ai-relay status
ai-relay uninstall
```

`status` reports detected CLIs, configured limits, running jobs, and recent results. `uninstall` removes the MCP registration from detectable clients and keeps your settings and history. For an npm one-off installation, use `npx ai-relay status` or `npx ai-relay uninstall`. On Windows you can also run `.\ai-relay.exe status` or `.\ai-relay.exe uninstall` from the directory with the executable.

## Configuration

Edit `~/.ai-relay/config.json` (`%USERPROFILE%\.ai-relay\config.json` on Windows). `AI_RELAY_HOME`, when set in the launch environment, overrides the state directory.

| Setting | Default | Effect |
| --- | --- | --- |
| `maxCallsPerHour` | `30` | Counts delegated jobs started in the previous hour. |
| `maxConcurrent` | `2` | Caps the number of active delegated jobs. |
| `timeoutMinutes` | `20` | Time budget per CLI attempt. A conversation retry can start another attempt. Rerun setup after changing this value to update Codex's MCP tool timeout. |
| `maxReplyChars` | `4000` | Trims the reply body returned through MCP. The saved reply is available under `outputs/` in the relay state directory. |
| `writeHandoff` | `true` | Appends a short entry to an existing `handoff.md` in the working directory. Set it to `false` to skip the entry. |
| `agents.*.enabled` | `true` | Controls whether the CLI can receive delegated tasks. |
| `agents.*.path` | `""` | Sets the executable path for that agent. An empty or missing file path falls back to autodetection. |
| `agents.*.extraArgs` | `[]` | Adds CLI arguments as an array of strings, one item per argument. These flags can affect permissions, output, and billing. |

`log.jsonl` contains job metadata and brief excerpts. `sessions.json` stores conversation IDs, and `outputs/` holds saved replies, CLI diagnostics, and long Antigravity briefs. `writeHandoff` controls project notes only.

## Roadmap

- Add more CLI adapters for Cursor, Copilot, Qwen Code, Kimi, and OpenCode.
- Reach API-backed models such as DeepSeek through OpenCode.
- Add a settings interface for CLI paths, permissions, and limits.

## License

[MIT](LICENSE) © 2026 lacusss.
