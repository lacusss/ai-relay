'use strict';
// Starter files for a new shared workspace. Kept short on purpose: every AI
// reads AGENTS.md at the start of each task, so each line costs quota.

const AGENTS_ZH = `# AI 协作规则

这个文件夹由几个 AI 共用（Claude Code、Codex、Gemini 等）。每个 AI 开始干活前都会读这份规则，所以写短一点。

## 分工
- 用户只需要跟一个 AI 说话（总调度）。总调度用 AI Relay 的 \`delegate\` 工具把活派给别的 AI，再检查结果、告诉用户。
- 顺序：质量第一，省总调度的额度第二，速度第三。
- 苦力活交出去：批量或重复的修改、查资料、读长文档、写初稿。难的、关键的部分总调度自己做。
- 派活说明要写全（对方看不到你的对话）：目标、哪些文件、怎么检查、不要做什么。
- 被派活的 AI 自己做完，不再转派给别人；最后只回一段简短总结。
- 查资料时每条结论附上原文链接，总调度点链接抽查即可，不用重新搜。

## 记录
- 进度：AI Relay 会自动在 handoff.md 记每次派活。其他重要进展，在 handoff.md 末尾追加几行。
- 开始工作时只看 handoff.md 最后几条，不用全读。
- 长期信息（用户偏好、项目决定）放 memory/ 文件夹，一个主题一个文件，用到时再读。

## 绝对不做
- 不在任何文件里写密码、密钥、银行卡号。
- 不替用户输入密码、付款、交易，不绕过验证码，不降低安全设置。这些请用户自己来。
`;

const AGENTS_EN = `# AI collaboration rules

Several AIs share this folder (Claude Code, Codex, Gemini and others). Each reads this file before every task, so keep it short.

## Who does what
- The user talks to one AI, the dispatcher. It hands work to the others with AI Relay's \`delegate\` tool, checks the results and reports back.
- Priorities: quality first, saving the dispatcher's quota second, speed third.
- Hand off the legwork: bulk or repetitive edits, research, long documents, first drafts. The dispatcher keeps the hard, critical parts.
- Write complete briefs (the other AI cannot see your conversation): goal, files, how to check, what not to do.
- An AI given a task does it itself, does not pass it on, and ends with a short summary.
- Research results carry a source link for each fact, so the dispatcher can spot-check instead of searching again.

## Records
- Progress: AI Relay logs each hand-off in handoff.md. Append a few lines there for other important progress.
- When starting, read only the last few entries of handoff.md.
- Long-term facts (user preferences, project decisions) go in memory/, one topic per file, read when needed.

## Never
- Never write passwords, keys or card numbers into any file.
- Never enter passwords, pay, trade, solve CAPTCHAs or lower security settings for the user. The user does those.
`;

function files(zh) {
  return {
    'AGENTS.md': zh ? AGENTS_ZH : AGENTS_EN,
    'CLAUDE.md': zh ? '请遵守 AGENTS.md 里的规则。\n\n@AGENTS.md\n' : 'Follow the rules in AGENTS.md.\n\n@AGENTS.md\n',
    'GEMINI.md': zh ? '请先阅读并遵守本文件夹里的 AGENTS.md。\n' : 'Read and follow AGENTS.md in this folder first.\n',
    'handoff.md': zh ? '# 进度记录\n\n新的记录追加在最后。\n' : '# Progress log\n\nAppend new entries at the end.\n',
    'memory/README.md': zh ? '# memory\n\n长期信息，一个主题一个文件。不要存密码或密钥。\n' : '# memory\n\nLong-term notes, one topic per file. No passwords or keys.\n',
  };
}

module.exports = { files };
