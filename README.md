# AI Relay · 多 AI 协作

**👉 Download / 下载: [latest release / 最新版](https://github.com/lacusss/ai-relay/releases/latest)** (Windows)

[English](#english) · [中文](#中文)

---

## English

**Let the AIs on your PC hand work to each other.**

You talk to one AI, say Claude. When it needs help, it hands the job to Codex or Gemini on your computer and brings the result back. You don't copy and paste between windows, and routine work can go to the AI with quota to spare.

![AI Relay start page](docs/screenshot-en.png)

### How it works

1. Install AI Relay and open it. The first time, it sets itself up: it finds the AI programs on your PC, connects them, creates a shared folder and checks that each one is signed in. You don't need to do anything.
2. On the **Start** page, click **Open Claude**, **Open Codex** or **Open Gemini**. A new conversation opens in the shared folder, in the AI's desktop app if you have it, otherwise in a terminal window.
3. Talk to it as usual. Say things like "have Codex write the code" or "ask Gemini to look this up and give me the sources". It hands the work over by itself.

The AIs you hand work to **don't need to be open**. AI Relay starts them in the background when needed, and they close when done.

### Features

- **One-click start**: open a new conversation with Claude, Codex or Gemini in the shared folder.
- **Automatic setup**: no tutorial, no manual connecting or folder picking.
- **Team page**: see which AIs are installed, connected and signed in; connect, pause or disconnect each one.
- **Hand-offs**: every hand-off with its task, result, time taken and token use.
- **Safety limits**: at most 30 hand-offs per hour, 2 at a time and 20 minutes per job (all adjustable), so a confused AI can't burn your quota.
- **Chinese / English**, **system / light / dark** theme.

### Supported AIs

| AI | What you need |
| --- | --- |
| Claude Code (Anthropic) | Claude Pro / Max, signed in to Claude Code |
| Codex (OpenAI) | ChatGPT Plus / Pro, signed in to Codex |
| Gemini via Antigravity CLI (Google) | Google AI Pro / Ultra, signed in to `agy` |

You need at least two of them. More are planned: Cursor CLI, GitHub Copilot CLI, Qwen Code, Kimi CLI, and OpenCode for API models such as DeepSeek.

### Your accounts stay yours

AI Relay only starts the **official, unmodified** programs you installed and signed in to yourself. It has no sign-in of its own and never reads, stores or sends your passwords or tokens. Each AI uses your own plan and limits.

- Anthropic lets users run the unmodified Claude Code with their own subscription and documents scripting it. [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- OpenAI documents `codex exec` for automation. [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode)
- Google allows running Antigravity CLI headless and as a tool or subagent. [Antigravity terms](https://antigravity.google/terms/)

Records stay on your computer, in `%USERPROFILE%\.ai-relay`.

### Install

1. Download `AI-Relay-Setup-x.y.z.exe` from the [latest release](https://github.com/lacusss/ai-relay/releases/latest) and run it.
2. The installer isn't code-signed yet. If Windows warns you, click **More info → Run anyway**.
3. Restart any AI windows that were already open so they pick up the connection.
4. The first time an AI hands off work, it may ask whether to allow `ai-relay`. Choose **Always allow**.

### For developers

```sh
npm install
npm start          # run the app
npm test           # end-to-end test with the real CLIs (uses a little quota)
npx electron-builder --win   # build the installer into release/
```

The relay itself is a small MCP server (`src/server.js`) with one tool, `delegate`. Installers are built on GitHub Actions (`.github/workflows/build.yml`).

### License

[MIT](LICENSE) © 2026 lacusss

---

## 中文

**让你电脑上的几个 AI 互相派活、一起干活。**

你只跟一个 AI 说话，比如 Claude。它需要帮手时，会自己把活交给电脑上的 Codex 或 Gemini，再把结果拿回来。不用在几个窗口之间复制粘贴，日常小活也可以交给额度多的 AI 去做。

![AI Relay 开始页](docs/screenshot-zh.png)

### 怎么用

1. 安装后打开 AI Relay。第一次打开时它会自动准备：找到电脑上的 AI、把它们连起来、创建共享文件夹、检查有没有登录。你不用做任何操作。
2. 在「开始」页点「打开 Claude」「打开 Codex」或「打开 Gemini」，会在共享文件夹里打开一个新对话。有桌面版就用桌面版，没有就用终端窗口。
3. 像平时一样跟它说话，比如「让 Codex 写代码」「让 Gemini 查一下，附上来源」，它会自己派活。

被派活的 AI **不用开着**：需要时 AI Relay 会在后台自动启动它们，干完就关。

### 功能

- **一键开始**：在共享文件夹里打开 Claude、Codex 或 Gemini 的新对话。
- **全自动准备**：不需要教程，不用手动连接或选文件夹。
- **团队**：看每个 AI 装没装、连没连、登没登录，可以连接、暂停或断开。
- **派活记录**：每次派活的任务、结果、用时和用量。
- **安全上限**：默认每小时最多 30 次、同时最多 2 个、每个活最多 20 分钟（都能改），防止 AI 犯糊涂把额度用光。
- **中文 / English**，**跟随系统 / 浅色 / 深色**。

### 支持的 AI

| AI | 需要什么 |
| --- | --- |
| Claude Code（Anthropic） | Claude Pro / Max，并登录 Claude Code |
| Codex（OpenAI） | ChatGPT Plus / Pro，并登录 Codex |
| Gemini，通过 Antigravity CLI（Google） | Google AI Pro / Ultra，并登录 `agy` |

至少要有两个。以后会加：Cursor CLI、GitHub Copilot CLI、Qwen Code、Kimi CLI，以及通过 OpenCode 接入 DeepSeek 这类按用量付费的模型。

### 你的账号还是你的

AI Relay 只启动你自己安装、自己登录的**官方原版**程序。它自己没有登录功能，也不会读取、保存或发送你的密码和登录凭证。每个 AI 用的都是你自己的套餐和额度。

- Anthropic 允许用户用自己的订阅运行原版 Claude Code，并有脚本调用的说明。[法律与合规](https://code.claude.com/docs/en/legal-and-compliance)
- OpenAI 为自动化提供了 `codex exec`。[Codex 非交互模式](https://learn.chatgpt.com/docs/non-interactive-mode)
- Google 允许无界面运行 Antigravity CLI，并把它当作工具或子助手调用。[Antigravity 条款](https://antigravity.google/terms/)

记录都保存在你自己的电脑上（`%USERPROFILE%\.ai-relay`）。

### 安装

1. 从[最新版页面](https://github.com/lacusss/ai-relay/releases/latest)下载 `AI-Relay-Setup-x.y.z.exe` 并运行。
2. 安装包还没有数字签名。如果 Windows 提示风险，点「更多信息 → 仍要运行」。
3. 已经开着的 AI 窗口要关掉重开，才能连上。
4. 第一次派活时，AI 可能会问是否允许使用 `ai-relay`，选「始终允许」。

### 开发

```sh
npm install
npm start          # 运行软件
npm test           # 用真实的 AI 程序做完整测试（会用掉一点额度）
npx electron-builder --win   # 打安装包到 release/
```

后台是一个很小的 MCP 服务（`src/server.js`），只有一个工具 `delegate`。安装包在 GitHub Actions 上打包（`.github/workflows/build.yml`）。

### 开源协议

[MIT](LICENSE) © 2026 lacusss
