// src/index.ts
import { mkdir as mkdir2, writeFile as writeFile3 } from "fs/promises";
import { dirname as dirname2 } from "path";

// src/approval/approval-hub.ts
import { randomUUID } from "crypto";

// src/renderer/card-builder.ts
function sanitizeCardMarkdown(text) {
  return text.replace(
    /!\[([^\]]*)\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g,
    (_match, altRaw, angleTarget, bareTarget) => {
      const alt = altRaw.trim();
      const target = (angleTarget ?? bareTarget ?? "").trim();
      const label = alt.length > 0 ? alt : "\u56FE\u7247";
      return target.length > 0 ? `\u{1F5BC} ${label}\uFF08${target}\uFF09` : `\u{1F5BC} ${label}`;
    }
  );
}
var MAX_CARD_ANSWER_CHARS = 6e3;
var STATUS_META = {
  running: { label: "\u8FD0\u884C\u4E2D", template: "blue" },
  waiting_approval: { label: "\u7B49\u5F85\u5BA1\u6279", template: "orange" },
  completed: { label: "\u5DF2\u5B8C\u6210", template: "green" },
  cancelled: { label: "\u5DF2\u4E2D\u65AD", template: "grey" },
  failed: { label: "\u5931\u8D25", template: "red" }
};
var APPROVAL_META = {
  pending: { label: "\u7B49\u5F85\u5BA1\u6279", template: "orange" },
  "allowed-once": { label: "\u5DF2\u5141\u8BB8\u4E00\u6B21", template: "green" },
  rejected: { label: "\u5DF2\u62D2\u7EDD", template: "red" },
  cancelled: { label: "\u5DF2\u53D6\u6D88", template: "grey" },
  expired: { label: "\u5BA1\u6279\u8D85\u65F6\uFF0C\u5DF2\u81EA\u52A8\u62D2\u7EDD", template: "grey" },
  "desktop-allowed-once": { label: "\u5DF2\u5728\u684C\u9762\u7AEF\u5904\u7406\uFF08\u5DF2\u5141\u8BB8\uFF09", template: "green" },
  "desktop-rejected": { label: "\u5DF2\u5728\u684C\u9762\u7AEF\u5904\u7406\uFF08\u5DF2\u62D2\u7EDD\uFF09", template: "red" }
};
function truncateText(text, max) {
  if (text.length <= max) return { text, truncated: false };
  return { text: `${text.slice(0, Math.max(0, max - 1))}\u2026`, truncated: true };
}
function plainButton(label, type, value) {
  return {
    tag: "button",
    text: { tag: "plain_text", content: label },
    type,
    behaviors: [{ type: "callback", value }]
  };
}
function formatElapsed(state, now) {
  const end = state.finishedAt ?? now;
  const seconds = Math.max(0, end - state.startedAt) / 1e3;
  return `${seconds.toFixed(1)}s`;
}
function buildTaskCard(state, options = {}) {
  const now = options.now ?? Date.now();
  const meta = STATUS_META[state.status];
  const maxAnswer = options.maxAnswerChars ?? MAX_CARD_ANSWER_CHARS;
  const maxReasoning = options.maxReasoningChars ?? 2500;
  const elements = [
    {
      tag: "markdown",
      content: `**\u72B6\u6001\uFF1A** ${meta.label} \xB7 \u5DF2\u7528\u65F6 ${formatElapsed(state, now)}${state.notice ? `
${state.notice}` : ""}`
    }
  ];
  if (state.approval !== void 0) {
    elements.push({
      tag: "markdown",
      content: `\u23F3 **\u7B49\u5F85\u5DE5\u5177\u5BA1\u6279\uFF1A** \`${state.approval.toolName}\`${state.approval.reason ? ` \u2014 ${state.approval.reason}` : ""}`
    });
  }
  if (state.reasoning.trim().length > 0) {
    const truncated = truncateText(state.reasoning, maxReasoning);
    elements.push({
      tag: "collapsible_panel",
      expanded: false,
      header: {
        title: { tag: "markdown", content: "**\u601D\u8003\u8FC7\u7A0B**" },
        vertical_align: "center"
      },
      elements: [{
        tag: "markdown",
        content: `${sanitizeCardMarkdown(truncated.text)}${truncated.truncated ? "\n\n\u2026\uFF08\u601D\u8003\u5DF2\u622A\u65AD\uFF09" : ""}`
      }]
    });
  }
  if (state.tools.length > 0) {
    const icons = {
      running: "\u23F3",
      completed: "\u2705",
      failed: "\u274C",
      cancelled: "\u23F9"
    };
    const lines = state.tools.map((tool) => {
      const summary = tool.summary ? ` \u2014 ${truncateText(tool.summary, 120).text.replace(/\s+/g, " ")}` : "";
      return `- ${icons[tool.status]} \`${tool.name}\`${summary}`;
    });
    elements.push({ tag: "markdown", content: `**\u5DE5\u5177\u8C03\u7528**
${lines.join("\n")}` });
  }
  if (state.todos !== void 0 && state.todos.length > 0) {
    const icons = {
      completed: "\u2705 \u5DF2\u5B8C\u6210",
      in_progress: "\u{1F504} \u8FDB\u884C\u4E2D",
      pending: "\u2B1C \u5F85\u5904\u7406"
    };
    const completed = state.todos.filter((todo) => todo.status === "completed").length;
    const lines = state.todos.slice(0, 40).map((todo) => `- ${icons[todo.status]}\uFF1A${truncateText(todo.content.replace(/\s+/g, " ").trim(), 160).text}`);
    if (state.todos.length > 40) lines.push(`- \u2026\u53E6\u6709 ${state.todos.length - 40} \u9879`);
    const content = `**DSH \u4EFB\u52A1\u6E05\u5355\uFF08${completed}/${state.todos.length} \u5DF2\u5B8C\u6210\uFF09**
${lines.join("\n")}`;
    elements.push({ tag: "markdown", content: truncateText(content, 3e3).text });
  }
  if (state.answer.trim().length > 0) {
    const truncated = truncateText(state.answer, maxAnswer);
    elements.push({
      tag: "markdown",
      content: `${sanitizeCardMarkdown(truncated.text)}${truncated.truncated ? "\n\n\u2026\uFF08\u56DE\u7B54\u5DF2\u622A\u65AD\uFF0C\u5B8C\u6574\u5185\u5BB9\u5C06\u4F5C\u4E3A\u6587\u4EF6\u53D1\u9001\uFF09" : ""}`
    });
  } else if (state.status === "running") {
    elements.push({ tag: "markdown", content: "\u6B63\u5728\u7B49\u5F85\u6A21\u578B\u8F93\u51FA\u2026" });
  }
  if (state.status === "running" || state.status === "waiting_approval") {
    elements.push(plainButton("\u505C\u6B62\u4EFB\u52A1", "danger", {
      type: "task:stop",
      chatId: state.chatId,
      ...state.sessionId === void 0 ? {} : { sessionId: state.sessionId }
    }));
  }
  elements.push(plainButton("\u65B0\u4F1A\u8BDD", "primary", {
    type: "session:new",
    chatId: state.chatId,
    ...state.workspaceId === void 0 ? {} : { workspaceId: state.workspaceId },
    ...state.cwd === void 0 ? {} : { cwd: state.cwd }
  }));
  return {
    schema: "2.0",
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: meta.template,
      title: { tag: "plain_text", content: `DSH \xB7 ${meta.label}` }
    },
    body: { elements }
  };
}
function buildApprovalCard(state) {
  const meta = APPROVAL_META[state.status];
  const elements = [
    {
      tag: "markdown",
      content: `**\u72B6\u6001\uFF1A** ${meta.label}${state.operatorOpenId ? ` \xB7 \u64CD\u4F5C\u4EBA \`${state.operatorOpenId}\`` : ""}`
    },
    { tag: "markdown", content: `**\u5DE5\u5177\uFF1A** \`${state.toolName}\`` },
    {
      tag: "markdown",
      content: `**\u539F\u56E0\uFF1A** ${state.reason?.trim() || "\u8C03\u7528\u65B9\u672A\u63D0\u4F9B\u539F\u56E0"}`
    }
  ];
  if (state.argumentsSummary?.trim()) {
    elements.push({
      tag: "markdown",
      content: `**\u5173\u8054\u8C03\u7528\u53C2\u6570\u6458\u8981**
\`\`\`
${truncateText(state.argumentsSummary, 900).text}
\`\`\``
    });
  }
  if (state.status === "pending") {
    elements.push(
      plainButton("\u5141\u8BB8\u4E00\u6B21", "primary", {
        type: "approval:decide",
        approvalId: state.approvalId,
        decision: "allow"
      }),
      plainButton("\u62D2\u7EDD", "danger", {
        type: "approval:decide",
        approvalId: state.approvalId,
        decision: "reject"
      })
    );
  }
  return {
    schema: "2.0",
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: meta.template,
      title: { tag: "plain_text", content: `\u26A0\uFE0F \u5DE5\u5177\u6267\u884C\u5BA1\u6279 \xB7 ${meta.label}` }
    },
    body: { elements }
  };
}
function buildTaskNotificationCard(task) {
  const startedAt = task.startedAt ?? task.createdAt;
  const finishedAt = task.finishedAt ?? Date.now();
  const done = task.status === "done";
  const seconds = Math.max(0, finishedAt - startedAt) / 1e3;
  const label = done ? "\u4EFB\u52A1\u5B8C\u6210" : task.status === "failed" ? "\u4EFB\u52A1\u5931\u8D25" : `\u4EFB\u52A1${task.status}`;
  return {
    schema: "2.0",
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: done ? "green" : "red",
      title: { tag: "plain_text", content: `DSH \xB7 ${label}` }
    },
    body: {
      elements: [
        {
          tag: "markdown",
          content: `**\u4EFB\u52A1\uFF1A** \`${task.taskId}\` \xB7 \u8017\u65F6 ${seconds.toFixed(1)}s
**\u4F1A\u8BDD\uFF1A** \`${task.sessionId}\``
        },
        { tag: "markdown", content: `**\u8BF7\u6C42\uFF1A** ${truncateText(task.prompt, 300).text}` },
        {
          tag: "markdown",
          content: task.status === "failed" ? `**\u9519\u8BEF\uFF1A** ${truncateText(task.error ?? task.summary ?? "\u672A\u77E5\u9519\u8BEF", 500).text}` : `**\u6458\u8981\uFF1A** ${truncateText(task.summary ?? "\u65E0\u6458\u8981", 500).text}`
        }
      ]
    }
  };
}
function buildProjectListCard(state) {
  const elements = [];
  if (state.projects.length === 0) {
    elements.push({ tag: "markdown", content: "\u6682\u65E0\u53EF\u7528\u7684 DSH \u9879\u76EE\u3002" });
  }
  for (const project of state.projects.slice(0, 10)) {
    const current = project.id === state.currentWorkspaceId;
    elements.push({
      tag: "markdown",
      content: `**${current ? "\u2B50 \u5F53\u524D\u9879\u76EE \xB7 " : ""}${project.title}**
\`${project.path}\``
    });
    elements.push({
      tag: "button",
      text: { tag: "plain_text", content: "\u5207\u6362\u9879\u76EE" },
      type: current ? "default" : "primary",
      behaviors: [{ type: "callback", value: { type: "project:switch", workspaceId: project.id } }]
    });
    elements.push({
      tag: "button",
      text: { tag: "plain_text", content: "\u67E5\u770B\u4F1A\u8BDD" },
      type: "default",
      behaviors: [{ type: "callback", value: { type: "project:sessions", workspaceId: project.id } }]
    });
    elements.push({
      tag: "button",
      text: { tag: "plain_text", content: "\u65B0\u5EFA\u4F1A\u8BDD" },
      type: "default",
      behaviors: [{ type: "callback", value: { type: "project:new", workspaceId: project.id } }]
    });
  }
  if (state.projects.length > 10) {
    elements.push({ tag: "markdown", content: `\u4EC5\u663E\u793A\u524D 10 \u4E2A\u9879\u76EE\uFF0C\u5171 ${state.projects.length} \u4E2A\u3002` });
  }
  return {
    schema: "2.0",
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: "blue",
      title: { tag: "plain_text", content: "DSH \u9879\u76EE \xB7 \u9009\u62E9\u5DE5\u4F5C\u533A" }
    },
    body: { elements }
  };
}
function buildSessionListCard(state) {
  const elements = [
    { tag: "markdown", content: `**\u8303\u56F4\uFF1A** ${state.scopeLabel}` }
  ];
  if (state.sessions.length === 0) {
    elements.push({ tag: "markdown", content: "\u8FD9\u4E2A\u8303\u56F4\u5185\u6682\u65E0\u4F1A\u8BDD\u3002\u76F4\u63A5\u53D1\u9001\u6D88\u606F\u5373\u53EF\u65B0\u5EFA\u4E00\u4E2A\u6807\u51C6 DSH \u4F1A\u8BDD\u3002" });
  }
  for (const session of state.sessions.slice(0, 26)) {
    const current = session.sessionId === state.currentSessionId;
    const title = session.title?.trim() || `\u65B0\u4F1A\u8BDD ${session.sessionId.slice(0, 8)}`;
    const project = session.workspaceTitle ?? session.cwd ?? "\u672A\u77E5\u9879\u76EE";
    const updated = new Date(session.updatedAt).toISOString().replace("T", " ").slice(0, 19);
    elements.push({
      tag: "markdown",
      content: `**${current ? "\u2B50 \u5F53\u524D\u4F1A\u8BDD \xB7 " : ""}${truncateText(title, 80).text}**
\u9879\u76EE\uFF1A${project} \xB7 \u66F4\u65B0\uFF1A${updated} UTC \xB7 ${session.archived ? "\u5DF2\u5F52\u6863" : session.running ? "\u8FD0\u884C\u4E2D" : "\u7A7A\u95F2"}
\`${session.sessionId}\``
    });
    elements.push({
      tag: "button",
      text: { tag: "plain_text", content: "\u5207\u6362" },
      type: current ? "default" : "primary",
      behaviors: [{ type: "callback", value: { type: "session:use", sessionId: session.sessionId } }]
    });
  }
  if (state.sessions.length > 26) {
    elements.push({ tag: "markdown", content: `\u4EC5\u663E\u793A\u524D 26 \u4E2A\u4F1A\u8BDD\uFF0C\u5171 ${state.sessions.length} \u4E2A\u3002` });
  }
  if (state.totalCount !== void 0 && state.totalCount > state.sessions.length) {
    elements.push({
      tag: "markdown",
      content: `\u4EC5\u5C55\u793A\u6700\u8FD1 ${state.sessions.length} / ${state.totalCount} \u6761\uFF0C\u66F4\u65E9\u4F1A\u8BDD\u53EF\u4F7F\u7528 \`/use <sessionId>\`\u3002`
    });
  }
  elements.push({
    tag: "button",
    text: { tag: "plain_text", content: "\u67E5\u770B\u5168\u90E8\u9879\u76EE" },
    type: "default",
    behaviors: [{ type: "callback", value: { type: "project:list" } }]
  });
  return {
    schema: "2.0",
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: "blue",
      title: { tag: "plain_text", content: "DSH \u4F1A\u8BDD \xB7 \u9009\u62E9\u8981\u63A5\u7BA1\u7684\u4F1A\u8BDD" }
    },
    body: { elements }
  };
}
function buildHelpCard() {
  const rows = [
    ["/projects \xB7 /ws", "\u67E5\u770B DSH \u5168\u90E8\u9879\u76EE\uFF1B\u6309\u94AE\u5207\u6362\u9879\u76EE\u6216\u67E5\u770B\u8BE5\u9879\u76EE\u4F1A\u8BDD"],
    ["/sessions [all]", "\u4F1A\u8BDD\u9009\u62E9\u5361\u7247\uFF1A\u5F53\u524D\u9879\u76EE\u6700\u8FD1 10 \u6761\uFF0C\u6216\u5168\u5C40\u6700\u8FD1 10 \u6761"],
    ["/use <sessionId>", "\u76F4\u63A5\u5207\u6362\u5230\u6307\u5B9A\u5386\u53F2\u4F1A\u8BDD"],
    ["/new [\u76EE\u5F55]", "\u5728\u5F53\u524D\u9879\u76EE\u6216\u6307\u5B9A\u76EE\u5F55\u65B0\u5EFA\u6807\u51C6 DSH \u4F1A\u8BDD"],
    ["/stop [all]", "\u4E2D\u65AD\u5F53\u524D\u4EFB\u52A1\uFF1B\u52A0 all \u540C\u65F6\u6E05\u7A7A\u5C1A\u672A\u5F00\u59CB\u6392\u961F\u7684\u6D88\u606F"],
    ["/steer <\u5185\u5BB9>", "\u5411\u8FD0\u884C\u4E2D\u7684\u4EFB\u52A1\u8FFD\u52A0\u5F15\u5BFC"],
    ["/status", "\u67E5\u770B\u8FDE\u63A5\u3001\u5F53\u524D\u9879\u76EE\u3001\u4F1A\u8BDD\u3001\u76EE\u5F55\u3001\u6A21\u578B\u4E0E\u961F\u5217\u72B6\u6001"],
    ["/diag", "\u751F\u6210\u8BCA\u65AD\u62A5\u544A\uFF1A\u56DE\u590D\u6458\u8981\uFF0C\u5E76\u5199\u5165 ~/.dsh/dsh-feishu-link-diag.json \u4F9B\u684C\u9762\u7AEF DSH \u6392\u67E5"],
    ["/model [provider/model]", "\u4E0D\u5E26\u53C2\u6570\u663E\u793A\u6A21\u578B\u9009\u62E9\u5361\u7247\uFF1B\u5E26\u53C2\u6570\u76F4\u63A5\u5207\u6362\u5F53\u524D\u4F1A\u8BDD\u6A21\u578B"],
    ["/cwd <\u76EE\u5F55>", "\u6821\u9A8C\u76EE\u5F55\u540E\u5207\u6362\u5DE5\u4F5C\u76EE\u5F55\u5E76\u65B0\u5EFA\u4F1A\u8BDD"],
    ["/tasks \xB7 /task <id>", "\u67E5\u770B\u6301\u4E45\u5316\u4EFB\u52A1\u5217\u8868\u4E0E\u4EFB\u52A1\u8BE6\u60C5"],
    ["/skills", "\u5217\u51FA\u5F53\u524D\u9879\u76EE/\u4F1A\u8BDD\u53EF\u7528\u7684\u7528\u6237\u6280\u80FD"],
    ["/skill <\u540D\u79F0> [\u8981\u6C42]", "\u663E\u5F0F\u52A0\u8F7D\u5E76\u4F7F\u7528\u6307\u5B9A\u6280\u80FD"],
    ["/team [on|off]", "\u67E5\u770B\u6216\u5207\u6362\u5F53\u524D\u4F1A\u8BDD\u7684\u667A\u80FD\u4F53\u56E2\u961F\u534F\u4F5C\u6A21\u5F0F"],
    ["/help", "\u663E\u793A\u672C\u5E2E\u52A9\u5361\u7247"]
  ];
  return {
    schema: "2.0",
    config: { wide_screen_mode: true },
    header: {
      template: "blue",
      title: { tag: "plain_text", content: "dsh-feishu-link \xB7 \u6307\u4EE4\u5E2E\u52A9" }
    },
    body: {
      elements: [
        {
          tag: "markdown",
          content: rows.map(([command, description]) => `- \`${command}\` \u2014 ${description}`).join("\n")
        },
        {
          tag: "markdown",
          content: [
            "**\u652F\u6301\u7684\u98DE\u4E66\u4E8B\u4EF6\u4E0E\u56DE\u8C03**",
            "- `im.message.receive_v1` \u2014 \u63A5\u6536\u5355\u804A\u6587\u672C\u3001\u56FE\u7247\u3001\u6587\u4EF6\u3001\u5BCC\u6587\u672C\uFF08post\uFF09\u6D88\u606F",
            "- `card.action.trigger` \u2014 \u63A7\u5236\u53F0/\u4EFB\u52A1\u5361\u7247\u6309\u94AE\u3001\u5DE5\u5177\u5BA1\u6279\u3001\u63D0\u95EE\u9009\u9879\u5361\u4E0E\u6280\u80FD\u9009\u62E9\u56DE\u8C03",
            "\u4EC5\u5904\u7406\u5355\u804A\u4E2D\u7684\u7528\u6237\u6D88\u606F\uFF0C\u7FA4\u804A\u4E0E\u673A\u5668\u4EBA\u6D88\u606F\u4E0D\u4F1A\u5904\u7406\uFF1B\u65E0\u9700\u8BA2\u9605\u5176\u4ED6\u98DE\u4E66\u4E8B\u4EF6\u3002"
          ].join("\n")
        },
        { tag: "markdown", content: "\u666E\u901A\u6587\u672C\u76F4\u63A5\u53D1\u7ED9\u5F53\u524D\u7ED1\u5B9A\u7684 DSH \u4F1A\u8BDD\uFF1B\u540C\u4E00\u804A\u5929\u5185\u7684\u666E\u901A\u6D88\u606F\u4E32\u884C\u6392\u961F\uFF08\u6700\u591A 20 \u6761\uFF09\u3002\u5176\u4ED6 `/` \u5F00\u5934\u7684 DSH \u539F\u751F\u547D\u4EE4\uFF08\u5982 /goal\u3001/compact\u3001/plan\uFF09\u4F1A\u900F\u4F20\u7ED9\u4F1A\u8BDD\u5904\u7406\u3002" },
        { tag: "markdown", content: "**\u4E0A\u624B\u793A\u4F8B**\uFF1A\u53D1\u6587\u5B57\u5F00\u59CB\u5BF9\u8BDD \xB7 \u53D1\u56FE\u7247/\u6587\u4EF6\u81EA\u52A8\u4F5C\u4E3A\u9644\u4EF6\u4EA4\u7ED9 DSH \xB7 \u5BA1\u6279\u5361\u7247\u70B9\u300C\u5141\u8BB8\u4E00\u6B21\u300D\u6216\u300C\u62D2\u7EDD\u300D \xB7 `/use <sessionId>` \u63A5\u7BA1\u684C\u9762\u7AEF\u4F1A\u8BDD \xB7 \u957F\u65F6\u95F4\u4EFB\u52A1\u8FD0\u884C\u4E2D\u53EF\u53D1 `/steer` \u8FFD\u52A0\u5F15\u5BFC\u3002" }
      ]
    }
  };
}
function buildModelListCard(state) {
  const limit = Math.max(1, state.limit ?? 12);
  const shown = state.models.slice(0, limit);
  const elements = [{
    tag: "markdown",
    content: state.current === void 0 ? "\u5F53\u524D\u4F1A\u8BDD\u6A21\u578B\uFF1A\u9ED8\u8BA4\uFF08\u5C1A\u672A\u52A0\u8F7D\u6216\u5C1A\u672A\u9009\u62E9\uFF09" : `\u5F53\u524D\u4F1A\u8BDD\u6A21\u578B\uFF1A\`${state.current.provider}/${state.current.model}\``
  }];
  if (shown.length === 0) {
    elements.push({
      tag: "markdown",
      content: "\u5F53\u524D DSH \u6CA1\u6709\u4E0A\u62A5\u53EF\u7528\u6A21\u578B\uFF1B\u8BF7\u5148\u5728 DSH \u7684\u6A21\u578B\u8BBE\u7F6E\u91CC\u914D\u7F6E provider\uFF0C\u6216\u76F4\u63A5\u53D1\u9001 `/model provider/model`\u3002"
    });
  }
  for (const model of shown) {
    const isCurrent = state.current !== void 0 && state.current.provider === model.provider && state.current.model === model.model;
    const name2 = model.name !== void 0 && model.name !== model.model ? `**${model.name}** \xB7 ` : "";
    const providerLabel = model.providerName !== void 0 && model.providerName !== model.provider ? ` \xB7 ${model.providerName}` : "";
    elements.push({
      tag: "markdown",
      content: `${isCurrent ? "\u2713 " : ""}${name2}\`${model.provider}/${model.model}\`${providerLabel}`
    });
    elements.push(plainButton(isCurrent ? "\u5F53\u524D\u6A21\u578B" : "\u4F7F\u7528\u6B64\u6A21\u578B", "default", {
      type: "model:select",
      provider: model.provider,
      model: model.model
    }));
  }
  if (state.models.length > limit) {
    elements.push({
      tag: "markdown",
      content: `\u4EC5\u663E\u793A\u524D ${limit} \u4E2A\uFF0C\u5171 ${state.models.length} \u4E2A\u3002\u53EF\u76F4\u63A5\u53D1\u9001 \`/model <provider/model>\` \u4F7F\u7528\u5176\u4ED6\u6A21\u578B\u3002`
    });
  }
  return {
    schema: "2.0",
    config: { wide_screen_mode: true },
    header: {
      template: "blue",
      title: { tag: "plain_text", content: "DSH \xB7 \u9009\u62E9\u6A21\u578B" }
    },
    body: { elements }
  };
}
function buildSkillListCard(state) {
  const elements = [];
  if (state.scopeLabel !== void 0 && state.scopeLabel.length > 0) {
    elements.push({ tag: "markdown", content: `**\u8303\u56F4\uFF1A** ${state.scopeLabel}` });
  }
  const shown = state.skills.slice(0, 20);
  if (shown.length === 0) {
    elements.push({ tag: "markdown", content: "\u5F53\u524D\u4F1A\u8BDD/\u9879\u76EE\u6CA1\u6709\u53EF\u7528\u7684\u7528\u6237\u6280\u80FD\u3002\u4F60\u53EF\u4EE5\u76F4\u63A5\u53D1\u9001\u666E\u901A\u6D88\u606F\uFF0C\u6216\u4F7F\u7528 DSH \u539F\u751F\u547D\u4EE4\u3002" });
  }
  for (const skill of shown) {
    const lines = [
      `**\`/${truncateText(skill.name, 64).text}\`**`,
      truncateText(skill.description.trim(), 240).text
    ];
    if (skill.whenToUse !== void 0 && skill.whenToUse.trim().length > 0) {
      lines.push(`\u9002\u7528\uFF1A${truncateText(skill.whenToUse.trim(), 160).text}`);
    }
    elements.push({ tag: "markdown", content: lines.filter((line) => line.length > 0).join("\n") });
    elements.push(plainButton("\u4F7F\u7528\u6B64\u6280\u80FD", "default", { type: "skill:use", skillName: skill.name }));
  }
  if (state.skills.length > shown.length) {
    elements.push({ tag: "markdown", content: `\u4EC5\u663E\u793A\u524D ${shown.length} / ${state.skills.length} \u4E2A\u6280\u80FD\u3002` });
  }
  elements.push({
    tag: "markdown",
    content: "\u70B9\u6280\u80FD\u4E0B\u65B9\u300C\u4F7F\u7528\u6B64\u6280\u80FD\u300D\u540E\u53D1\u9001\u8981\u6C42\u5373\u53EF\uFF1B\u4E5F\u53EF\u4EE5\u53D1\u9001 `/skill <\u540D\u79F0> [\u8981\u6C42]`\uFF08\u552F\u4E00\u524D\u7F00\u53EF\u7701\u7565\uFF0C\u5982 `/s dev \u8981\u6C42`\uFF09\uFF0C\u5176\u4ED6 `/` \u5F00\u5934\u7684 DSH \u539F\u751F\u547D\u4EE4\u4F1A\u76F4\u63A5\u900F\u4F20\u7ED9\u5F53\u524D\u4F1A\u8BDD\u3002"
  });
  return {
    schema: "2.0",
    config: { wide_screen_mode: true, update_multi: true },
    header: { template: "blue", title: { tag: "plain_text", content: "DSH \u6280\u80FD \xB7 \u5F53\u524D\u4F1A\u8BDD\u53EF\u7528\u6280\u80FD" } },
    body: { elements }
  };
}
var CONSOLE_STATE_LABELS = {
  idle: "\u7A7A\u95F2",
  running: "\u8FD0\u884C\u4E2D",
  waiting_approval: "\u7B49\u5F85\u5BA1\u6279",
  failed: "\u5931\u8D25",
  disconnected: "\u8FDE\u63A5\u5DF2\u65AD\u5F00"
};
function buildConsoleCard(state) {
  const title = state.sessionTitle?.trim() || (state.sessionId === void 0 ? "\u5C1A\u672A\u521B\u5EFA\u4F1A\u8BDD" : `\u65B0\u4F1A\u8BDD ${state.sessionId.slice(0, 8)}`);
  const lines = [
    `\u9879\u76EE\uFF1A**${state.projectTitle ?? "\u5C1A\u672A\u9009\u62E9"}**`,
    `\u4F1A\u8BDD\uFF1A${truncateText(title, 60).text}${state.sessionId === void 0 ? "" : `
\`${state.sessionId}\``}`,
    `\u76EE\u5F55\uFF1A\`${state.cwd ?? "\u5C1A\u672A\u9009\u62E9"}\``,
    `\u6A21\u578B\uFF1A${state.modelLabel ?? "\u9ED8\u8BA4\uFF08\u5C1A\u672A\u9009\u62E9\uFF09"}`,
    `\u72B6\u6001\uFF1A${CONSOLE_STATE_LABELS[state.state]} \xB7 \u8FDE\u63A5\uFF1A${state.connectionState}`
  ];
  const elements = [
    { tag: "markdown", content: lines.join("\n") },
    {
      tag: "column_set",
      columns: [
        {
          tag: "column",
          width: "auto",
          elements: [
            plainButton("\u5207\u6362\u9879\u76EE", "default", { type: "project:list" }),
            plainButton("\u5207\u6362\u4F1A\u8BDD", "default", { type: "session:list" }),
            plainButton("\u65B0\u4F1A\u8BDD", "primary", {
              type: "session:new",
              chatId: state.chatId,
              ...state.workspaceId === void 0 ? {} : { workspaceId: state.workspaceId },
              ...state.cwd === void 0 ? {} : { cwd: state.cwd }
            })
          ]
        },
        ...state.state === "running" || state.state === "waiting_approval" ? [{
          tag: "column",
          width: "auto",
          elements: [
            plainButton("\u505C\u6B62\u4EFB\u52A1", "danger", {
              type: "task:stop",
              chatId: state.chatId,
              ...state.sessionId === void 0 ? {} : { sessionId: state.sessionId }
            })
          ]
        }] : [],
        {
          tag: "column",
          width: "auto",
          elements: [
            plainButton("\u5237\u65B0", "default", { type: "console:refresh", chatId: state.chatId })
          ]
        }
      ]
    },
    ...state.state === "disconnected" ? [{ tag: "markdown", content: "\u8FDE\u63A5\u5DF2\u65AD\u5F00\uFF0C\u91CD\u8FDE\u540E\u63A7\u5236\u53F0\u4F1A\u81EA\u52A8\u5237\u65B0\u3002" }] : []
  ];
  return {
    schema: "2.0",
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: state.state === "waiting_approval" ? "orange" : state.state === "failed" || state.state === "disconnected" ? "red" : state.state === "running" ? "blue" : "grey",
      title: { tag: "plain_text", content: "DSH \u63A7\u5236\u53F0" }
    },
    body: { elements }
  };
}
var AUTOMATION_META = {
  completed: { label: "\u5DF2\u5B8C\u6210", template: "green" },
  failed: { label: "\u5931\u8D25", template: "red" },
  blocked: { label: "\u5DF2\u963B\u585E", template: "orange" },
  cancelled: { label: "\u5DF2\u53D6\u6D88", template: "grey" },
  incomplete: { label: "\u5DF2\u7ED3\u675F\uFF08\u672A\u5B8C\u6574\uFF09", template: "orange" }
};
function buildAutomationCard(state) {
  const meta = AUTOMATION_META[state.outcome];
  const lines = [
    `**${state.title}**`,
    `\u72B6\u6001\uFF1A${meta.label}`,
    `\u4F1A\u8BDD\uFF1A\`${state.sessionId}\``
  ];
  if (state.startedAt !== void 0 && state.finishedAt !== void 0 && state.finishedAt >= state.startedAt) {
    lines.push(`\u8017\u65F6\uFF1A${((state.finishedAt - state.startedAt) / 1e3).toFixed(1)}s`);
  }
  if (state.detail !== void 0 && state.detail.trim().length > 0) {
    lines.push(`\u8BF4\u660E\uFF1A${truncateText(state.detail.trim(), 600).text}`);
  }
  if (state.summary !== void 0 && state.summary.trim().length > 0) {
    lines.push("", "**\u6458\u8981**", truncateText(state.summary.trim(), MAX_CARD_ANSWER_CHARS).text);
  }
  return {
    schema: "2.0",
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: meta.template,
      title: { tag: "plain_text", content: `DSH \u81EA\u52A8\u5316 \xB7 ${state.kind === "schedule" ? "\u5B9A\u65F6\u4EFB\u52A1" : state.kind === "goal" ? "Goal" : "\u540E\u53F0\u4F5C\u4E1A"}` }
    },
    body: { elements: [{ tag: "markdown", content: lines.join("\n") }] }
  };
}

// src/approval/approval-hub.ts
var silentLogger = { info() {
}, warn() {
}, error() {
} };
var ApprovalHub = class {
  transport;
  allowUsers;
  isAllowed;
  timeoutMs;
  now;
  generateId;
  logger;
  audit;
  pending = /* @__PURE__ */ new Map();
  constructor(options) {
    this.transport = options.transport;
    this.allowUsers = new Set(options.allowUsers);
    this.isAllowed = options.isAllowed ?? ((operatorOpenId) => this.allowUsers.has(operatorOpenId));
    this.timeoutMs = options.timeoutMs ?? 12e4;
    this.now = options.now ?? Date.now;
    this.generateId = options.generateId ?? randomUUID;
    this.logger = options.logger ?? silentLogger;
    this.audit = options.audit;
  }
  async request(input) {
    if (input.signal?.aborted) return "cancelled";
    const id = this.generateId();
    let resolveOutcome;
    const outcome = new Promise((resolve3) => {
      resolveOutcome = resolve3;
    });
    const pending = {
      id,
      input,
      resolve: resolveOutcome,
      settled: false,
      ...input.signal === void 0 ? {} : { signal: input.signal }
    };
    this.pending.set(id, pending);
    this.record({ action: "asked", approvalId: id, chatId: input.chatId, toolName: input.toolName, at: this.now() });
    this.logger.info(`feishu-bridge: approval ${id} requested for ${input.toolName} in chat ${input.chatId}`);
    let desktopRawPromise;
    if (input.competingDecision !== void 0) {
      const compete = input.competingDecision;
      desktopRawPromise = Promise.resolve().then(() => compete());
      desktopRawPromise.then((desktopOutcome) => {
        if (desktopOutcome === "unavailable") return;
        if (desktopOutcome === "allowed-once") {
          this.settle(pending, desktopOutcome, "desktop-allowed-once");
        } else if (desktopOutcome === "rejected") {
          this.settle(pending, desktopOutcome, "desktop-rejected");
        } else if (desktopOutcome === "cancelled") {
          this.settle(pending, desktopOutcome, "cancelled");
        }
      }).catch((error) => {
        this.logger.warn(`feishu-bridge: desktop approval answerer failed: ${errorMessage(error)}`);
      });
    }
    try {
      const card = buildApprovalCard({
        approvalId: id,
        toolName: input.toolName,
        ...input.reason === void 0 ? {} : { reason: input.reason },
        ...input.argumentsSummary === void 0 ? {} : { argumentsSummary: input.argumentsSummary },
        status: "pending"
      });
      const cardMessageId = input.messageId !== void 0 ? await this.transport.replyCard(input.messageId, card) : this.transport.sendCardToChat !== void 0 ? await this.transport.sendCardToChat(input.chatId, card) : (() => {
        throw new Error("approval transport has no chat-card sender");
      })();
      pending.cardMessageId = cardMessageId;
      if (!pending.settled && this.transport.pinMessage !== void 0) {
        try {
          await this.transport.pinMessage(cardMessageId);
        } catch (error) {
          this.logger.warn(`feishu-bridge: approval card pin failed: ${errorMessage(error)}`);
        }
        if (pending.settled) this.unpin(pending);
      }
    } catch (error) {
      this.logger.error(`feishu-bridge: failed to send approval card: ${errorMessage(error)}`);
      if (pending.settled) return outcome;
      if (desktopRawPromise !== void 0) {
        let timeoutHandle;
        const timeoutPromise = new Promise((resolve3) => {
          timeoutHandle = setTimeout(() => resolve3("timeout"), this.timeoutMs);
        });
        const desktopOutcome = await Promise.race([
          desktopRawPromise.catch(() => "unavailable"),
          timeoutPromise
        ]);
        if (timeoutHandle !== void 0) clearTimeout(timeoutHandle);
        if (desktopOutcome === "timeout") {
          if (!pending.settled) this.settle(pending, "rejected", "expired");
          return outcome;
        }
        if (desktopOutcome !== "unavailable") {
          if (!pending.settled) {
            this.settle(
              pending,
              desktopOutcome,
              desktopOutcome === "allowed-once" ? "desktop-allowed-once" : desktopOutcome === "rejected" ? "desktop-rejected" : "cancelled"
            );
          }
          return outcome;
        }
      }
      this.pending.delete(id);
      this.cleanup(pending);
      this.record({
        action: "decided",
        approvalId: id,
        chatId: input.chatId,
        toolName: input.toolName,
        outcome: "unavailable",
        at: this.now()
      });
      pending.settled = true;
      pending.resolve("unavailable");
      return outcome;
    }
    if (pending.settled) {
      if (pending.patch !== void 0) await pending.patch;
      else await this.patchTerminal(pending);
      return outcome;
    }
    pending.timer = setTimeout(() => {
      this.settle(pending, "rejected", "expired");
    }, this.timeoutMs);
    if (typeof pending.timer === "object" && pending.timer !== null && "unref" in pending.timer) {
      pending.timer.unref();
    }
    const signal = input.signal;
    if (signal !== void 0) {
      pending.abortListener = () => {
        this.settle(pending, "cancelled", "cancelled");
      };
      signal.addEventListener("abort", pending.abortListener, { once: true });
      if (signal.aborted) pending.abortListener();
    }
    return outcome;
  }
  /** Apply a whitelisted card click. Returns true only when it settled a pending approval. */
  handleButton(click) {
    if (click.value.action !== "approval" && click.value.action !== "approval:decide") return false;
    const id = click.value.approvalId;
    const rawDecision = click.value.decision;
    const decision = rawDecision === "allow" || rawDecision === "allowed-once" ? "allow" : rawDecision === "reject" || rawDecision === "rejected" ? "reject" : void 0;
    if (typeof id !== "string" || decision === void 0) return false;
    const pending = this.pending.get(id);
    if (pending === void 0) return false;
    if (!this.isAllowed(click.operatorOpenId)) {
      this.logger.warn(`feishu-bridge: ignored approval click from non-whitelisted operator ${click.operatorOpenId}`);
      return false;
    }
    if (pending.settled) return false;
    if (decision === "allow") {
      this.settle(pending, "allowed-once", "allowed-once", click.operatorOpenId);
    } else {
      this.settle(pending, "rejected", "rejected", click.operatorOpenId);
    }
    return true;
  }
  /** Withdraw every pending approval on plugin shutdown; callers unblock as cancelled. */
  async dispose() {
    const records = [...this.pending.values()];
    for (const pending of records) this.settle(pending, "cancelled", "cancelled");
    await Promise.allSettled(records.map((record) => record.patch).filter(Boolean));
  }
  settle(pending, outcome, cardStatus, operatorOpenId) {
    if (pending.settled) return;
    pending.settled = true;
    pending.settledCardStatus = cardStatus;
    this.pending.delete(pending.id);
    this.cleanup(pending);
    this.record({
      action: "decided",
      approvalId: pending.id,
      chatId: pending.input.chatId,
      toolName: pending.input.toolName,
      outcome,
      at: this.now(),
      ...operatorOpenId === void 0 ? {} : { operatorOpenId }
    });
    this.logger.info(`feishu-bridge: approval ${pending.id} decided: ${outcome}`);
    pending.resolve(outcome);
    if (pending.cardMessageId !== void 0) {
      pending.patch = this.patchCard(pending, cardStatus, operatorOpenId);
      this.unpin(pending);
    }
  }
  unpin(pending) {
    const messageId = pending.cardMessageId;
    if (messageId === void 0 || this.transport.unpinMessage === void 0) return;
    void this.transport.unpinMessage(messageId).catch((error) => {
      this.logger.warn(`feishu-bridge: approval card unpin failed: ${errorMessage(error)}`);
    });
  }
  async patchTerminal(pending) {
    const cardStatus = pending.settledCardStatus ?? (pending.input.signal?.aborted ? "cancelled" : "rejected");
    pending.patch = this.patchCard(pending, cardStatus);
    await pending.patch;
  }
  async patchCard(pending, status, operatorOpenId) {
    if (pending.cardMessageId === void 0) return;
    try {
      await this.transport.patchCard(pending.cardMessageId, buildApprovalCard({
        approvalId: pending.id,
        toolName: pending.input.toolName,
        ...pending.input.reason === void 0 ? {} : { reason: pending.input.reason },
        ...pending.input.argumentsSummary === void 0 ? {} : { argumentsSummary: pending.input.argumentsSummary },
        status,
        ...operatorOpenId === void 0 ? {} : { operatorOpenId }
      }));
    } catch (error) {
      this.logger.warn(`feishu-bridge: approval card update failed: ${errorMessage(error)}`);
    }
  }
  cleanup(pending) {
    if (pending.timer !== void 0) clearTimeout(pending.timer);
    pending.timer = void 0;
    if (pending.signal !== void 0 && pending.abortListener !== void 0) {
      pending.signal.removeEventListener("abort", pending.abortListener);
    }
  }
  record(record) {
    this.audit?.(record);
  }
};
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

// src/tasks/feishu-task-link.ts
var GUID_PATTERN = /^[A-Za-z0-9_-]{12,128}$/;
var GUID_KEYS = /* @__PURE__ */ new Set(["guid", "task_guid", "taskguid", "todo_guid", "todoguid", "task_id", "taskid"]);
function extractFeishuTaskGuid(text) {
  if (text.length === 0) return void 0;
  const linkPattern = /(?:https?:\/\/)?[^\s<>"')]*(?:todo|task)\/[^\s<>"')]*/gi;
  for (const match of text.matchAll(linkPattern)) {
    const link = match[0];
    const query = link.indexOf("?");
    if (query < 0) continue;
    try {
      const params = new URLSearchParams(link.slice(query + 1));
      for (const name2 of ["guid", "task_guid", "taskGuid"]) {
        const value = params.get(name2);
        if (value !== null && GUID_PATTERN.test(value)) return value;
      }
    } catch {
    }
  }
  return void 0;
}
function extractFeishuTaskGuidFromContent(content, depth = 0) {
  if (depth > 8) return void 0;
  if (typeof content === "string") {
    const direct = extractFeishuTaskGuid(content);
    if (direct !== void 0) return direct;
    const trimmed = content.trim();
    if ((trimmed.startsWith("{") || trimmed.startsWith("[")) && trimmed.length < 2e5) {
      try {
        return extractFeishuTaskGuidFromContent(JSON.parse(trimmed), depth + 1);
      } catch {
        return void 0;
      }
    }
    return void 0;
  }
  if (Array.isArray(content)) {
    for (const item of content) {
      const found = extractFeishuTaskGuidFromContent(item, depth + 1);
      if (found !== void 0) return found;
    }
    return void 0;
  }
  if (typeof content !== "object" || content === null) return void 0;
  const record = content;
  let fallback;
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === "string" && GUID_KEYS.has(key.toLowerCase()) && GUID_PATTERN.test(value)) {
      if (key.toLowerCase().includes("task") || key.toLowerCase().includes("todo")) return value;
      fallback ??= value;
    }
  }
  if (fallback !== void 0) return fallback;
  for (const value of Object.values(record)) {
    const found = extractFeishuTaskGuidFromContent(value, depth + 1);
    if (found !== void 0) return found;
  }
  return void 0;
}

// src/connection/event-parser.ts
function isRecord(value) {
  return typeof value === "object" && value !== null;
}
function parseImMessageEvent(input) {
  if (!isRecord(input)) return null;
  const sender = input.sender;
  const message2 = input.message;
  if (!isRecord(sender) || !isRecord(message2)) return null;
  if (sender.sender_type !== "user") return null;
  const senderId = sender.sender_id;
  if (!isRecord(senderId) || typeof senderId.open_id !== "string" || senderId.open_id.length === 0) return null;
  if (typeof input.event_id !== "string" || input.event_id.length === 0) return null;
  if (typeof message2.message_id !== "string" || message2.message_id.length === 0) return null;
  if (typeof message2.chat_id !== "string" || message2.chat_id.length === 0) return null;
  if (message2.chat_type !== "p2p") return null;
  if (typeof message2.content !== "string") return null;
  if (message2.message_type !== "text" && message2.message_type !== "image" && message2.message_type !== "file" && message2.message_type !== "post" && message2.message_type !== "todo" && message2.message_type !== "interactive") return null;
  let content;
  try {
    content = JSON.parse(message2.content);
  } catch {
    return null;
  }
  if (!isRecord(content)) return null;
  let text = "";
  let attachments = [];
  if (message2.message_type === "text") {
    if (typeof content.text !== "string" || content.text.trim().length === 0) return null;
    text = content.text.trim();
  } else if (message2.message_type === "image") {
    if (typeof content.image_key !== "string" || content.image_key.length === 0) return null;
    attachments = [{
      kind: "image",
      fileKey: content.image_key,
      fileName: `image-${message2.message_id}.png`
    }];
  } else if (message2.message_type === "file") {
    if (typeof content.file_key !== "string" || content.file_key.length === 0) return null;
    attachments = [{
      kind: "file",
      fileKey: content.file_key,
      fileName: typeof content.file_name === "string" && content.file_name.length > 0 ? content.file_name : `file-${message2.message_id}`
    }];
  } else if (message2.message_type === "todo" || message2.message_type === "interactive") {
    const guid = extractFeishuTaskGuidFromContent(content);
    if (guid === void 0) return null;
    text = `https://applink.feishu.cn/client/todo/detail?guid=${encodeURIComponent(guid)}`;
  } else {
    const post = extractPost(content, message2.message_id);
    if (post === null) return null;
    text = post.text;
    attachments = post.attachments;
  }
  const rawCreateTime = typeof message2.create_time === "string" ? Number(message2.create_time) : NaN;
  const createTime = Number.isFinite(rawCreateTime) ? rawCreateTime : void 0;
  return {
    eventId: input.event_id,
    messageId: message2.message_id,
    chatId: message2.chat_id,
    chatType: "p2p",
    senderOpenId: senderId.open_id,
    messageType: message2.message_type,
    text,
    ...attachments.length === 0 ? {} : { attachments },
    ...createTime === void 0 ? {} : { createTime }
  };
}
function extractPost(content, messageId) {
  const candidate = ["zh_cn", "en_us"].map((key) => content[key]).find((value) => isRecord(value) && Array.isArray(value.content)) ?? Object.values(content).find((value) => isRecord(value) && Array.isArray(value.content));
  if (!isRecord(candidate) || !Array.isArray(candidate.content)) return null;
  const lines = [];
  if (typeof candidate.title === "string" && candidate.title.trim().length > 0) {
    lines.push(candidate.title.trim());
  }
  const attachments = [];
  for (const paragraph of candidate.content) {
    if (!Array.isArray(paragraph)) continue;
    let line = "";
    for (const node of paragraph) {
      if (!isRecord(node)) continue;
      if (node.tag === "text" || node.tag === "link" || node.tag === "md") {
        if (typeof node.text === "string") line += node.text;
      } else if (node.tag === "img" && typeof node.image_key === "string" && node.image_key.length > 0) {
        attachments.push({
          kind: "image",
          fileKey: node.image_key,
          fileName: `post-${messageId}-${attachments.length + 1}.png`
        });
      } else if (node.tag === "file" && typeof node.file_key === "string" && node.file_key.length > 0) {
        attachments.push({
          kind: "file",
          fileKey: node.file_key,
          fileName: typeof node.file_name === "string" ? node.file_name : `post-${messageId}-${attachments.length + 1}`
        });
      }
    }
    if (line.trim().length > 0) lines.push(line.trim());
  }
  if (lines.length === 0 && attachments.length === 0) return null;
  return { text: lines.join("\n"), attachments };
}
function parseCardAction(input) {
  if (!isRecord(input)) return null;
  const operator = input.operator;
  const action = input.action;
  if (!isRecord(operator) || typeof operator.open_id !== "string" || !isRecord(action)) return null;
  const context = isRecord(input.context) ? input.context : void 0;
  const chatId = context?.open_chat_id ?? input.open_chat_id;
  const messageId = context?.open_message_id ?? input.open_message_id;
  if (typeof chatId !== "string" || typeof messageId !== "string") return null;
  let value = action.value;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!isRecord(value)) return null;
  const rawType = typeof value.type === "string" ? value.type : typeof value.action === "string" ? value.action : void 0;
  if (rawType === void 0) return null;
  const canonical = LEGACY_CARD_ACTION_NAMES[rawType] ?? rawType;
  const rawDecision = value.decision;
  const decision = rawDecision === "allow" || rawDecision === "allowed-once" ? "allow" : rawDecision === "reject" || rawDecision === "rejected" ? "reject" : rawDecision;
  return {
    operatorOpenId: operator.open_id,
    chatId,
    messageId,
    value: {
      ...value,
      action: canonical,
      ...typeof decision === "string" ? { decision } : {}
    }
  };
}
var LEGACY_CARD_ACTION_NAMES = {
  "approval": "approval:decide",
  "task.stop": "task:stop",
  "task.new": "session:new",
  "workspace.switch": "project:switch",
  "workspace.sessions": "project:sessions",
  "workspace.new": "project:new",
  "projects.open": "project:list",
  "session.switch": "session:use"
};

// src/gateway/access-control.ts
var AccessControl = class {
  allowed;
  constructor(allowedUsers) {
    this.allowed = new Set(allowedUsers);
  }
  isAllowed(openId) {
    return this.allowed.has(openId);
  }
};

// src/gateway/dedupe.ts
var DEFAULT_TTL_MS = 10 * 60 * 1e3;
var DEFAULT_MAX_ENTRIES = 1e4;
var DedupeCache = class {
  entries = /* @__PURE__ */ new Map();
  ttlMs;
  maxEntries;
  now;
  onAccept;
  constructor(options = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.now = options.now ?? Date.now;
    this.onAccept = options.onAccept;
  }
  /**
   * Atomically check and record a group of identifiers.
   * Returns false when any unexpired identifier was already observed.
   */
  accept(identifiers) {
    const now = this.now();
    this.purgeExpired(now);
    const keys = [...new Set(identifiers.filter((key) => typeof key === "string" && key.length > 0))];
    for (const key of keys) {
      const expiresAt2 = this.entries.get(key);
      if (expiresAt2 !== void 0) {
        this.entries.delete(key);
        this.entries.set(key, expiresAt2);
        return false;
      }
    }
    const expiresAt = now + this.ttlMs;
    for (const key of keys) {
      this.entries.delete(key);
      this.entries.set(key, expiresAt);
      while (this.entries.size > this.maxEntries) {
        const oldest = this.entries.keys().next().value;
        if (oldest === void 0) break;
        this.entries.delete(oldest);
      }
    }
    try {
      this.onAccept?.(keys, expiresAt);
    } catch {
    }
    return true;
  }
  /**
   * Re-insert a previously persisted key/expiry without calling onAccept.
   * Expired entries are skipped. Safe to call before event admission starts.
   */
  restore(key, expiresAt) {
    if (key.length === 0 || expiresAt <= this.now()) return;
    this.entries.set(key, expiresAt);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === void 0) break;
      this.entries.delete(oldest);
    }
  }
  get size() {
    this.purgeExpired(this.now());
    return this.entries.size;
  }
  clear() {
    this.entries.clear();
  }
  purgeExpired(now) {
    for (const [key, expiresAt] of this.entries) {
      if (expiresAt <= now) this.entries.delete(key);
    }
  }
};

// src/gateway/gateway.ts
var silentLogger2 = {
  info() {
  },
  warn() {
  },
  error() {
  }
};
var MessageGateway = class {
  access;
  dedupe;
  logger;
  onMessage;
  isPairedUser;
  isPairingActive;
  counters = { accepted: 0, denied: 0, duplicate: 0, ignored: 0 };
  constructor(options) {
    this.access = new AccessControl(options.allowUsers);
    this.dedupe = options.dedupe ?? new DedupeCache();
    this.logger = options.logger ?? silentLogger2;
    this.onMessage = options.onMessage;
    this.isPairedUser = options.isPairedUser;
    this.isPairingActive = options.isPairingActive;
  }
  handleEvent(rawEvent) {
    const message2 = parseImMessageEvent(rawEvent);
    if (message2 === null) {
      this.counters.ignored++;
      return { status: "ignored" };
    }
    const allowed = this.access.isAllowed(message2.senderOpenId) || this.optionsIsPairedUser(message2.senderOpenId);
    const pairingAttempt = !allowed && this.optionsIsPairingActive() && /^\/pair(?:\s+[\s\S]*)?$/i.test(message2.text.trim());
    if (!allowed && !pairingAttempt) {
      this.counters.denied++;
      this.logger.warn(
        `feishu-bridge: denied sender open_id=${message2.senderOpenId}; add it to allowUsers to permit access`
      );
      return { status: "denied", openId: message2.senderOpenId };
    }
    if (!this.dedupe.accept([message2.eventId, message2.messageId])) {
      this.counters.duplicate++;
      return { status: "duplicate", openId: message2.senderOpenId };
    }
    Promise.resolve().then(() => this.onMessage(message2)).catch((error) => {
      this.logger.error(`feishu-bridge: message dispatch failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    this.counters.accepted++;
    return { status: "accepted", openId: message2.senderOpenId };
  }
  /** Cumulative in-process counters (since plugin activation); used by `/diag`. */
  statistics() {
    return { ...this.counters };
  }
  optionsIsPairedUser(openId) {
    try {
      return this.isPairedUser?.(openId) === true;
    } catch {
      return false;
    }
  }
  optionsIsPairingActive() {
    try {
      return this.isPairingActive?.() === true;
    } catch {
      return false;
    }
  }
};

// src/router/session-router.ts
import { rm, writeFile as writeFile2 } from "fs/promises";

// src/renderer/media.ts
import { randomUUID as randomUUID2 } from "crypto";
import { join, resolve, sep } from "path";
import { tmpdir } from "os";
import { mkdir, writeFile } from "fs/promises";
function sanitizeFileName(input, fallback = "attachment") {
  const base = input.split(/[\\/]/).pop() ?? "";
  let safe = base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/g, "").trim();
  if (safe.length === 0 || safe === "." || safe === "..") safe = fallback;
  const limited = safe.slice(0, 120);
  return limited.length === 0 ? fallback : limited;
}
function attachmentDestination(cwd, messageId, fileName) {
  const inbox = resolve(cwd, ".dsh-feishu-inbox");
  const messageDir = resolve(inbox, sanitizeFileName(messageId, "message"));
  const destination = resolve(messageDir, sanitizeFileName(fileName));
  if (!destination.startsWith(`${inbox}${sep}`)) {
    throw new Error("feishu-bridge: attachment destination escaped the inbox");
  }
  return destination;
}
async function prepareAttachmentDestination(cwd, messageId, fileName) {
  const destination = attachmentDestination(cwd, messageId, fileName);
  await mkdir(resolve(destination, ".."), { recursive: true });
  return destination;
}
function buildAttachmentPrompt(text, saved) {
  if (saved.length === 0) return text;
  const lines = [
    "\u98DE\u4E66\u6D88\u606F\u5305\u542B\u4EE5\u4E0B\u672C\u5730\u9644\u4EF6\uFF0C\u8BF7\u4F7F\u7528\u6587\u4EF6/\u56FE\u7247\u8BFB\u53D6\u5DE5\u5177\u5206\u6790\uFF1A",
    ...saved.map((item) => `- ${item.kind === "image" ? "\u56FE\u7247" : "\u6587\u4EF6"}\uFF1A${item.path}\uFF08\u539F\u6587\u4EF6\u540D\uFF1A${item.fileName}\uFF09`)
  ];
  return [text.trim(), lines.join("\n")].filter((part) => part.length > 0).join("\n\n");
}
async function writeLongOutputFile(answer, directory = tmpdir()) {
  const fileName = "dsh-reply.md";
  const path = join(directory, `dsh-feishu-${randomUUID2()}.md`);
  const buffer = Buffer.from(answer, "utf8");
  await writeFile(path, buffer);
  return { path, fileName, buffer };
}

// src/renderer/stream-updater.ts
function errorMessage2(error) {
  return error instanceof Error ? error.message : String(error);
}
var terminalStatuses = /* @__PURE__ */ new Set(["completed", "cancelled", "failed"]);
var StreamUpdater = class {
  transport;
  throttleMs;
  now;
  logger;
  maxAnswerChars;
  maxReasoningChars;
  retryDelaysMs;
  state;
  messageId;
  started = false;
  closed = false;
  dirty = false;
  lastSentAt = 0;
  lastFlushOk = true;
  timer;
  queue = Promise.resolve();
  constructor(options) {
    this.transport = options.transport;
    this.state = { ...options.initialState };
    this.throttleMs = options.throttleMs ?? 400;
    this.now = options.now ?? Date.now;
    this.logger = options.logger;
    this.maxAnswerChars = options.maxAnswerChars;
    this.maxReasoningChars = options.maxReasoningChars;
    this.retryDelaysMs = options.retryDelaysMs ?? [500, 1e3, 2e3];
  }
  get cardMessageId() {
    return this.messageId;
  }
  /** Whether the most recent card patch (usually the terminal one) succeeded. */
  get lastFlushSucceeded() {
    return this.lastFlushOk;
  }
  async start(originalMessageId) {
    if (this.started && this.messageId !== void 0) return this.messageId;
    const card = buildTaskCard(this.state, {
      now: this.now(),
      ...this.maxAnswerChars === void 0 ? {} : { maxAnswerChars: this.maxAnswerChars },
      ...this.maxReasoningChars === void 0 ? {} : { maxReasoningChars: this.maxReasoningChars }
    });
    this.messageId = await this.transport.replyCard(originalMessageId, card);
    this.started = true;
    this.lastSentAt = this.now();
    return this.messageId;
  }
  update(patch) {
    if (this.closed) return;
    Object.assign(this.state, patch);
    this.dirty = true;
    this.schedule();
  }
  async complete(patch = {}) {
    if (this.closed) return;
    Object.assign(this.state, patch);
    if (terminalStatuses.has(this.state.status) && this.state.finishedAt === void 0) {
      this.state.finishedAt = this.now();
    }
    this.closed = true;
    if (this.timer !== void 0) {
      clearTimeout(this.timer);
      this.timer = void 0;
    }
    if (this.messageId === void 0) return;
    this.dirty = true;
    await this.queue;
    await this.flushInternal();
  }
  async flush() {
    await this.queue;
    await this.flushInternal();
  }
  schedule() {
    if (!this.started || this.closed || this.dirty === false || this.timer !== void 0) return;
    const delay = Math.max(0, this.throttleMs - (this.now() - this.lastSentAt));
    this.timer = setTimeout(() => {
      this.timer = void 0;
      this.queue = this.queue.then(() => this.flushInternal());
    }, delay);
  }
  async flushInternal() {
    if (!this.started || this.messageId === void 0 || !this.dirty) return;
    this.dirty = false;
    const now = this.now();
    const card = buildTaskCard(this.state, {
      now,
      ...this.maxAnswerChars === void 0 ? {} : { maxAnswerChars: this.maxAnswerChars },
      ...this.maxReasoningChars === void 0 ? {} : { maxReasoningChars: this.maxReasoningChars }
    });
    const sent = await this.patchWithRetry(this.messageId, card);
    this.lastFlushOk = sent;
    if (sent) this.lastSentAt = this.now();
    if (this.dirty && !this.closed) this.schedule();
  }
  async patchWithRetry(messageId, card) {
    let retry = 0;
    while (true) {
      try {
        await this.transport.patchCard(messageId, card);
        return true;
      } catch (error) {
        if (!isRateLimitError(error) || retry >= this.retryDelaysMs.length) {
          this.logger?.warn(`feishu-bridge: streaming card patch failed: ${errorMessage2(error)}`);
          return false;
        }
        const delay = this.retryDelaysMs[retry++];
        await new Promise((resolve3) => setTimeout(resolve3, delay));
      }
    }
  }
};
function isRateLimitError(error) {
  return /429|99991400|rate.?limit|too many requests/i.test(errorMessage2(error));
}

// src/router/commands.ts
function usage(message2) {
  return { kind: "error", message: `\u7528\u6CD5\uFF1A${message2}` };
}
function parseCommand(input) {
  const trimmed = input.trim();
  if (!trimmed.startsWith("/")) return { kind: "text", text: trimmed };
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (match === null) return { kind: "text", text: trimmed };
  const name2 = match[1].toLowerCase();
  const arg = (match[2] ?? "").trim();
  const passthrough = { kind: "text", text: trimmed };
  switch (name2) {
    case "new":
      return { kind: "command", command: arg.length === 0 ? { name: "new" } : { name: "new", cwd: arg } };
    case "stop":
      if (arg.length === 0) return { kind: "command", command: { name: "stop" } };
      return arg.toLowerCase() === "all" ? { kind: "command", command: { name: "stop", all: true } } : usage("/stop [all]");
    case "status":
      return arg.length === 0 ? { kind: "command", command: { name: "status" } } : usage("/status");
    case "diag":
      return arg.length === 0 ? { kind: "command", command: { name: "diag" } } : usage("/diag");
    case "sessions":
      if (arg.length === 0) return { kind: "command", command: { name: "sessions" } };
      return arg.toLowerCase() === "all" ? { kind: "command", command: { name: "sessions", all: true } } : usage("/sessions [all]");
    case "projects":
    case "ws":
      return arg.length === 0 ? { kind: "command", command: { name: "projects" } } : usage(`/${name2}`);
    case "tasks":
      return arg.length === 0 ? { kind: "command", command: { name: "tasks" } } : usage("/tasks");
    case "task":
      return arg.length === 0 || /\s/.test(arg) ? usage("/task <taskId>") : { kind: "command", command: { name: "task", taskId: arg } };
    case "help":
      return arg.length === 0 ? { kind: "command", command: { name: "help" } } : usage("/help");
    case "pair":
      return arg.length === 0 || /\s/.test(arg) ? usage("/pair <6\u4F4D\u914D\u5BF9\u7801>") : { kind: "command", command: { name: "pair", code: arg } };
    case "steer":
      return arg.length === 0 ? usage("/steer <\u5185\u5BB9>") : { kind: "command", command: { name: "steer", text: arg } };
    case "skills":
      return arg.length === 0 ? { kind: "command", command: { name: "skills" } } : usage("/skills");
    case "skill":
    case "s": {
      if (arg.length === 0) return usage("/skill <\u540D\u79F0> [\u8981\u6C42]");
      const normalized = /^(\S+)(?:\s+([\s\S]*))?$/.exec(arg);
      const skillName = normalized[1];
      const request = (normalized[2] ?? "").trim();
      return {
        kind: "command",
        command: { name: "skill", skillName, ...request.length === 0 ? {} : { request } }
      };
    }
    case "team": {
      if (arg.length === 0) return { kind: "command", command: { name: "team" } };
      const action = arg.toLowerCase();
      if (action === "on" || action === "off") {
        return { kind: "command", command: { name: "team", action } };
      }
      return usage("/team [on|off]");
    }
    case "use":
      return arg.length === 0 || /\s/.test(arg) ? usage("/use <sessionId>") : { kind: "command", command: { name: "use", sessionId: arg } };
    case "cwd":
      return arg.length === 0 ? usage("/cwd <\u76EE\u5F55>") : { kind: "command", command: { name: "cwd", cwd: arg } };
    case "model": {
      if (arg.length === 0) return { kind: "command", command: { name: "model" } };
      const slash = arg.indexOf("/");
      if (slash <= 0 || slash === arg.length - 1 || /\s/.test(arg)) return usage("/model [provider/model]");
      return {
        kind: "command",
        command: {
          name: "model",
          provider: arg.slice(0, slash),
          model: arg.slice(slash + 1)
        }
      };
    }
    default:
      return passthrough;
  }
}

// src/renderer/produced-files.ts
import { readFile, stat } from "fs/promises";
import { basename, extname, isAbsolute, normalize, resolve as resolve2 } from "path";
var WRITE_TOOL_NAMES = /* @__PURE__ */ new Set([
  "write",
  "edit",
  "apply_patch",
  "write_file",
  "edit_file",
  "create_file",
  "multi_edit",
  "replace_in_file",
  "str_replace_editor"
]);
var SHAREABLE_EXTENSIONS = /* @__PURE__ */ new Set([
  // images
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  // documents / office
  "md",
  "txt",
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "csv",
  "rtf",
  // web
  "html",
  "htm",
  "svg",
  // archives
  "zip"
]);
var IMAGE_EXTENSIONS = /* @__PURE__ */ new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp"]);
var EXCLUDED_SEGMENTS = /* @__PURE__ */ new Set([
  "node_modules",
  ".git",
  ".svn",
  ".hg",
  ".dsh-feishu-inbox",
  "coverage",
  ".venv",
  "venv",
  "__pycache__"
]);
var MAX_AUTO_SEND_FILES = 5;
var MAX_AUTO_SEND_FILE_BYTES = 10 * 1024 * 1024;
var MAX_AUTO_SEND_TOTAL_BYTES = 20 * 1024 * 1024;
function asRecord(value) {
  return typeof value === "object" && value !== null ? value : void 0;
}
function isAbsoluteLocalPath(value) {
  if (isAbsolute(value)) return true;
  return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\]+\\[^\\]+/.test(value);
}
function isShareableArtifact(filePath) {
  const segments = filePath.replace(/\\/g, "/").split("/").filter(Boolean);
  const name2 = segments[segments.length - 1] ?? "";
  if (segments.some((segment) => EXCLUDED_SEGMENTS.has(segment))) return false;
  if (name2.startsWith(".")) return false;
  const dot = name2.lastIndexOf(".");
  if (dot <= 0) return false;
  const extension = name2.slice(dot + 1).toLowerCase();
  return SHAREABLE_EXTENSIONS.has(extension);
}
function isImageArtifact(filePath) {
  const extension = extname(filePath).slice(1).toLowerCase();
  return IMAGE_EXTENSIONS.has(extension);
}
function extractPatchPaths(patch) {
  const paths = [];
  const pattern = /^\*\*\* (?:Add|Update) File: (.+)$|^\*\*\* Move to: (.+)$/gm;
  for (const match of patch.matchAll(pattern)) {
    const candidate = (match[1] ?? match[2])?.trim();
    if (candidate !== void 0 && candidate.length > 0) paths.push(candidate);
  }
  return paths;
}
function writeToolArguments(event, callTurns, turn) {
  if (event.type !== "tool/call" && event.type !== "tool/ptc-dispatch") return void 0;
  const data = asRecord(event.data);
  if (data === void 0 || typeof data.name !== "string") return void 0;
  if (!WRITE_TOOL_NAMES.has(data.name.toLowerCase())) return void 0;
  if (event.type === "tool/call") {
    if (typeof data.arguments !== "string") return void 0;
    if (turn !== void 0 && typeof data.turn === "number" && data.turn !== turn) return void 0;
    try {
      return asRecord(JSON.parse(data.arguments));
    } catch {
      return void 0;
    }
  }
  if (data.isError === true) return void 0;
  if (turn !== void 0) {
    const parentCallId = typeof data.parentCallId === "string" ? data.parentCallId : void 0;
    const parentTurn = parentCallId === void 0 ? void 0 : callTurns.get(parentCallId);
    if (parentTurn !== void 0 && parentTurn !== turn) return void 0;
  }
  if (typeof data.arguments === "string") {
    try {
      return asRecord(JSON.parse(data.arguments));
    } catch {
      return void 0;
    }
  }
  return asRecord(data.arguments);
}
function extractProducedFilePaths(events, options = {}) {
  const baseline = options.baselineSeq ?? -1;
  const turn = options.turn;
  const seen = /* @__PURE__ */ new Set();
  const result = [];
  const add = (value) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) return;
    seen.add(trimmed);
    if (isShareableArtifact(trimmed)) result.push(trimmed);
  };
  const callTurns = /* @__PURE__ */ new Map();
  for (const event of events) {
    if (event.type !== "tool/call") continue;
    const data = asRecord(event.data);
    if (data === void 0 || typeof data.callId !== "string" || typeof data.turn !== "number") continue;
    callTurns.set(data.callId, data.turn);
  }
  for (const event of events) {
    if (event.type !== "tool/call" && event.type !== "tool/ptc-dispatch") continue;
    if (typeof event.seq === "number" && event.seq <= baseline) continue;
    const args = writeToolArguments(event, callTurns, turn);
    if (args === void 0) continue;
    for (const key of ["file_path", "filePath", "path", "filename", "target_file"]) add(args[key]);
    if (typeof args.input === "string" && args.input.includes("*** ")) {
      for (const path of extractPatchPaths(args.input)) add(path);
    }
  }
  return result;
}
function extractReferencedArtifactPaths(text) {
  const result = [];
  const seen = /* @__PURE__ */ new Set();
  const add = (value) => {
    if (value.length === 0 || seen.has(value)) return;
    if (!isShareableArtifact(value)) return;
    seen.add(value);
    result.push(value);
  };
  const pattern = /(!?)\[([^\]]*)\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g;
  for (const match of text.matchAll(pattern)) {
    const isImage = match[1] === "!";
    let target = (match[3] ?? match[4] ?? "").trim();
    if (target.length === 0) continue;
    if (/^(?:https?:|data:|mailto:)/i.test(target)) continue;
    if (target.toLowerCase().startsWith("file://")) {
      try {
        target = decodeURIComponent(new URL(target).pathname).replace(/^\/([A-Za-z]:)/, "$1");
      } catch {
        continue;
      }
    }
    if (!isImage && !isAbsoluteLocalPath(target)) continue;
    add(target);
  }
  return result;
}
async function collectDeliverableFiles(candidates, cwd, options = {}) {
  const maxFiles = options.maxFiles ?? MAX_AUTO_SEND_FILES;
  const maxBytes = options.maxBytes ?? MAX_AUTO_SEND_FILE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? MAX_AUTO_SEND_TOTAL_BYTES;
  const files = [];
  const skipped = [];
  const seen = /* @__PURE__ */ new Set();
  let totalBytes = 0;
  for (const candidate of candidates) {
    const absolute = normalize(isAbsolute(candidate) ? candidate : resolve2(cwd, candidate));
    if (seen.has(absolute)) {
      skipped.push({ path: absolute, reason: "duplicate" });
      continue;
    }
    seen.add(absolute);
    if (!isShareableArtifact(absolute)) {
      skipped.push({ path: absolute, reason: "not-shareable" });
      continue;
    }
    if (files.length >= maxFiles) {
      skipped.push({ path: absolute, reason: "max-files" });
      continue;
    }
    try {
      const info = await stat(absolute);
      if (!info.isFile()) {
        skipped.push({ path: absolute, reason: "missing-or-not-file" });
        continue;
      }
      if (info.size === 0) {
        skipped.push({ path: absolute, reason: "empty" });
        continue;
      }
      if (info.size > maxBytes) {
        skipped.push({ path: absolute, reason: "too-large" });
        continue;
      }
      if (totalBytes + info.size > maxTotalBytes) {
        skipped.push({ path: absolute, reason: "total-limit" });
        continue;
      }
      const buffer = await readFile(absolute);
      files.push({
        path: absolute,
        fileName: basename(absolute),
        buffer,
        image: isImageArtifact(absolute)
      });
      totalBytes += info.size;
    } catch {
      skipped.push({ path: absolute, reason: "missing-or-not-file" });
    }
  }
  return { files, skipped };
}

// src/diagnostics.ts
import { createRequire } from "module";
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync } from "fs";
import { homedir } from "os";
import { dirname, join as join2 } from "path";
import { fileURLToPath } from "url";
var RecentLogBuffer = class {
  constructor(limit = 80, now = Date.now) {
    this.limit = limit;
    this.now = now;
  }
  items = [];
  push(level, message2) {
    const entry = { at: this.now(), level, message: message2.slice(0, 2e3) };
    this.items.push(entry);
    if (this.items.length > this.limit) this.items.splice(0, this.items.length - this.limit);
    return entry;
  }
  list() {
    return [...this.items];
  }
};
function captureLogger(logger, buffer, sink) {
  const record = (level, message2) => {
    const entry = buffer.push(level, message2);
    try {
      sink?.(entry);
    } catch {
    }
    logger[level](message2);
  };
  return {
    info: (message2) => record("info", message2),
    warn: (message2) => record("warn", message2),
    error: (message2) => record("error", message2)
  };
}
function defaultLogFilePath() {
  const home = process.env.DSH_HOME?.trim() || join2(homedir(), ".dsh");
  return join2(home, "dsh-feishu-link.log");
}
var DEFAULT_MAX_LOG_BYTES = 1048576;
var RotatingLogFile = class {
  path;
  maxBytes;
  constructor(path = defaultLogFilePath(), maxBytes = DEFAULT_MAX_LOG_BYTES) {
    this.path = path;
    this.maxBytes = maxBytes;
  }
  append(entry) {
    const line = `${new Date(entry.at).toISOString()} [${entry.level}] ${entry.message}
`;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      try {
        if (statSync(this.path).size + Buffer.byteLength(line) > this.maxBytes) {
          const backup = `${this.path}.1`;
          try {
            unlinkSync(backup);
          } catch {
          }
          renameSync(this.path, backup);
        }
      } catch {
      }
      appendFileSync(this.path, line, "utf8");
    } catch {
    }
  }
};
function readPluginVersion() {
  try {
    const file = fileURLToPath(new URL("../package.json", import.meta.url));
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return typeof parsed.version === "string" ? parsed.version : void 0;
  } catch {
    return void 0;
  }
}
function readDshVersion() {
  const candidates = [];
  const installDir = process.env.DSH_INSTALL_DIR?.trim();
  if (installDir !== void 0 && installDir.length > 0) candidates.push(join2(installDir, "package.json"));
  try {
    const required = createRequire(import.meta.url);
    const resolved = required.resolve("@deepseek-ai/dsh-storage-domain/package.json");
    candidates.push(join2(dirname(dirname(resolved)), "dsh", "package.json"));
    candidates.push(join2(dirname(resolved), "package.json"));
  } catch {
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(readFileSync(candidate, "utf8"));
      if (typeof parsed.version === "string" && parsed.version.length > 0) return parsed.version;
    } catch {
    }
  }
  return void 0;
}
function diagnosticReportPath() {
  const home = process.env.DSH_HOME?.trim() || join2(homedir(), ".dsh");
  return join2(home, "dsh-feishu-link-diag.json");
}
function clock(at) {
  if (at === void 0 || !Number.isFinite(at)) return "-";
  try {
    return new Date(at).toLocaleString();
  } catch {
    return String(at);
  }
}
function duration(ms) {
  if (ms === void 0 || !Number.isFinite(ms) || ms < 0) return "-";
  if (ms < 1e3) return `${Math.round(ms)}ms`;
  if (ms < 6e4) return `${(ms / 1e3).toFixed(1)}s`;
  return `${Math.floor(ms / 6e4)}m${Math.round(ms % 6e4 / 1e3)}s`;
}
function clip(text, max) {
  if (text === void 0) return "";
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}\u2026` : flat;
}
function formatDiagnosticReport(report) {
  const lines = [];
  lines.push("\u{1FA7A} dsh-feishu-link \u8BCA\u65AD");
  lines.push(`\u63D2\u4EF6\u7248\u672C\uFF1A${report.pluginVersion ?? "\u672A\u77E5"} \xB7 DSH\uFF1A${report.dshVersion ?? "\u672A\u77E5"} \xB7 Node ${report.nodeVersion}`);
  lines.push(`\u8FDE\u63A5\uFF1A${report.connectionState} \xB7 \u6D41\u5F0F\u5361\u7247\uFF1A${report.streaming === true ? "\u5F00\u542F" : report.streaming === false ? "\u5173\u95ED" : "\u672A\u77E5"} \xB7 Pin \u63A7\u5236\u53F0\uFF1A${report.pinConsole === false ? "\u5173\u95ED" : "\u5F00\u542F"}`);
  lines.push(`\u53D1\u9001\u8005\u6388\u6743\uFF1A${report.senderAllowed ? "\u901A\u8FC7" : "\u672A\u901A\u8FC7"}\uFF08\u914D\u5BF9\uFF1A${report.paired ? "\u662F" : "\u5426"}\uFF09`);
  const binding = report.binding;
  lines.push(`\u7ED1\u5B9A\uFF1A${binding?.sessionId ?? "\uFF08\u5C1A\u672A\u7ED1\u5B9A\u4F1A\u8BDD\uFF09"}`);
  if (report.session !== void 0) {
    lines.push(`\u4F1A\u8BDD\uFF1A${report.session.title ?? report.session.sessionId} \xB7 ${report.session.status ?? "\u672A\u77E5"} \xB7 \u6A21\u578B ${report.session.model ?? "\u672A\u9009\u62E9"}${report.session.found === false ? " \xB7 \u5217\u8868\u672A\u627E\u5230" : ""}`);
  }
  lines.push(`\u961F\u5217\uFF1A\u5F85\u5904\u7406 ${report.queue.pending}${report.queue.activeMessageId !== void 0 ? ` \xB7 \u8FD0\u884C\u4E2D ${report.queue.activeTaskId ?? report.queue.activeMessageId}` : ""}${report.queue.waitingApproval ? " \xB7 \u7B49\u5F85\u5BA1\u6279" : ""}`);
  if (report.recentTasks.length > 0) {
    lines.push("\u6700\u8FD1\u4EFB\u52A1\uFF1A");
    for (const task of report.recentTasks.slice(0, 5)) {
      const span = task.durationMs !== void 0 ? ` \xB7 ${duration(task.durationMs)}` : "";
      const detail = task.status === "done" || task.status === "failed" || task.status === "cancelled" ? task.status === "failed" ? clip(task.error, 90) : clip(task.summary, 90) : clip(task.prompt, 90);
      lines.push(`- ${task.taskId} ${task.status} \xB7 ${clock(task.createdAt)}${span}${detail.length > 0 ? ` \xB7 ${detail}` : ""}`);
    }
  } else {
    lines.push("\u6700\u8FD1\u4EFB\u52A1\uFF1A\u65E0\u8BB0\u5F55\uFF08\u8BE5\u804A\u5929\u6CA1\u6709\u6301\u4E45\u5316\u4EFB\u52A1\uFF09");
  }
  const logs = report.recentLogs.filter((entry) => entry.level !== "info").slice(-6);
  if (logs.length > 0) {
    lines.push("\u6700\u8FD1\u544A\u8B66\uFF1A");
    for (const entry of logs) lines.push(`- ${clock(entry.at)} [${entry.level}] ${clip(entry.message, 160)}`);
  }
  if (report.reportPath !== void 0) {
    lines.push("", `\u5B8C\u6574\u62A5\u544A\u5DF2\u4FDD\u5B58\uFF1A${report.reportPath}`);
    lines.push(`\u53EF\u628A\u8FD9\u53E5\u8BDD\u53D1\u7ED9\u684C\u9762\u7AEF DSH\uFF1A\u300C\u8BFB\u53D6 ${report.reportPath}\uFF0C\u5E2E\u6211\u5206\u6790 dsh-feishu-link \u7684\u95EE\u9898\u300D`);
  } else {
    lines.push("\uFF08\u672A\u80FD\u5199\u5165\u672C\u5730\u62A5\u544A\u6587\u4EF6\uFF09");
  }
  return lines.join("\n");
}

// src/router/session-router.ts
var silentLogger3 = { info() {
}, warn() {
}, error() {
} };
function errorMessage3(error) {
  return error instanceof Error ? error.message : String(error);
}
function samePath(a, b) {
  if (a === void 0 || b === void 0) return false;
  const left = a.replace(/\\/g, "/").replace(/\/+$/, "");
  const right = b.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}
var HELP_TEXT = [
  "dsh-feishu-link \u53EF\u7528\u6307\u4EE4\uFF1A",
  "/projects\uFF08/ws\uFF09\u2014 \u67E5\u770B DSH \u9879\u76EE\uFF1B\u70B9\u5361\u7247\u6309\u94AE\u5207\u6362\u9879\u76EE\u6216\u67E5\u770B\u9879\u76EE\u4F1A\u8BDD",
  "/new [\u76EE\u5F55] \u2014 \u65B0\u5EFA\u7A7A\u767D\u4F1A\u8BDD\uFF08\u53EF\u9009\u5DE5\u4F5C\u76EE\u5F55\uFF09",
  "/stop [all] \u2014 \u505C\u6B62\u5F53\u524D\u4EFB\u52A1\uFF1B\u52A0 all \u540C\u65F6\u6E05\u7A7A\u5C1A\u672A\u5F00\u59CB\u7684\u6392\u961F\u6D88\u606F",
  "/steer <\u5185\u5BB9> \u2014 \u5411\u8FD0\u884C\u4E2D\u7684\u4EFB\u52A1\u8FFD\u52A0\u5F15\u5BFC",
  "/status \u2014 \u67E5\u770B\u8FDE\u63A5\u3001\u5F53\u524D\u4F1A\u8BDD\u3001\u76EE\u5F55\u3001\u6A21\u578B\u4E0E\u8FD0\u884C\u72B6\u6001",
  "/diag \u2014 \u751F\u6210\u8BCA\u65AD\u62A5\u544A\uFF08\u56DE\u590D\u6458\u8981\u5E76\u5199\u5165 ~/.dsh/dsh-feishu-link-diag.json\uFF09",
  "/sessions [all] \u2014 \u5217\u51FA\u5F53\u524D\u9879\u76EE\u6216\u5168\u5C40\u6700\u8FD1\u4F1A\u8BDD\uFF08\u5361\u7247\u53EF\u76F4\u63A5\u5207\u6362\uFF09",
  "/tasks \u2014 \u5217\u51FA\u6700\u8FD1\u4EFB\u52A1",
  "/task <taskId> \u2014 \u67E5\u770B\u4EFB\u52A1\u8BE6\u60C5",
  "/use <sessionId> \u2014 \u5207\u6362\u5230\u6307\u5B9A\u4F1A\u8BDD",
  "/model [provider/model] \u2014 \u4E0D\u5E26\u53C2\u6570\u663E\u793A\u6A21\u578B\u9009\u62E9\u5361\u7247\uFF1B\u5E26\u53C2\u6570\u76F4\u63A5\u5207\u6362\u5F53\u524D\u4F1A\u8BDD\u6A21\u578B",
  "/cwd <\u76EE\u5F55> \u2014 \u5728\u5141\u8BB8\u7684\u76EE\u5F55\u5185\u5207\u6362\u5DE5\u4F5C\u76EE\u5F55\u5E76\u65B0\u5EFA\u4F1A\u8BDD",
  "/skills \u2014 \u5217\u51FA\u5F53\u524D\u9879\u76EE/\u4F1A\u8BDD\u53EF\u7528\u7684\u7528\u6237\u6280\u80FD",
  "/skill <\u540D\u79F0> [\u8981\u6C42] \u2014 \u663E\u5F0F\u52A0\u8F7D\u5E76\u4F7F\u7528\u6307\u5B9A\u6280\u80FD",
  "/team [on|off] \u2014 \u67E5\u770B\u6216\u5207\u6362\u5F53\u524D\u4F1A\u8BDD\u7684\u667A\u80FD\u4F53\u56E2\u961F\u534F\u4F5C\u6A21\u5F0F",
  "\u652F\u6301\u7684\u98DE\u4E66\u4E8B\u4EF6\uFF1Aim.message.receive_v1\uFF08\u5355\u804A\u6587\u672C\u3001\u56FE\u7247\u3001\u6587\u4EF6\u3001\u5BCC\u6587\u672C\uFF09\uFF1Bcard.action.trigger\uFF08\u5361\u7247\u6309\u94AE\u3001\u5BA1\u6279\u3001\u63D0\u95EE\u3001\u6280\u80FD\u9009\u62E9\u56DE\u8C03\uFF09\u3002\u7FA4\u804A\u4E0E\u673A\u5668\u4EBA\u6D88\u606F\u4E0D\u5904\u7406\u3002",
  "/help \u2014 \u663E\u793A\u672C\u5E2E\u52A9",
  "\u793A\u4F8B\uFF1A\u76F4\u63A5\u53D1\u6587\u5B57\u5F00\u59CB\u5BF9\u8BDD\uFF1B\u53D1\u56FE\u7247/\u6587\u4EF6\u4F1A\u4F5C\u4E3A\u9644\u4EF6\u4EA4\u7ED9 DSH\uFF1B\u5BA1\u6279\u5361\u7247\u70B9\u300C\u5141\u8BB8\u4E00\u6B21\u300D\u6216\u300C\u62D2\u7EDD\u300D\uFF1B/use <sessionId> \u53EF\u63A5\u7BA1\u684C\u9762\u7AEF\u7684\u4F1A\u8BDD\u3002"
].join("\n");
var BUSY_TEXT = "\u26A0\uFE0F \u5F53\u524D\u6709\u4EFB\u52A1\u6B63\u5728\u8FD0\u884C\u6216\u6392\u961F\uFF0C\u8BF7\u7B49\u5F85\u5B8C\u6210\uFF0C\u6216\u53D1\u9001 /stop \u505C\u6B62\u540E\u518D\u64CD\u4F5C\u3002";
var MAX_QUEUED_MESSAGES = 20;
var SESSION_OWNED_TEXT = "\u26A0\uFE0F \u8BE5\u4F1A\u8BDD\u6B63\u5728\u88AB\u53E6\u4E00\u4E2A\u804A\u5929\u5904\u7406\uFF0C\u8BF7\u7B49\u5F53\u524D\u4EFB\u52A1\u7ED3\u675F\u540E\u518D\u53D1\u9001\u3002";
var WELCOME_TEXT = [
  "\u{1F44B} \u4F60\u597D\uFF01\u6211\u662F dsh-feishu-link\uFF0C\u5DF2\u8FDE\u63A5\u5230\u4F60\u7684\u672C\u5730 DSH\u3002",
  "\u76F4\u63A5\u53D1\u9001\u6D88\u606F\u5373\u53EF\u5F00\u59CB\u5BF9\u8BDD\uFF1B\u53D1\u9001 /help \u67E5\u770B\u5168\u90E8\u6307\u4EE4\u4E0E\u652F\u6301\u7684\u98DE\u4E66\u4E8B\u4EF6\u3002",
  "\u5E38\u7528\uFF1A/projects \u5207\u6362\u9879\u76EE \xB7 /sessions \u5207\u6362\u4F1A\u8BDD \xB7 /new \u65B0\u5EFA\u4F1A\u8BDD \xB7 /skills \u67E5\u770B\u6280\u80FD \xB7 /team on \u5F00\u542F\u667A\u80FD\u4F53\u56E2\u961F\u3002"
].join("\n");
function isMutatingCommand(name2) {
  return name2 === "new" || name2 === "cwd" || name2 === "use" || name2 === "model" || name2 === "team";
}
var TASK_STATUS_LABELS = {
  queued: "\u6392\u961F\u4E2D",
  running: "\u8FD0\u884C\u4E2D",
  waiting_approval: "\u7B49\u5F85\u5BA1\u6279",
  done: "\u5DF2\u5B8C\u6210",
  failed: "\u5931\u8D25",
  cancelled: "\u5DF2\u4E2D\u65AD"
};
function durationText(task, now) {
  return `${(Math.max(0, (task.finishedAt ?? now) - task.createdAt) / 1e3).toFixed(1)}s`;
}
var SessionRouter = class {
  runtime;
  messaging;
  store;
  workspacePolicy;
  defaultCwd;
  logger;
  now;
  streaming;
  streamThrottleMs;
  taskManager;
  notifyThresholdMs;
  console;
  pairing;
  feishuTasks;
  questions;
  welcomeStore;
  autoSendFiles;
  diagnostics;
  welcomedChats = /* @__PURE__ */ new Set();
  waitingApprovalChats = /* @__PURE__ */ new Set();
  states = /* @__PURE__ */ new Map();
  pendingSkillByChat = /* @__PURE__ */ new Map();
  sessionOwners = /* @__PURE__ */ new Map();
  runningWatches = /* @__PURE__ */ new Map();
  shuttingDown = false;
  shutdownPromise;
  constructor(options) {
    this.runtime = options.runtime;
    this.messaging = options.messaging;
    this.store = options.store;
    this.workspacePolicy = options.workspacePolicy;
    this.defaultCwd = options.defaultCwd;
    this.logger = options.logger ?? silentLogger3;
    this.now = options.now ?? Date.now;
    this.streaming = options.streaming ?? false;
    this.streamThrottleMs = options.streamThrottleMs ?? 400;
    this.taskManager = options.taskManager;
    this.notifyThresholdMs = options.notifyThresholdMs ?? 3e4;
    this.console = options.console;
    this.pairing = options.pairing;
    this.feishuTasks = options.feishuTasks;
    this.questions = options.questions;
    this.welcomeStore = options.welcomeStore;
    this.autoSendFiles = options.autoSendFiles ?? true;
    this.diagnostics = options.diagnostics;
  }
  requestConsoleUpdate(chatId) {
    try {
      this.console?.requestUpdate(chatId);
    } catch (error) {
      this.logger.warn(`feishu-bridge: console update request failed: ${errorMessage3(error)}`);
    }
  }
  /** Send a short hello once per chat after the first successful binding. */
  async sendWelcomeOnce(chatId) {
    if (this.messaging.sendTextToChat === void 0) return;
    try {
      if (this.welcomeStore?.has(chatId) === true || this.welcomedChats.has(chatId)) return;
      await this.messaging.sendTextToChat(chatId, WELCOME_TEXT);
      this.welcomedChats.add(chatId);
      await this.welcomeStore?.mark(chatId);
    } catch (error) {
      this.logger.warn(`feishu-bridge: welcome message failed: ${errorMessage3(error)}`);
    }
  }
  /** Stop the passive running-session sync for this chat without cancelling the DSH turn. */
  stopRunningWatch(chatId, note) {
    const handle = this.runningWatches.get(chatId);
    if (handle === void 0) return;
    handle.stop(note);
  }
  watchRunningSession(chatId, sessionId) {
    if (this.shuttingDown || this.runtime.observeRunning === void 0) return;
    void this.startRunningWatch(chatId, sessionId).catch((error) => {
      this.logger.warn(`feishu-bridge: failed to follow running session: ${errorMessage3(error)}`);
    });
  }
  /**
   * After a switch: if the newly bound session is already running (typically a
   * Desktop-started turn), follow that turn and stream its progress into a
   * read-only feedback card. The watch is passive and never submits a prompt.
   */
  async startRunningWatch(chatId, sessionId) {
    if (this.runtime.observeRunning === void 0) return;
    let agent = this.runtime.getLiveAgent(sessionId);
    if (agent === void 0) {
      try {
        agent = await this.runtime.resumeAgent(sessionId);
      } catch {
        return;
      }
    }
    if (this.shuttingDown || agent.status !== "running") return;
    if (this.store.get(chatId)?.sessionId !== sessionId) return;
    let updater;
    let latest;
    const watch = this.runtime.observeRunning(agent, {
      onUpdate: (snapshot) => {
        latest = snapshot;
        updater?.update(snapshot);
      }
    });
    if (watch === void 0) return;
    latest = watch.initial;
    const handle = {
      sessionId,
      agent,
      stopped: false,
      stop: (note) => {
        if (handle.stopped) return;
        handle.stopped = true;
        watch.stop();
        if (this.runningWatches.get(chatId) === handle) this.runningWatches.delete(chatId);
        if (updater !== void 0) {
          void updater.complete({
            status: "cancelled",
            answer: note ?? "\u5DF2\u505C\u6B62\u540C\u6B65\u8BE5\u4F1A\u8BDD\u7684\u8FD0\u884C\u8FDB\u5EA6\u3002",
            notice: "\u4EC5\u505C\u6B62\u98DE\u4E66\u8FDB\u5EA6\u540C\u6B65\uFF0CDSH \u4EFB\u52A1\u672A\u88AB\u4E2D\u65AD\u3002"
          }).catch((error) => {
            this.logger.warn(`feishu-bridge: running watch card close failed: ${errorMessage3(error)}`);
          });
        }
      }
    };
    const initial = latest ?? watch.initial;
    if (this.streaming && this.messaging.patchCard !== void 0 && this.messaging.sendCardToChat !== void 0) {
      const sendCard = this.messaging.sendCardToChat.bind(this.messaging);
      const patchCard = this.messaging.patchCard.bind(this.messaging);
      try {
        updater = new StreamUpdater({
          transport: {
            replyCard: async (_anchor, card) => {
              const id = await sendCard(chatId, card);
              if (typeof id !== "string" || id.length === 0) {
                throw new Error("sendCardToChat returned no card message id");
              }
              return id;
            },
            patchCard
          },
          throttleMs: this.streamThrottleMs,
          logger: this.logger,
          initialState: {
            chatId,
            sessionId,
            status: "running",
            startedAt: watch.startedAt ?? this.now(),
            answer: initial.answer,
            reasoning: initial.reasoning,
            tools: [...initial.tools],
            ...initial.todos === void 0 ? {} : { todos: [...initial.todos] },
            notice: "\u6B63\u5728\u540C\u6B65\u6B64\u4F1A\u8BDD\u5728 DSH \u4E2D\u8FD0\u884C\u4E2D\u7684\u4EFB\u52A1"
          }
        });
        await updater.start("");
        if (latest !== void 0) updater.update(latest);
      } catch (error) {
        this.logger.warn(`feishu-bridge: failed to start running-session card: ${errorMessage3(error)}`);
        updater = void 0;
      }
    }
    if (this.shuttingDown || this.store.get(chatId)?.sessionId !== sessionId) {
      watch.stop();
      if (updater !== void 0) {
        await updater.complete({ status: "cancelled", answer: "\u5DF2\u505C\u6B62\u540C\u6B65\u8BE5\u4F1A\u8BDD\u7684\u8FD0\u884C\u8FDB\u5EA6\u3002" });
      }
      return;
    }
    this.runningWatches.set(chatId, handle);
    const outcome = await watch.done;
    if (handle.stopped) return;
    handle.stopped = true;
    if (this.runningWatches.get(chatId) === handle) this.runningWatches.delete(chatId);
    let status = "completed";
    let answer;
    switch (outcome.kind) {
      case "completed":
        status = "completed";
        answer = outcome.text;
        break;
      case "empty":
        status = "completed";
        answer = "Agent \u5B8C\u6210\u4E86\u672C\u8F6E\uFF0C\u4F46\u6CA1\u6709\u8FD4\u56DE\u6587\u672C\u5185\u5BB9\u3002";
        break;
      case "cancelled":
        status = "cancelled";
        answer = "\u23F9 \u4EFB\u52A1\u5DF2\u4E2D\u65AD\u3002";
        break;
      case "failed":
        status = "failed";
        answer = `\u274C Agent \u6267\u884C\u5931\u8D25\uFF1A${outcome.message}`;
        break;
    }
    try {
      if (updater !== void 0) await updater.complete({ status, answer });
      else if (this.messaging.sendTextToChat !== void 0) {
        await this.messaging.sendTextToChat(chatId, answer);
      }
    } catch (error) {
      this.logger.warn(`feishu-bridge: running-session feedback send failed: ${errorMessage3(error)}`);
    }
  }
  /** Called by the approval audit hook when an approval is asked/decided for a chat. */
  setWaitingApproval(chatId, waiting) {
    if (waiting) this.waitingApprovalChats.add(chatId);
    else this.waitingApprovalChats.delete(chatId);
    this.requestConsoleUpdate(chatId);
  }
  /** Snapshot for the persistent DSH console card (read-only, never creates a session). */
  async getConsoleSnapshot(chatId) {
    const binding = this.store.get(chatId);
    const state = this.states.get(chatId);
    let workspaces = [];
    try {
      workspaces = await this.runtime.listWorkspaces?.() ?? [];
    } catch {
    }
    let sessions = [];
    try {
      if (binding?.sessionId !== void 0) sessions = await this.runtime.listSessions();
    } catch {
    }
    const cwd = binding?.cwd ?? await this.comparableDefaultCwd();
    const workspace = binding?.workspaceId === void 0 ? workspaces.find((item) => samePath(item.path, cwd)) : workspaces.find((item) => item.id === binding.workspaceId);
    const session = binding?.sessionId === void 0 ? void 0 : sessions.find((item) => item.sessionId === binding.sessionId);
    const live = binding?.sessionId === void 0 ? void 0 : this.runtime.getLiveAgent(binding.sessionId);
    const running = state?.active !== void 0 || live?.status === "running" || session?.running === true;
    const waitingApproval = this.waitingApprovalChats.has(chatId);
    const model = live?.model.current();
    const connectionState = this.messaging.connectionState();
    const consoleState = connectionState !== "connected" && connectionState !== "starting" ? "disconnected" : waitingApproval ? "waiting_approval" : running ? "running" : "idle";
    return {
      chatId,
      ...binding?.workspaceId === void 0 ? {} : { workspaceId: binding.workspaceId },
      ...workspace === void 0 ? {} : { projectTitle: workspace.title },
      cwd,
      ...binding?.sessionId === void 0 ? {} : { sessionId: binding.sessionId },
      ...session?.title === void 0 ? {} : { sessionTitle: session.title },
      ...model === void 0 ? {} : { modelLabel: `${model.provider}/${model.model}` },
      state: consoleState,
      connectionState,
      ...binding?.consoleMessageId === void 0 ? {} : { consoleMessageId: binding.consoleMessageId }
    };
  }
  /**
   * Fast entry point. Ordinary text is queued and returns immediately;
   * commands are executed in arrival order without waiting behind the queue.
   */
  async handleMessage(message2) {
    if (this.shuttingDown) return;
    if (this.questions?.hasPendingText(message2.chatId) === true) {
      try {
        if (await this.questions.answerText(message2.chatId, message2.text)) return;
      } catch (error) {
        this.logger.warn(`feishu-bridge: question answer capture failed: ${errorMessage3(error)}`);
      }
    }
    const pendingSkill = this.pendingSkillByChat.get(message2.chatId);
    if (pendingSkill !== void 0) {
      const trimmedInput = message2.text.trim();
      if (/^\/cancel(?:\s|$)/i.test(trimmedInput)) {
        this.pendingSkillByChat.delete(message2.chatId);
        await this.reply(message2.messageId, "\u5DF2\u53D6\u6D88\u6280\u80FD\u9009\u62E9\u3002");
        return;
      }
      const pendingParsed = parseCommand(message2.text);
      if (pendingParsed.kind === "text") {
        this.pendingSkillByChat.delete(message2.chatId);
        await this.handleSkillInvoke(message2, pendingSkill, trimmedInput);
        return;
      }
      this.pendingSkillByChat.delete(message2.chatId);
    }
    const parsed = parseCommand(message2.text);
    if (parsed.kind === "text") {
      this.enqueue(message2, parsed.text);
      return;
    }
    if (parsed.kind === "error") {
      await this.reply(message2.messageId, `\u274C ${parsed.message}`);
      return;
    }
    if (parsed.command.name === "skill") {
      await this.handleSkillInvoke(message2, parsed.command.skillName, parsed.command.request);
      return;
    }
    if (isMutatingCommand(parsed.command.name)) {
      if (this.busy(message2.chatId)) {
        await this.reply(message2.messageId, BUSY_TEXT);
        return;
      }
      await this.enqueueCommand(message2.chatId, () => this.handleCommand(message2, parsed.command));
      return;
    }
    await this.handleCommand(message2, parsed.command);
  }
  /**
   * Stop accepting input, cancel active bridge turns, discard queued text and
   * wait until every queued operation has settled. Idempotent.
   */
  shutdown() {
    if (this.shutdownPromise !== void 0) return this.shutdownPromise;
    this.shuttingDown = true;
    for (const chatId of [...this.runningWatches.keys()]) {
      this.stopRunningWatch(chatId, "\u63D2\u4EF6\u6B63\u5728\u5378\u8F7D\uFF0C\u5DF2\u505C\u6B62\u540C\u6B65\u8BE5\u4F1A\u8BDD\u7684\u8FD0\u884C\u8FDB\u5EA6\u3002");
    }
    const states = [...this.states.entries()];
    for (const [, state] of states) {
      if (state.active !== void 0) state.active.cancelled = true;
    }
    this.shutdownPromise = (async () => {
      for (const [, state] of states) {
        const agent = state.active?.agent;
        if (agent === void 0) continue;
        try {
          await this.runtime.cancel(agent);
        } catch (error) {
          this.logger.warn(`feishu-bridge: shutdown cancel failed: ${errorMessage3(error)}`);
        }
      }
      await Promise.all(states.map(([chatId]) => this.whenIdle(chatId)));
    })();
    return this.shutdownPromise;
  }
  /** Card button: stop the bridge-owned active turn for this chat. */
  async handleCardStop(chatId) {
    const active = this.states.get(chatId)?.active;
    if (active === void 0) {
      const watch = this.runningWatches.get(chatId);
      if (watch === void 0) return false;
      try {
        await this.runtime.cancel(watch.agent);
        return true;
      } catch (error) {
        this.logger.warn(`feishu-bridge: card stop (watched session) failed: ${errorMessage3(error)}`);
        return false;
      }
    }
    active.cancelled = true;
    if (active.agent === void 0) return true;
    try {
      await this.runtime.cancel(active.agent);
      return true;
    } catch (error) {
      active.cancelled = false;
      this.logger.warn(`feishu-bridge: card stop failed: ${errorMessage3(error)}`);
      return false;
    }
  }
  /** Card button: create a fresh default-cwd session when this chat is idle. */
  async handleCardNew(chatId, target = {}) {
    if (this.shuttingDown) return { ok: false, message: "\u63D2\u4EF6\u6B63\u5728\u5378\u8F7D\uFF0C\u6682\u65F6\u4E0D\u80FD\u65B0\u5EFA\u4F1A\u8BDD\u3002" };
    if (this.busy(chatId)) return { ok: false, message: BUSY_TEXT };
    let result = { ok: false, message: "\u65B0\u5EFA\u4F1A\u8BDD\u672A\u5B8C\u6210\u3002" };
    await this.enqueueCommand(chatId, async () => {
      try {
        const binding = this.store.get(chatId);
        const cwdInput = target.cwd ?? (target.workspaceId !== void 0 && binding !== void 0 ? binding.cwd : this.defaultCwd);
        const workspaceId = target.workspaceId ?? (target.cwd === void 0 ? binding?.workspaceId : void 0);
        const created = await this.createBoundAgent(chatId, cwdInput, {
          ...workspaceId === void 0 ? {} : { workspaceId }
        });
        result = {
          ok: true,
          message: `\u2705 \u5DF2\u65B0\u5EFA\u4F1A\u8BDD
Session: ${created.agent.id}
\u5DE5\u4F5C\u76EE\u5F55: ${created.cwd}`
        };
      } catch (error) {
        result = { ok: false, message: `\u274C \u65B0\u5EFA\u4F1A\u8BDD\u5931\u8D25\uFF1A${errorMessage3(error)}` };
      }
    });
    return result;
  }
  /** Resolve after all currently queued work for one chat has settled. */
  async whenIdle(chatId) {
    const state = this.states.get(chatId);
    if (state === void 0) return;
    while (true) {
      const tail = state.tail;
      await tail;
      if (state.tail === tail) return;
    }
  }
  stateFor(chatId) {
    let state = this.states.get(chatId);
    if (state === void 0) {
      state = { tail: Promise.resolve(), pending: 0, epoch: 0 };
      this.states.set(chatId, state);
    }
    return state;
  }
  enqueue(message2, text) {
    const state = this.stateFor(message2.chatId);
    const queued = Math.max(0, state.pending - (state.active === void 0 ? 0 : 1));
    if (queued >= MAX_QUEUED_MESSAGES) {
      void this.reply(
        message2.messageId,
        `\u26A0\uFE0F \u6392\u961F\u5DF2\u6EE1\uFF08\u6700\u591A ${MAX_QUEUED_MESSAGES} \u6761\u672A\u5F00\u59CB\u7684\u6D88\u606F\uFF09\u3002\u8BF7\u7B49\u5F85\u5B8C\u6210\uFF0C\u6216\u53D1\u9001 /stop all \u505C\u6B62\u4EFB\u52A1\u5E76\u6E05\u7A7A\u961F\u5217\u3002`
      );
      return;
    }
    state.pending++;
    const epoch = state.epoch;
    const run = async () => {
      if (epoch !== state.epoch) {
        state.pending = Math.max(0, state.pending - 1);
        return;
      }
      await this.processText(message2, text, state);
    };
    const task = state.tail.then(run, run);
    state.tail = task.catch((error) => {
      this.logger.error(`feishu-bridge: queued message failed: ${errorMessage3(error)}`);
    });
  }
  enqueueCommand(chatId, run) {
    const state = this.stateFor(chatId);
    state.pending++;
    const execute = async () => {
      try {
        if (this.shuttingDown) return;
        await run();
      } finally {
        state.pending = Math.max(0, state.pending - 1);
      }
    };
    const task = state.tail.then(execute, execute);
    state.tail = task.catch((error) => {
      this.logger.error(`feishu-bridge: queued command failed: ${errorMessage3(error)}`);
    });
    return task;
  }
  async processText(message2, text, state) {
    const task = { messageId: message2.messageId, cancelled: false };
    state.active = task;
    this.requestConsoleUpdate(message2.chatId);
    try {
      if (this.shuttingDown) return;
      await this.reactBestEffort(message2.messageId);
      if (task.cancelled || this.shuttingDown) return;
      const binding = this.store.get(message2.chatId);
      let agent;
      let cwd;
      if (binding === void 0) {
        try {
          const created = await this.createBoundAgent(message2.chatId, this.defaultCwd);
          agent = created.agent;
          cwd = created.cwd;
        } catch (error) {
          if (task.cancelled || this.shuttingDown) return;
          await this.reply(message2.messageId, `\u274C \u65E0\u6CD5\u521B\u5EFA\u4F1A\u8BDD\uFF1A${errorMessage3(error)}`);
          return;
        }
      } else if (binding.sessionId === void 0) {
        try {
          const created = await this.createBoundAgent(message2.chatId, binding.cwd, {
            ...binding.workspaceId === void 0 ? {} : { workspaceId: binding.workspaceId }
          });
          agent = created.agent;
          cwd = created.cwd;
        } catch (error) {
          if (task.cancelled || this.shuttingDown) return;
          await this.reply(message2.messageId, `\u274C \u65E0\u6CD5\u5728\u5F53\u524D\u9879\u76EE\u521B\u5EFA\u4F1A\u8BDD\uFF1A${errorMessage3(error)}`);
          return;
        }
      } else {
        cwd = binding.cwd;
        try {
          agent = await this.runtime.resumeAgent(binding.sessionId);
        } catch (error) {
          if (task.cancelled || this.shuttingDown) return;
          await this.reply(
            message2.messageId,
            `\u274C \u65E0\u6CD5\u6062\u590D\u4F1A\u8BDD ${binding.sessionId}\uFF1A${errorMessage3(error)}
\u53EF\u53D1\u9001 /new \u521B\u5EFA\u65B0\u4F1A\u8BDD\u3002`
          );
          return;
        }
      }
      if (task.cancelled || this.shuttingDown) return;
      const owner = this.sessionOwners.get(agent.id);
      if (owner !== void 0 && owner !== message2.chatId) {
        await this.reply(message2.messageId, SESSION_OWNED_TEXT);
        return;
      }
      this.sessionOwners.set(agent.id, message2.chatId);
      task.agent = agent;
      task.sessionId = agent.id;
      if (binding !== void 0 && binding.workspaceId === void 0) {
        try {
          const workspaceId = await this.runtime.attachSessionToWorkspace?.(agent.id, cwd);
          if (workspaceId !== void 0) {
            await this.store.put(message2.chatId, { ...binding, workspaceId, updatedAt: this.now() });
          }
        } catch {
        }
      }
      this.runtime.setApprovalBinding?.(message2.chatId, agent.id);
      if (this.taskManager !== void 0) {
        try {
          const record = await this.taskManager.create({
            chatId: message2.chatId,
            sessionId: agent.id,
            prompt: text,
            messageId: message2.messageId
          });
          task.taskId = record.taskId;
          task.taskCreatedAt = record.createdAt;
        } catch (error) {
          this.logger.warn(`feishu-bridge: task tracking create failed: ${errorMessage3(error)}`);
        }
      }
      let promptText = text;
      const taskGuid = this.feishuTasks?.isEnabled === true ? extractFeishuTaskGuid(text) : void 0;
      if (taskGuid !== void 0 && this.feishuTasks !== void 0) {
        const loaded = await this.feishuTasks.loadUserTask(taskGuid);
        if (!loaded.ok) {
          if (!task.cancelled && !this.shuttingDown) {
            await this.reply(message2.messageId, `\u274C ${loaded.message}`);
          }
          await this.finalizeTrackedTask(task, task.cancelled || this.shuttingDown ? "cancelled" : "failed", {
            summary: loaded.message
          });
          return;
        }
        const savedTaskAttachments = [];
        for (const attachment of loaded.attachments) {
          try {
            const fileName = sanitizeFileName(attachment.name, "task-attachment");
            const destination = await prepareAttachmentDestination(cwd, message2.messageId, fileName);
            await writeFile2(destination, attachment.buffer);
            savedTaskAttachments.push({ kind: "file", fileName, path: destination });
          } catch (error) {
            this.logger.warn(`feishu-bridge: failed to save Feishu task attachment: ${errorMessage3(error)}`);
          }
        }
        const messageText = text.trim();
        const userNote = messageText.length > 0 && !/^https?:\/\/\S+$/.test(messageText) ? messageText : "";
        const taskText = [
          `[\u98DE\u4E66\u4EFB\u52A1] ${loaded.title}`,
          loaded.description.length > 0 ? loaded.description : void 0,
          userNote.length > 0 ? `\u7528\u6237\u9644\u8A00\uFF1A${userNote}` : void 0
        ].filter((line) => line !== void 0).join("\n\n");
        promptText = savedTaskAttachments.length > 0 ? buildAttachmentPrompt(taskText, savedTaskAttachments) : taskText;
        if (task.taskId !== void 0 && !task.cancelled && !this.shuttingDown) {
          const latestBinding = this.store.get(message2.chatId);
          let projectTitle = latestBinding?.workspaceId;
          try {
            const workspace = (await this.runtime.listWorkspaces?.() ?? []).find((item) => item.id === latestBinding?.workspaceId);
            projectTitle = workspace?.title ?? latestBinding?.cwd ?? projectTitle;
          } catch {
          }
          await this.feishuTasks.attachUserTask({
            taskId: task.taskId,
            guid: taskGuid,
            title: loaded.title,
            sessionId: agent.id,
            ...projectTitle === void 0 ? {} : { projectTitle }
          });
        }
      } else if ((message2.attachments?.length ?? 0) > 0 && this.messaging.downloadMedia !== void 0) {
        const saved = [];
        for (const attachment of message2.attachments ?? []) {
          const originalName = attachment.fileName ?? attachment.fileKey;
          const fileName = sanitizeFileName(originalName, attachment.kind === "image" ? "image.png" : "attachment");
          try {
            const destination = await prepareAttachmentDestination(cwd, message2.messageId, fileName);
            await this.messaging.downloadMedia(message2.messageId, attachment, destination);
            saved.push({ kind: attachment.kind, fileName, path: destination });
          } catch (error) {
            if (!task.cancelled && !this.shuttingDown) {
              await this.reply(message2.messageId, `\u274C \u9644\u4EF6\u4E0B\u8F7D\u5931\u8D25\uFF1A${errorMessage3(error)}`);
            }
            return;
          }
        }
        if (task.cancelled || this.shuttingDown) {
          await this.finalizeTrackedTask(task, "cancelled");
          return;
        }
        promptText = buildAttachmentPrompt(text, saved);
      }
      let updater;
      if (this.streaming && this.messaging.replyCard !== void 0 && this.messaging.patchCard !== void 0) {
        const replyCard = this.messaging.replyCard.bind(this.messaging);
        const patchCard = this.messaging.patchCard.bind(this.messaging);
        try {
          updater = new StreamUpdater({
            transport: { replyCard, patchCard },
            throttleMs: this.streamThrottleMs,
            logger: this.logger,
            initialState: {
              chatId: message2.chatId,
              status: "running",
              startedAt: this.now(),
              answer: "",
              reasoning: "",
              tools: []
            }
          });
          await updater.start(message2.messageId);
        } catch (error) {
          this.logger.warn(`feishu-bridge: failed to start streaming card; using text reply: ${errorMessage3(error)}`);
          updater = void 0;
        }
      }
      if (task.cancelled || this.shuttingDown) {
        if (updater !== void 0) await updater.complete({ status: "cancelled" });
        await this.finalizeTrackedTask(task, "cancelled");
        return;
      }
      let outcome;
      try {
        let feishuSyncStarted = false;
        const observer = updater === void 0 && this.feishuTasks === void 0 ? void 0 : {
          onUpdate: (snapshot) => {
            updater?.update(snapshot);
            if (!feishuSyncStarted && this.feishuTasks !== void 0 && task.taskId !== void 0) {
              void this.feishuTasks.observe({
                taskId: task.taskId,
                chatId: message2.chatId,
                sessionId: agent.id,
                prompt: text,
                tools: snapshot.tools,
                assigneeOpenId: message2.senderOpenId
              }).then((synced) => {
                if (synced) feishuSyncStarted = true;
              }).catch((error) => {
                this.logger.warn(`feishu-bridge: Feishu task sync failed: ${errorMessage3(error)}`);
              });
            }
          }
        };
        outcome = await this.runtime.prompt(agent, promptText, {
          chatId: message2.chatId,
          messageId: message2.messageId
        }, observer);
      } catch (error) {
        outcome = { kind: "failed", message: errorMessage3(error) };
      }
      if (task.cancelled || this.shuttingDown) {
        if (updater !== void 0) await updater.complete({ status: "cancelled" });
        await this.finalizeTrackedTask(task, "cancelled");
        return;
      }
      if (updater !== void 0) {
        let status;
        let answerText;
        let trackedStatus = "done";
        let trackedError;
        switch (outcome.kind) {
          case "completed":
            status = "completed";
            answerText = outcome.text;
            trackedStatus = "done";
            break;
          case "empty":
            status = "completed";
            answerText = "Agent \u5B8C\u6210\u4E86\u672C\u8F6E\uFF0C\u4F46\u6CA1\u6709\u8FD4\u56DE\u6587\u672C\u5185\u5BB9\u3002";
            trackedStatus = "done";
            break;
          case "cancelled":
            status = "cancelled";
            answerText = "\u23F9 \u4EFB\u52A1\u5DF2\u4E2D\u65AD\u3002";
            trackedStatus = "cancelled";
            break;
          case "failed":
            status = "failed";
            answerText = `\u274C Agent \u6267\u884C\u5931\u8D25\uFF1A${outcome.message}`;
            trackedStatus = "failed";
            trackedError = outcome.message;
            break;
        }
        const sendLongFile = outcome.kind === "completed" && outcome.text.length > MAX_CARD_ANSWER_CHARS && this.messaging.sendFile !== void 0;
        await updater.complete({
          status,
          answer: answerText,
          ...sendLongFile ? { notice: "\u5B8C\u6574\u56DE\u7B54\u5DF2\u4F5C\u4E3A\u6587\u4EF6\u53D1\u9001\u3002" } : {}
        });
        if (!updater.lastFlushSucceeded) {
          this.logger.warn("feishu-bridge: final card update failed; sending the answer as plain text");
          await this.reply(message2.messageId, sanitizeCardMarkdown(answerText));
        }
        await this.finalizeTrackedTask(task, trackedStatus, {
          summary: answerText,
          ...trackedError === void 0 ? {} : { error: trackedError },
          // The streaming card in this chat already shows the final result;
          // skip the separate "任务完成" card to avoid a double notification.
          notify: false
        });
        if (sendLongFile && outcome.kind === "completed") {
          let output;
          try {
            output = await writeLongOutputFile(outcome.text);
            await this.messaging.sendFile(message2.messageId, output.buffer, output.fileName);
          } catch (error) {
            this.logger.error(`feishu-bridge: long answer file upload failed: ${errorMessage3(error)}`);
          } finally {
            if (output !== void 0) await rm(output.path, { force: true }).catch(() => {
            });
          }
        }
        if (outcome.kind === "completed" || outcome.kind === "empty") {
          await this.sendProducedFiles(message2, cwd, this.collectProducedCandidates(outcome));
        }
        return;
      }
      switch (outcome.kind) {
        case "completed":
          await this.reply(message2.messageId, outcome.text);
          await this.finalizeTrackedTask(task, "done", { summary: outcome.text });
          break;
        case "empty":
          await this.reply(message2.messageId, "Agent \u5B8C\u6210\u4E86\u672C\u8F6E\uFF0C\u4F46\u6CA1\u6709\u8FD4\u56DE\u6587\u672C\u5185\u5BB9\u3002");
          await this.finalizeTrackedTask(task, "done", { summary: "Agent \u5B8C\u6210\u4E86\u672C\u8F6E\uFF0C\u4F46\u6CA1\u6709\u8FD4\u56DE\u6587\u672C\u5185\u5BB9\u3002" });
          break;
        case "cancelled":
          await this.reply(message2.messageId, "\u23F9 \u4EFB\u52A1\u5DF2\u4E2D\u65AD\u3002");
          await this.finalizeTrackedTask(task, "cancelled", { summary: "\u4EFB\u52A1\u5DF2\u4E2D\u65AD\u3002" });
          break;
        case "failed":
          await this.reply(message2.messageId, `\u274C Agent \u6267\u884C\u5931\u8D25\uFF1A${outcome.message}`);
          await this.finalizeTrackedTask(task, "failed", { summary: `Agent \u6267\u884C\u5931\u8D25\uFF1A${outcome.message}`, error: outcome.message });
          break;
      }
      if (outcome.kind === "completed" || outcome.kind === "empty") {
        await this.sendProducedFiles(message2, cwd, this.collectProducedCandidates(outcome));
      }
    } catch (error) {
      this.logger.error(`feishu-bridge: failed to process message: ${errorMessage3(error)}`);
      await this.finalizeTrackedTask(task, task.cancelled || this.shuttingDown ? "cancelled" : "failed", {
        error: errorMessage3(error)
      });
      if (!task.cancelled && !this.shuttingDown) {
        await this.reply(message2.messageId, `\u274C \u5904\u7406\u6D88\u606F\u5931\u8D25\uFF1A${errorMessage3(error)}`);
      }
    } finally {
      if (task.sessionId !== void 0 && this.sessionOwners.get(task.sessionId) === message2.chatId) {
        this.sessionOwners.delete(task.sessionId);
      }
      if (state.active === task) state.active = void 0;
      this.requestConsoleUpdate(message2.chatId);
      state.pending = Math.max(0, state.pending - 1);
      if (task.taskId !== void 0 && task.taskFinalized !== true) {
        await this.finalizeTrackedTask(task, task.cancelled || this.shuttingDown ? "cancelled" : "failed");
      }
    }
  }
  async registeredRoots() {
    try {
      return (await this.runtime.listWorkspaces?.() ?? []).map((workspace) => workspace.path);
    } catch {
      return [];
    }
  }
  async resolveAllowedPath(input) {
    return await this.workspacePolicy.resolve(input, await this.registeredRoots());
  }
  async comparableDefaultCwd() {
    try {
      return await this.resolveAllowedPath(this.defaultCwd);
    } catch {
      return this.defaultCwd;
    }
  }
  async findWorkspace(cwd) {
    const workspaces = await this.runtime.listWorkspaces?.() ?? [];
    return workspaces.find((workspace) => samePath(workspace.path, cwd)) ?? await this.runtime.ensureWorkspace?.(cwd);
  }
  async createBoundAgent(chatId, cwdInput, options = {}) {
    const cwd = await this.resolveAllowedPath(cwdInput);
    const workspaces = await this.runtime.listWorkspaces?.() ?? [];
    let workspace = options.workspaceId === void 0 ? workspaces.find((item) => samePath(item.path, cwd)) : workspaces.find((item) => item.id === options.workspaceId);
    if (workspace === void 0) {
      workspace = await this.runtime.ensureWorkspace?.(cwd, options.workspaceTitle);
    }
    const agent = await this.runtime.createAgent(cwd, workspace?.id);
    const workspaceId = workspace?.id ?? options.workspaceId;
    const previous = this.store.get(chatId);
    const record = {
      sessionId: agent.id,
      cwd,
      ...workspaceId === void 0 ? {} : { workspaceId },
      ...previous?.consoleMessageId === void 0 ? {} : { consoleMessageId: previous.consoleMessageId },
      updatedAt: this.now()
    };
    this.stopRunningWatch(chatId, "\u5DF2\u5207\u6362\u5230\u65B0\u4F1A\u8BDD\uFF0C\u505C\u6B62\u540C\u6B65\u4E0A\u4E00\u4E2A\u4F1A\u8BDD\u7684\u8FDB\u5EA6\u3002");
    await this.store.put(chatId, record);
    this.runtime.setApprovalBinding?.(chatId, agent.id);
    this.requestConsoleUpdate(chatId);
    await this.sendWelcomeOnce(chatId);
    return {
      agent,
      cwd,
      ...workspaceId === void 0 ? {} : { workspaceId }
    };
  }
  /** Candidate files to auto-send: tool-written files plus local artifacts referenced in the answer. */
  collectProducedCandidates(outcome) {
    const files = [...outcome.files ?? []];
    if (outcome.kind === "completed") files.push(...extractReferencedArtifactPaths(outcome.text));
    return files.length > 0 ? files : void 0;
  }
  /**
   * Auto-send shareable files the Agent produced during this turn (docs,
   * images, archives). Source-code edits are filtered out; limits keep a
   * runaway turn from flooding the chat. Never throws.
   */
  async sendProducedFiles(message2, cwd, candidates) {
    if (candidates === void 0 || candidates.length === 0) return;
    if (!this.autoSendFiles) return;
    if (this.messaging.sendFile === void 0 && this.messaging.sendImage === void 0) return;
    let collected;
    try {
      collected = await collectDeliverableFiles(candidates, cwd);
    } catch (error) {
      this.logger.warn(`feishu-bridge: collecting produced files failed: ${errorMessage3(error)}`);
      return;
    }
    for (const file of collected.files) {
      try {
        if (file.image && this.messaging.sendImage !== void 0) {
          await this.messaging.sendImage(message2.messageId, file.buffer, file.fileName);
        } else if (this.messaging.sendFile !== void 0) {
          await this.messaging.sendFile(message2.messageId, file.buffer, file.fileName);
        }
      } catch (error) {
        this.logger.warn(`feishu-bridge: sending produced file failed (${file.fileName}): ${errorMessage3(error)}`);
      }
    }
    if (collected.skipped.length > 0) {
      this.logger.info(`feishu-bridge: ${collected.skipped.length} produced file(s) skipped by auto-send filters`);
    }
  }
  async finalizeTrackedTask(task, status, details = {}) {
    if (this.taskManager === void 0 || task.taskId === void 0 || task.taskFinalized === true) return;
    task.taskFinalized = true;
    const finishedAt = this.now();
    try {
      const record = await this.taskManager.update(task.taskId, {
        status,
        finishedAt,
        ...details.summary === void 0 ? {} : { summary: details.summary.slice(0, 300) },
        ...details.error === void 0 ? {} : { error: details.error.slice(0, 1e3) }
      });
      if (record === void 0) return;
      await this.feishuTasks?.finalize(task.taskId, status, details.summary, details.error);
      const duration2 = finishedAt - (task.taskCreatedAt ?? record.createdAt);
      if ((status === "done" || status === "failed") && details.notify !== false && this.notifyThresholdMs >= 0 && duration2 >= this.notifyThresholdMs && this.messaging.sendCardToChat !== void 0) {
        try {
          await this.messaging.sendCardToChat(record.chatId, buildTaskNotificationCard(record));
        } catch (error) {
          this.logger.warn(`feishu-bridge: task completion notification failed: ${errorMessage3(error)}`);
        }
      }
    } catch (error) {
      this.logger.warn(`feishu-bridge: task tracking update failed: ${errorMessage3(error)}`);
    }
  }
  async handleCommand(message2, command) {
    switch (command.name) {
      case "stop":
        return await this.handleStop(message2, command.all === true);
      case "steer":
        return await this.handleSteer(message2, command.text);
      case "status":
        return await this.handleStatus(message2);
      case "diag":
        return await this.handleDiag(message2);
      case "sessions":
        return await this.handleSessions(message2, command.all === true);
      case "projects":
        return await this.handleProjects(message2);
      case "tasks":
        return await this.handleTasks(message2);
      case "task":
        return await this.handleTask(message2, command.taskId);
      case "help":
        return await this.handleHelp(message2);
      case "use":
        return await this.handleUse(message2, command.sessionId);
      case "model":
        if (command.provider === void 0 || command.model === void 0) {
          return await this.handleModelList(message2);
        }
        return await this.handleModel(message2, command.provider, command.model);
      case "new":
        return await this.handleNew(message2, command.cwd);
      case "cwd":
        return await this.handleCwd(message2, command.cwd);
      case "pair":
        return await this.handlePair(message2, command.code);
      case "skills":
        return await this.handleSkills(message2);
      case "team":
        return await this.handleTeam(message2, command.action);
    }
  }
  busy(chatId) {
    const state = this.states.get(chatId);
    return state !== void 0 && (state.pending > 0 || state.active !== void 0);
  }
  async handleStop(message2, all = false) {
    if (all) {
      await this.handleStopAll(message2);
      return;
    }
    const active = this.states.get(message2.chatId)?.active;
    if (active === void 0) {
      const watch = this.runningWatches.get(message2.chatId);
      if (watch === void 0) {
        await this.reply(message2.messageId, "\u5F53\u524D\u6CA1\u6709\u6B63\u5728\u8FD0\u884C\u7684\u4EFB\u52A1\u3002");
        return;
      }
      try {
        await this.runtime.cancel(watch.agent);
        await this.reply(message2.messageId, "\u23F9 \u5DF2\u8BF7\u6C42\u505C\u6B62\u5F53\u524D\u4EFB\u52A1\u3002");
      } catch (error) {
        await this.reply(message2.messageId, `\u274C \u505C\u6B62\u4EFB\u52A1\u5931\u8D25\uFF1A${errorMessage3(error)}`);
      }
      return;
    }
    active.cancelled = true;
    if (active.agent === void 0) {
      await this.reply(message2.messageId, "\u23F9 \u5DF2\u8BF7\u6C42\u505C\u6B62\u5F53\u524D\u4EFB\u52A1\u3002");
      return;
    }
    try {
      await this.runtime.cancel(active.agent);
      await this.reply(message2.messageId, "\u23F9 \u5DF2\u8BF7\u6C42\u505C\u6B62\u5F53\u524D\u4EFB\u52A1\u3002");
    } catch (error) {
      active.cancelled = false;
      await this.reply(message2.messageId, `\u274C \u505C\u6B62\u4EFB\u52A1\u5931\u8D25\uFF1A${errorMessage3(error)}`);
    }
  }
  /** `/stop all`: cancel the active/watched turn AND drop queued ordinary messages. */
  async handleStopAll(message2) {
    const state = this.states.get(message2.chatId);
    let cancelled = false;
    let error;
    if (state !== void 0) {
      state.epoch += 1;
      const active = state.active;
      if (active !== void 0) {
        active.cancelled = true;
        if (active.agent === void 0) {
          cancelled = true;
        } else {
          try {
            await this.runtime.cancel(active.agent);
            cancelled = true;
          } catch (reason) {
            active.cancelled = false;
            error = errorMessage3(reason);
          }
        }
      } else {
        const watch = this.runningWatches.get(message2.chatId);
        if (watch !== void 0) {
          try {
            await this.runtime.cancel(watch.agent);
            cancelled = true;
          } catch (reason) {
            error = errorMessage3(reason);
          }
        }
      }
    }
    if (error !== void 0) {
      await this.reply(message2.messageId, `\u274C \u505C\u6B62\u4EFB\u52A1\u5931\u8D25\uFF1A${error}`);
      return;
    }
    await this.reply(
      message2.messageId,
      cancelled ? "\u23F9 \u5DF2\u505C\u6B62\u5F53\u524D\u4EFB\u52A1\u5E76\u6E05\u7A7A\u6392\u961F\u4E2D\u7684\u6D88\u606F\u3002" : "\u23F9 \u5DF2\u6E05\u7A7A\u6392\u961F\u4E2D\u7684\u6D88\u606F\u3002"
    );
  }
  async handleSteer(message2, text) {
    const active = this.states.get(message2.chatId)?.active;
    const target = active?.agent ?? this.runningWatches.get(message2.chatId)?.agent;
    if (target === void 0) {
      await this.reply(message2.messageId, "\u5F53\u524D\u6CA1\u6709\u6B63\u5728\u8FD0\u884C\u7684\u4EFB\u52A1\u53EF\u5F15\u5BFC\u3002");
      return;
    }
    try {
      await this.runtime.steer(target, text, { chatId: message2.chatId, messageId: message2.messageId });
      await this.reply(message2.messageId, "\u{1F4DD} \u5DF2\u628A\u5F15\u5BFC\u53D1\u9001\u7ED9\u6B63\u5728\u8FD0\u884C\u7684\u4EFB\u52A1\u3002");
    } catch (error) {
      await this.reply(message2.messageId, `\u274C \u53D1\u9001\u5F15\u5BFC\u5931\u8D25\uFF1A${errorMessage3(error)}`);
    }
  }
  async handleNew(message2, cwd) {
    try {
      const binding = this.store.get(message2.chatId);
      const cwdInput = cwd ?? (binding?.workspaceId !== void 0 ? binding.cwd : this.defaultCwd);
      const created = await this.createBoundAgent(message2.chatId, cwdInput, {
        ...cwd === void 0 && binding?.workspaceId !== void 0 ? { workspaceId: binding.workspaceId } : {}
      });
      const workspaceTitle = created.workspaceId === void 0 ? void 0 : (await this.runtime.listWorkspaces?.())?.find((item) => item.id === created.workspaceId)?.title;
      await this.reply(
        message2.messageId,
        `\u2705 \u5DF2\u65B0\u5EFA\u4F1A\u8BDD
Session: ${created.agent.id}
\u5DE5\u4F5C\u76EE\u5F55: ${created.cwd}${workspaceTitle === void 0 ? "" : `
\u9879\u76EE: ${workspaceTitle}`}`
      );
    } catch (error) {
      await this.reply(message2.messageId, `\u274C \u65B0\u5EFA\u4F1A\u8BDD\u5931\u8D25\uFF1A${errorMessage3(error)}`);
    }
  }
  async handleCwd(message2, cwd) {
    try {
      const created = await this.createBoundAgent(message2.chatId, cwd);
      await this.reply(
        message2.messageId,
        `\u2705 \u5DF2\u5207\u6362\u5DE5\u4F5C\u76EE\u5F55\u5E76\u65B0\u5EFA\u4F1A\u8BDD
Session: ${created.agent.id}
\u5DE5\u4F5C\u76EE\u5F55: ${created.cwd}`
      );
    } catch (error) {
      await this.reply(message2.messageId, `\u274C \u5207\u6362\u5DE5\u4F5C\u76EE\u5F55\u5931\u8D25\uFF1A${errorMessage3(error)}`);
    }
  }
  async handleUse(message2, sessionId) {
    const result = await this.performSessionSwitch(message2.chatId, sessionId);
    await this.reply(
      message2.messageId,
      result.ok ? result.message : `\u274C \u65E0\u6CD5\u5207\u6362\u4F1A\u8BDD ${sessionId}\uFF1A${result.message}`
    );
  }
  async handleModel(message2, provider, model) {
    const binding = this.store.get(message2.chatId);
    if (binding === void 0) {
      await this.reply(message2.messageId, "\u5F53\u524D\u8FD8\u6CA1\u6709\u4F1A\u8BDD\uFF0C\u8BF7\u5148\u53D1\u9001\u4E00\u6761\u6D88\u606F\u6216 /new \u521B\u5EFA\u4F1A\u8BDD\u3002");
      return;
    }
    let reservedSessionId;
    try {
      if (binding.sessionId === void 0) {
        await this.reply(message2.messageId, "\u5F53\u524D\u9879\u76EE\u8FD8\u6CA1\u6709\u4F1A\u8BDD\uFF0C\u8BF7\u5148\u53D1\u9001\u4E00\u6761\u6D88\u606F\u6216 /new \u521B\u5EFA\u4F1A\u8BDD\u3002");
        return;
      }
      const agent = await this.runtime.resumeAgent(binding.sessionId);
      const owner = this.sessionOwners.get(agent.id);
      if (owner !== void 0 && owner !== message2.chatId) {
        await this.reply(message2.messageId, SESSION_OWNED_TEXT);
        return;
      }
      this.sessionOwners.set(agent.id, message2.chatId);
      reservedSessionId = agent.id;
      await this.runtime.selectModel(agent, provider, model);
      await this.reply(message2.messageId, `\u2705 \u5F53\u524D\u4F1A\u8BDD\u6A21\u578B\u5DF2\u5207\u6362\u4E3A ${provider}/${model}`);
      this.requestConsoleUpdate(message2.chatId);
    } catch (error) {
      await this.reply(message2.messageId, `\u274C \u5207\u6362\u6A21\u578B\u5931\u8D25\uFF1A${errorMessage3(error)}`);
    } finally {
      if (reservedSessionId !== void 0 && this.sessionOwners.get(reservedSessionId) === message2.chatId) {
        this.sessionOwners.delete(reservedSessionId);
      }
    }
  }
  async handleModelList(message2) {
    if (this.runtime.listModels === void 0) {
      await this.reply(message2.messageId, "\u5F53\u524D DSH \u73AF\u5883\u4E0D\u652F\u6301\u6A21\u578B\u76EE\u5F55\uFF1B\u53EF\u4EE5\u76F4\u63A5\u53D1\u9001 /model <provider/model>\u3002");
      return;
    }
    let offers;
    try {
      offers = await this.runtime.listModels();
    } catch (error) {
      await this.reply(message2.messageId, `\u274C \u8BFB\u53D6\u6A21\u578B\u76EE\u5F55\u5931\u8D25\uFF1A${errorMessage3(error)}`);
      return;
    }
    if (offers.length === 0) {
      await this.reply(message2.messageId, "\u5F53\u524D\u6CA1\u6709\u53EF\u7528\u6A21\u578B\uFF1B\u8BF7\u5148\u5728 DSH \u6A21\u578B\u8BBE\u7F6E\u4E2D\u914D\u7F6E provider\uFF0C\u6216\u76F4\u63A5\u53D1\u9001 /model <provider/model>\u3002");
      return;
    }
    const binding = this.store.get(message2.chatId);
    const live = binding?.sessionId === void 0 ? void 0 : this.runtime.getLiveAgent(binding.sessionId);
    const current = live?.model.current();
    if (this.messaging.replyCard !== void 0) {
      await this.messaging.replyCard(message2.messageId, buildModelListCard({
        models: offers.map((offer) => ({
          provider: offer.provider,
          model: offer.model,
          ...offer.name === void 0 ? {} : { name: offer.name },
          ...offer.providerName === void 0 ? {} : { providerName: offer.providerName }
        })),
        ...current === void 0 ? {} : { current: { provider: current.provider, model: current.model } },
        limit: 12
      }));
      return;
    }
    const lines = [
      "\u53EF\u7528\u6A21\u578B\uFF1A",
      ...offers.slice(0, 20).map((offer) => `- ${offer.provider}/${offer.model}${offer.name !== void 0 && offer.name !== offer.model ? ` (${offer.name})` : ""}`),
      "",
      "\u53D1\u9001 /model <provider/model> \u5207\u6362\u3002"
    ];
    await this.reply(message2.messageId, lines.join("\n"));
  }
  /** Model picker card callback. Never throws. */
  async handleModelPick(chatId, provider, model) {
    if (this.shuttingDown) return { ok: false, message: "\u63D2\u4EF6\u6B63\u5728\u5378\u8F7D\uFF0C\u6682\u65F6\u4E0D\u80FD\u5207\u6362\u6A21\u578B\u3002" };
    const binding = this.store.get(chatId);
    if (binding === void 0 || binding.sessionId === void 0) {
      return { ok: false, message: "\u5F53\u524D\u8FD8\u6CA1\u6709\u4F1A\u8BDD\uFF0C\u8BF7\u5148\u53D1\u9001\u4E00\u6761\u6D88\u606F\u6216 /new \u521B\u5EFA\u4F1A\u8BDD\u3002" };
    }
    let reservedSessionId;
    try {
      const agent = await this.runtime.resumeAgent(binding.sessionId);
      const owner = this.sessionOwners.get(agent.id);
      if (owner !== void 0 && owner !== chatId) return { ok: false, message: SESSION_OWNED_TEXT };
      this.sessionOwners.set(agent.id, chatId);
      reservedSessionId = agent.id;
      await this.runtime.selectModel(agent, provider, model);
      this.requestConsoleUpdate(chatId);
      return { ok: true, message: `\u2705 \u5F53\u524D\u4F1A\u8BDD\u6A21\u578B\u5DF2\u5207\u6362\u4E3A ${provider}/${model}` };
    } catch (error) {
      return { ok: false, message: `\u274C \u5207\u6362\u6A21\u578B\u5931\u8D25\uFF1A${errorMessage3(error)}` };
    } finally {
      if (reservedSessionId !== void 0 && this.sessionOwners.get(reservedSessionId) === chatId) {
        this.sessionOwners.delete(reservedSessionId);
      }
    }
  }
  async handleStatus(message2) {
    const binding = this.store.get(message2.chatId);
    const state = this.states.get(message2.chatId);
    const live = binding?.sessionId === void 0 ? void 0 : this.runtime.getLiveAgent(binding.sessionId);
    const running = state?.active !== void 0 || live?.status === "running";
    const model = live?.model.current();
    const workspaces = await this.runtime.listWorkspaces?.() ?? [];
    const fallbackWorkspaceCwd = binding?.cwd ?? await this.comparableDefaultCwd();
    const currentWorkspace = binding?.workspaceId === void 0 ? workspaces.find((workspace) => samePath(workspace.path, fallbackWorkspaceCwd)) : workspaces.find((workspace) => workspace.id === binding.workspaceId);
    const modelText = live !== void 0 ? model === void 0 ? "\u9ED8\u8BA4\uFF08\u5C1A\u672A\u9009\u62E9\uFF09" : `${model.provider}/${model.model}` : binding === void 0 ? "\u9ED8\u8BA4\uFF08\u5C1A\u672A\u9009\u62E9\uFF09" : "\u672A\u52A0\u8F7D\uFF08\u6062\u590D\u4F1A\u8BDD\u540E\u663E\u793A\uFF09";
    const queued = Math.max(0, (state?.pending ?? 0) - (state?.active === void 0 ? 0 : 1));
    const lines = [
      `\u8FDE\u63A5\u72B6\u6001\uFF1A${this.messaging.connectionState()}`,
      `\u5F53\u524D\u9879\u76EE\uFF1A${currentWorkspace === void 0 ? binding?.workspaceId ?? "\uFF08\u5C1A\u672A\u9009\u62E9\uFF09" : `${currentWorkspace.title} (${currentWorkspace.id})`}`,
      `\u5F53\u524D\u4F1A\u8BDD\uFF1A${binding?.sessionId ?? "\uFF08\u5C1A\u672A\u521B\u5EFA\uFF09"}`,
      `\u5DE5\u4F5C\u76EE\u5F55\uFF1A${binding?.cwd ?? "\uFF08\u5C1A\u672A\u9009\u62E9\uFF09"}`,
      `\u6A21\u578B\uFF1A${modelText}`,
      `\u8FD0\u884C\u72B6\u6001\uFF1A${running ? "\u8FD0\u884C\u4E2D" : binding === void 0 ? "\u7A7A\u95F2" : live === void 0 ? "\u672A\u52A0\u8F7D" : "\u7A7A\u95F2"}`,
      `\u6392\u961F\u6D88\u606F\uFF1A${queued}`
    ];
    await this.reply(message2.messageId, lines.join("\n"));
  }
  async handleDiag(message2) {
    try {
      const now = this.now();
      const environment = this.diagnostics?.environment() ?? {};
      const binding = this.store.get(message2.chatId);
      const state = this.states.get(message2.chatId);
      let session;
      if (binding?.sessionId !== void 0) {
        const sessionId = binding.sessionId;
        const live = this.runtime.getLiveAgent(sessionId);
        let summary;
        try {
          summary = (await this.runtime.listSessions()).find((item) => item.sessionId === sessionId);
        } catch {
        }
        const model = live?.model.current();
        session = {
          sessionId,
          live: live !== void 0,
          ...live === void 0 ? {} : { status: live.status },
          ...model === void 0 ? {} : { model: `${model.provider}/${model.model}` },
          ...summary?.title === void 0 ? {} : { title: summary.title },
          ...summary === void 0 ? { found: false } : { found: true, running: summary.running }
        };
      }
      let recentTasks = [];
      try {
        recentTasks = (this.taskManager?.listRecent(8, message2.chatId) ?? []).map((task) => ({
          taskId: task.taskId,
          status: task.status,
          createdAt: task.createdAt,
          ...task.startedAt === void 0 ? {} : { startedAt: task.startedAt },
          ...task.finishedAt === void 0 ? {} : { finishedAt: task.finishedAt },
          ...task.startedAt === void 0 ? {} : { durationMs: (task.finishedAt ?? now) - task.startedAt },
          ...task.prompt === void 0 ? {} : { prompt: task.prompt.slice(0, 300) },
          ...task.summary === void 0 ? {} : { summary: task.summary.slice(0, 500) },
          ...task.error === void 0 ? {} : { error: task.error.slice(0, 500) }
        }));
      } catch {
      }
      const active = state?.active;
      const report = {
        schema: 1,
        generatedAt: now,
        ...environment.pluginVersion === void 0 ? {} : { pluginVersion: environment.pluginVersion },
        ...environment.dshVersion === void 0 ? {} : { dshVersion: environment.dshVersion },
        nodeVersion: process.version,
        platform: `${process.platform}/${process.arch}`,
        chatId: message2.chatId,
        senderOpenId: message2.senderOpenId,
        senderAllowed: environment.isAllowed?.(message2.senderOpenId) === true,
        paired: this.pairing?.isPaired(message2.senderOpenId) === true,
        ...this.welcomeStore === void 0 ? {} : {
          welcomeSent: this.welcomeStore.has(message2.chatId) || this.welcomedChats.has(message2.chatId)
        },
        connectionState: this.messaging.connectionState(),
        ...environment.connectionHistory === void 0 ? {} : { connectionHistory: [...environment.connectionHistory] },
        ...environment.streaming === void 0 ? {} : { streaming: environment.streaming },
        ...environment.streamThrottleMs === void 0 ? {} : { streamThrottleMs: environment.streamThrottleMs },
        ...environment.approvalMode === void 0 ? {} : { approvalMode: environment.approvalMode },
        ...environment.pinConsole === void 0 ? {} : { pinConsole: environment.pinConsole },
        ...environment.allowUsersConfigured === void 0 ? {} : { allowUsersConfigured: environment.allowUsersConfigured },
        ...environment.allowUsersCount === void 0 ? {} : { allowUsersCount: environment.allowUsersCount },
        ...binding === void 0 ? {} : { binding: { ...binding } },
        ...session === void 0 ? {} : { session },
        queue: {
          pending: state?.pending ?? 0,
          ...active?.messageId === void 0 ? {} : { activeMessageId: active.messageId },
          ...active?.taskId === void 0 ? {} : { activeTaskId: active.taskId },
          ...active?.sessionId === void 0 ? {} : { activeSessionId: active.sessionId },
          waitingApproval: this.waitingApprovalChats.has(message2.chatId)
        },
        recentTasks,
        ...environment.gatewayStats === void 0 ? {} : { gatewayStats: { ...environment.gatewayStats } },
        recentLogs: [...environment.recentLogs ?? []]
      };
      let reportPath;
      try {
        reportPath = await this.diagnostics?.writeReport?.(report);
      } catch (error) {
        this.logger.warn(`feishu-bridge: diagnostic report write failed: ${errorMessage3(error)}`);
      }
      if (reportPath !== void 0) report.reportPath = reportPath;
      await this.reply(message2.messageId, formatDiagnosticReport(report));
    } catch (error) {
      await this.reply(message2.messageId, `\u274C \u8BCA\u65AD\u6536\u96C6\u5931\u8D25\uFF1A${errorMessage3(error)}`);
    }
  }
  async visibleWorkspaces() {
    const all = await this.runtime.listWorkspaces?.() ?? [];
    const roots = all.map((workspace) => workspace.path);
    const visible = [];
    for (const workspace of all) {
      if (await this.workspacePolicy.isAllowed(workspace.path, roots)) visible.push(workspace);
    }
    return { all, visible };
  }
  sessionInWorkspace(session, workspace) {
    if (workspace.sessionIds !== void 0) {
      return workspace.sessionIds.includes(session.sessionId);
    }
    return session.workspaceId === workspace.id || session.workspaceId === void 0 && samePath(session.cwd, workspace.path);
  }
  /**
   * Sessions the Desktop sidebar would offer for a project: authoritative
   * Workspace members that are neither archived nor blank placeholders.
   */
  workspacePickerSessions(sessions, workspace) {
    return sessions.filter((session) => this.sessionInWorkspace(session, workspace) && session.archived !== true && session.blank !== true);
  }
  async allowedSessions(sessions, allWorkspaces) {
    const roots = allWorkspaces.map((workspace) => workspace.path);
    const visible = new Set(
      (await Promise.all(allWorkspaces.map(async (workspace) => await this.workspacePolicy.isAllowed(workspace.path, roots) ? workspace.id : void 0))).filter((id) => id !== void 0)
    );
    const result = [];
    for (const session of sessions) {
      if (session.workspaceId !== void 0) {
        if (visible.has(session.workspaceId)) result.push(session);
      } else if (session.cwd !== void 0 && await this.workspacePolicy.isAllowed(session.cwd, roots)) {
        result.push(session);
      }
    }
    return result;
  }
  async sessionCardData(chatId, options = {}) {
    const { all: allWorkspaces, visible } = await this.visibleWorkspaces();
    const everything = (await this.runtime.listSessions()).slice().sort((a, b) => b.updatedAt - a.updatedAt);
    const binding = this.store.get(chatId);
    let sessions;
    let scopeLabel;
    if (options.workspaceId !== void 0) {
      const workspace = visible.find((item) => item.id === options.workspaceId);
      if (workspace === void 0) throw new Error("\u8BE5\u9879\u76EE\u4E0D\u5B58\u5728\u6216\u4E0D\u5728\u5141\u8BB8\u7684 workspace \u5185");
      sessions = this.workspacePickerSessions(everything, workspace);
      scopeLabel = `\u9879\u76EE ${workspace.title} \u7684\u6700\u8FD1\u4F1A\u8BDD`;
    } else if (options.all === true) {
      sessions = await this.allowedSessions(everything, allWorkspaces);
      scopeLabel = "\u5168\u5C40\u6700\u8FD1\u4F1A\u8BDD";
    } else if (binding?.workspaceId !== void 0) {
      const workspace = visible.find((item) => item.id === binding.workspaceId);
      if (workspace !== void 0) {
        sessions = this.workspacePickerSessions(everything, workspace);
        scopeLabel = `\u9879\u76EE ${workspace.title} \u7684\u6700\u8FD1\u4F1A\u8BDD`;
      } else {
        sessions = await this.allowedSessions(everything, allWorkspaces);
        scopeLabel = "\u5168\u5C40\u6700\u8FD1\u4F1A\u8BDD";
      }
    } else {
      const comparableDefault = await this.comparableDefaultCwd();
      const defaultWorkspace = visible.find((workspace) => samePath(workspace.path, comparableDefault));
      const defaultSessions = defaultWorkspace === void 0 ? [] : this.workspacePickerSessions(everything, defaultWorkspace);
      if (defaultWorkspace !== void 0 && defaultSessions.length > 0) {
        sessions = defaultSessions;
        scopeLabel = `\u9879\u76EE ${defaultWorkspace.title} \u7684\u6700\u8FD1\u4F1A\u8BDD`;
      } else {
        sessions = await this.allowedSessions(everything, allWorkspaces);
        scopeLabel = "\u5168\u5C40\u6700\u8FD1\u4F1A\u8BDD";
      }
    }
    return {
      scopeLabel,
      sessions: sessions.slice(0, 10),
      ...binding?.sessionId === void 0 ? {} : { currentSessionId: binding.sessionId },
      workspaces: visible,
      totalCount: sessions.length
    };
  }
  sessionPickerState(data) {
    const workspaceTitles = new Map(data.workspaces.map((workspace) => [workspace.id, workspace.title]));
    return {
      scopeLabel: data.scopeLabel,
      ...data.totalCount === void 0 ? {} : { totalCount: data.totalCount },
      ...data.currentSessionId === void 0 ? {} : { currentSessionId: data.currentSessionId },
      sessions: data.sessions.map((session) => ({
        sessionId: session.sessionId,
        ...session.title === void 0 ? {} : { title: session.title },
        ...session.workspaceId === void 0 || !workspaceTitles.has(session.workspaceId) ? {} : { workspaceTitle: workspaceTitles.get(session.workspaceId) },
        ...session.cwd === void 0 ? {} : { cwd: session.cwd },
        updatedAt: session.updatedAt,
        running: session.running,
        ...session.archived === true ? { archived: true } : {}
      }))
    };
  }
  async handleSessions(message2, all) {
    try {
      const data = await this.sessionCardData(message2.chatId, { all });
      if (all) {
        const state = this.sessionPickerState({ ...data, scopeLabel: "\u5168\u5C40\u6700\u8FD1\u4F1A\u8BDD" });
        await this.sendSessionCard(message2.messageId, state, data.sessions);
      } else {
        await this.sendSessionCard(message2.messageId, this.sessionPickerState(data), data.sessions);
      }
    } catch (error) {
      await this.reply(message2.messageId, `\u274C \u83B7\u53D6\u4F1A\u8BDD\u5217\u8868\u5931\u8D25\uFF1A${errorMessage3(error)}`);
    }
  }
  /** Card callback: return the default session picker card without queueing. */
  async handleSessionListView(chatId) {
    const data = await this.sessionCardData(chatId, {});
    return buildSessionListCard(this.sessionPickerState(data));
  }
  async sendSessionCard(messageId, state, sessions) {
    if (this.messaging.replyCard !== void 0) {
      await this.messaging.replyCard(messageId, buildSessionListCard(state));
      return;
    }
    if (sessions.length === 0) {
      await this.reply(messageId, "\u6682\u65E0\u4F1A\u8BDD\u3002\u53D1\u9001\u4E00\u6761\u666E\u901A\u6D88\u606F\u5373\u53EF\u5F00\u59CB\u5BF9\u8BDD\u3002");
      return;
    }
    const current = state.currentSessionId;
    const lines = [`${state.scopeLabel}\uFF1A`];
    for (const session of sessions.slice(0, 10)) {
      const marker = session.sessionId === current ? "* " : "  ";
      const running = session.running ? " [\u8FD0\u884C\u4E2D]" : "";
      lines.push(
        `${marker}${session.sessionId}${running} \xB7 ${session.cwd ?? "\u672A\u77E5\u76EE\u5F55"} \xB7 ${new Date(session.updatedAt).toISOString()}`
      );
    }
    lines.push("\u53D1\u9001 /use <sessionId> \u53EF\u5207\u6362\u4F1A\u8BDD\uFF1B/sessions all \u67E5\u770B\u5168\u5C40\u6700\u8FD1\u4F1A\u8BDD\u3002");
    await this.reply(messageId, lines.join("\n"));
  }
  async handleHelp(message2) {
    if (this.messaging.replyCard !== void 0) {
      await this.messaging.replyCard(message2.messageId, buildHelpCard());
      return;
    }
    await this.reply(message2.messageId, HELP_TEXT);
  }
  async handleSkills(message2) {
    if (this.runtime.listSkills === void 0) {
      await this.reply(message2.messageId, "\u5F53\u524D DSH \u73AF\u5883\u4E0D\u652F\u6301\u6280\u80FD\u76EE\u5F55\u3002");
      return;
    }
    try {
      const binding = this.store.get(message2.chatId);
      const cwd = binding?.cwd ?? await this.comparableDefaultCwd();
      const skills = await this.runtime.listSkills({
        ...binding?.sessionId === void 0 ? {} : { sessionId: binding.sessionId },
        cwd
      });
      if (skills.length === 0) {
        await this.reply(message2.messageId, "\u5F53\u524D\u4F1A\u8BDD/\u9879\u76EE\u6CA1\u6709\u53EF\u7528\u7684\u7528\u6237\u6280\u80FD\u3002");
        return;
      }
      if (this.messaging.replyCard !== void 0) {
        const scopeLabel = binding?.sessionId === void 0 ? `\u5F53\u524D\u9879\u76EE\uFF08${cwd}\uFF09` : "\u5F53\u524D\u4F1A\u8BDD / \u9879\u76EE";
        await this.messaging.replyCard(message2.messageId, buildSkillListCard({ skills, scopeLabel }));
        return;
      }
      const lines = ["\u5F53\u524D\u53EF\u7528\u6280\u80FD\uFF1A"];
      for (const skill of skills.slice(0, 30)) {
        lines.push(`- /${skill.name} \u2014 ${skill.description}`);
      }
      lines.push("\u53D1\u9001 /skill <\u540D\u79F0> [\u8981\u6C42] \u4F7F\u7528\u6280\u80FD\u3002");
      await this.reply(message2.messageId, lines.join("\n"));
    } catch (error) {
      await this.reply(message2.messageId, `\u274C \u83B7\u53D6\u6280\u80FD\u5217\u8868\u5931\u8D25\uFF1A${errorMessage3(error)}`);
    }
  }
  async handleTeam(message2, action) {
    if (this.runtime.setAgentTeamEnabled === void 0) {
      await this.reply(message2.messageId, "\u5F53\u524D DSH \u73AF\u5883\u672A\u63D0\u4F9B\u667A\u80FD\u4F53\u56E2\u961F\u670D\u52A1\uFF08agentTeams\uFF09\u3002");
      return;
    }
    const binding = this.store.get(message2.chatId);
    if (binding?.sessionId === void 0) {
      await this.reply(message2.messageId, "\u5F53\u524D\u8FD8\u6CA1\u6709\u4F1A\u8BDD\u3002\u8BF7\u5148\u53D1\u9001\u4E00\u6761\u6D88\u606F\u6216 /new \u521B\u5EFA\u4F1A\u8BDD\uFF0C\u518D\u53D1\u9001 /team on \u5F00\u542F\u667A\u80FD\u4F53\u56E2\u961F\u3002");
      return;
    }
    try {
      const agent = await this.runtime.resumeAgent(binding.sessionId);
      const owner = this.sessionOwners.get(agent.id);
      if (owner !== void 0 && owner !== message2.chatId) {
        await this.reply(message2.messageId, SESSION_OWNED_TEXT);
        return;
      }
      if (action === void 0) {
        const enabled2 = this.runtime.isAgentTeamEnabled?.(agent);
        if (enabled2 === void 0) {
          await this.reply(message2.messageId, "\u5F53\u524D DSH \u73AF\u5883\u672A\u63D0\u4F9B\u667A\u80FD\u4F53\u56E2\u961F\u72B6\u6001\uFF08agentTeams\uFF09\u3002");
          return;
        }
        await this.reply(
          message2.messageId,
          `\u667A\u80FD\u4F53\u56E2\u961F\u534F\u4F5C\uFF1A${enabled2 ? "\u5DF2\u5F00\u542F" : "\u672A\u5F00\u542F"}\u3002
\u53D1\u9001 /team on \u5F00\u542F\uFF0C\u6216 /team off \u5173\u95ED\uFF08\u4EC5\u5F71\u54CD\u5F53\u524D\u4F1A\u8BDD\uFF09\u3002`
        );
        return;
      }
      const enabled = await this.runtime.setAgentTeamEnabled(agent, action === "on");
      await this.reply(
        message2.messageId,
        enabled ? "\u2705 \u5DF2\u5F00\u542F\u5F53\u524D\u4F1A\u8BDD\u7684\u667A\u80FD\u4F53\u56E2\u961F\u534F\u4F5C\u3002\u540E\u7EED\u56DE\u5408\u6A21\u578B\u53EF\u4F7F\u7528\u56E2\u961F\u4EFB\u52A1\u677F\u4E0E\u961F\u53CB\u5DE5\u5177\uFF1B\u8BBE\u7F6E\u4F1A\u968F\u4F1A\u8BDD\u6301\u4E45\u5316\u3002" : "\u2705 \u5DF2\u5173\u95ED\u5F53\u524D\u4F1A\u8BDD\u7684\u667A\u80FD\u4F53\u56E2\u961F\u534F\u4F5C\u3002\u5DF2\u5B58\u5728\u7684\u5B50\u4EE3\u7406\u4E0E\u4EFB\u52A1\u8BB0\u5F55\u4ECD\u4FDD\u7559\uFF0C\u540E\u7EED\u6B65\u9AA4\u4E0D\u518D\u663E\u793A\u56E2\u961F\u5DE5\u5177\u3002"
      );
      this.requestConsoleUpdate(message2.chatId);
    } catch (error) {
      await this.reply(message2.messageId, `\u274C \u5207\u6362\u667A\u80FD\u4F53\u56E2\u961F\u5931\u8D25\uFF1A${errorMessage3(error)}`);
    }
  }
  async handleSkillInvoke(message2, skillName, request) {
    if (this.runtime.listSkills === void 0) {
      await this.reply(message2.messageId, "\u5F53\u524D DSH \u73AF\u5883\u4E0D\u652F\u6301\u6280\u80FD\u76EE\u5F55\u3002");
      return;
    }
    const normalizedName = skillName.trim().replace(/^\//, "");
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(normalizedName)) {
      await this.reply(message2.messageId, `\u274C \u6280\u80FD\u540D\u79F0\u65E0\u6548\uFF1A${skillName}\u3002\u53D1\u9001 /skills \u67E5\u770B\u53EF\u7528\u6280\u80FD\u3002`);
      return;
    }
    try {
      const binding = this.store.get(message2.chatId);
      const cwd = binding?.cwd ?? await this.comparableDefaultCwd();
      const skills = await this.runtime.listSkills({
        ...binding?.sessionId === void 0 ? {} : { sessionId: binding.sessionId },
        cwd
      });
      const lowerName = normalizedName.toLowerCase();
      let skill = skills.find((item) => item.name.toLowerCase() === lowerName);
      if (skill === void 0) {
        const candidates = skills.filter((item) => item.name.toLowerCase().startsWith(lowerName));
        if (candidates.length === 1) {
          skill = candidates[0];
        } else if (candidates.length > 1) {
          await this.reply(
            message2.messageId,
            `\u274C \u6280\u80FD\u540D \`${normalizedName}\` \u5339\u914D\u5230\u591A\u4E2A\u6280\u80FD\uFF1A${candidates.map((item) => `\`/${item.name}\``).join("\u3001")}\u3002\u8BF7\u4F7F\u7528\u66F4\u5B8C\u6574\u7684\u540D\u79F0/\u524D\u7F00\uFF0C\u6216\u53D1\u9001 /skills \u70B9\u51FB\u6280\u80FD\u4E0B\u65B9\u7684\u300C\u4F7F\u7528\u6B64\u6280\u80FD\u300D\u3002`
          );
          return;
        }
      }
      if (skill === void 0) {
        await this.reply(
          message2.messageId,
          `\u274C \u672A\u627E\u5230\u540D\u4E3A \`${normalizedName}\` \u7684\u53EF\u7528\u6280\u80FD\u3002\u53D1\u9001 /skills \u67E5\u770B\u5F53\u524D\u53EF\u7528\u6280\u80FD\u3002`
        );
        return;
      }
      const promptText = `/${skill.name}${request === void 0 || request.length === 0 ? "" : ` ${request}`}`;
      this.enqueue(message2, promptText);
    } catch (error) {
      await this.reply(message2.messageId, `\u274C \u52A0\u8F7D\u6280\u80FD\u5931\u8D25\uFF1A${errorMessage3(error)}`);
    }
  }
  /**
   * Card callback `skill:use`: remember a skill choice for this chat and turn
   * the user's next text message into the explicit `/<skill> <requirement>` prompt.
   */
  async handleSkillPick(chatId, skillName) {
    if (this.shuttingDown) return { ok: false, message: "\u63D2\u4EF6\u6B63\u5728\u5378\u8F7D\uFF0C\u6682\u65F6\u4E0D\u80FD\u9009\u62E9\u6280\u80FD\u3002" };
    if (this.runtime.listSkills === void 0) {
      return { ok: false, message: "\u5F53\u524D DSH \u73AF\u5883\u4E0D\u652F\u6301\u6280\u80FD\u76EE\u5F55\u3002" };
    }
    const normalizedName = skillName.trim().replace(/^\//, "");
    try {
      const binding = this.store.get(chatId);
      const cwd = binding?.cwd ?? await this.comparableDefaultCwd();
      const skills = await this.runtime.listSkills({
        ...binding?.sessionId === void 0 ? {} : { sessionId: binding.sessionId },
        cwd
      });
      const skill = skills.find((item) => item.name === normalizedName) ?? skills.find((item) => item.name.toLowerCase() === normalizedName.toLowerCase());
      if (skill === void 0) {
        return { ok: false, message: `\u274C \u672A\u627E\u5230\u540D\u4E3A \`${normalizedName}\` \u7684\u53EF\u7528\u6280\u80FD\u3002\u53D1\u9001 /skills \u67E5\u770B\u5F53\u524D\u53EF\u7528\u6280\u80FD\u3002` };
      }
      this.pendingSkillByChat.set(chatId, skill.name);
      return {
        ok: true,
        message: `\u2705 \u5DF2\u9009\u62E9\u6280\u80FD \`/${skill.name}\`\u3002
\u8BF7\u53D1\u9001\u4F60\u7684\u5177\u4F53\u8981\u6C42\uFF0C\u6211\u4F1A\u628A\u4E0B\u4E00\u6761\u6D88\u606F\u4F5C\u4E3A /${skill.name} <\u8981\u6C42> \u6267\u884C\uFF1B\u53D1\u9001 /cancel \u53D6\u6D88\u3002`
      };
    } catch (error) {
      return { ok: false, message: `\u274C \u9009\u62E9\u6280\u80FD\u5931\u8D25\uFF1A${errorMessage3(error)}` };
    }
  }
  async handlePair(message2, code) {
    if (this.pairing === void 0) {
      await this.reply(message2.messageId, "\u5F53\u524D\u63D2\u4EF6\u672A\u542F\u7528\u914D\u5BF9\u529F\u80FD\u3002");
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      await this.reply(message2.messageId, "\u274C \u914D\u5BF9\u7801\u5E94\u4E3A 6 \u4F4D\u6570\u5B57\u3002\u8BF7\u5728 DSH \u63D2\u4EF6\u914D\u7F6E\u9875\u751F\u6210\u914D\u5BF9\u7801\u3002");
      return;
    }
    const outcome = await this.pairing.attempt(message2.senderOpenId, message2.chatId, code);
    if (outcome.ok) {
      await this.reply(
        message2.messageId,
        "\u2705 \u7ED1\u5B9A\u6210\u529F\uFF01\u6B64\u98DE\u4E66\u8D26\u53F7\u73B0\u5728\u53EF\u4EE5\u4F7F\u7528 dsh-feishu-link\u3002\n\u53D1\u9001 /projects \u9009\u62E9\u9879\u76EE\uFF0C\u6216\u76F4\u63A5\u53D1\u6D88\u606F\u5F00\u59CB\u5BF9\u8BDD\u3002"
      );
      this.requestConsoleUpdate(message2.chatId);
      await this.sendWelcomeOnce(message2.chatId);
      return;
    }
    if (outcome.reason === "locked") {
      await this.reply(message2.messageId, "\u274C \u914D\u5BF9\u7801\u8FDE\u7EED\u8F93\u9519\u6B21\u6570\u8FC7\u591A\uFF0C\u5DF2\u4F5C\u5E9F\u3002\u8BF7\u5728 DSH \u63D2\u4EF6\u914D\u7F6E\u9875\u91CD\u65B0\u751F\u6210\u3002");
    } else if (outcome.reason === "inactive") {
      await this.reply(message2.messageId, "\u274C \u5F53\u524D\u6CA1\u6709\u6709\u6548\u7684\u914D\u5BF9\u7801\uFF0C\u8BF7\u5728 DSH \u63D2\u4EF6\u914D\u7F6E\u9875\u751F\u6210\u3002");
    } else {
      await this.reply(message2.messageId, "\u274C \u914D\u5BF9\u7801\u4E0D\u6B63\u786E\u6216\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u6838\u5BF9\u540E\u91CD\u8BD5\u3002");
    }
  }
  async handleProjects(message2) {
    try {
      const { visible } = await this.visibleWorkspaces();
      const binding = this.store.get(message2.chatId);
      const fallbackCwd = binding?.cwd ?? await this.comparableDefaultCwd();
      const currentWorkspaceId = binding?.workspaceId ?? visible.find((workspace) => samePath(workspace.path, fallbackCwd))?.id;
      const card = buildProjectListCard({
        projects: visible.map((workspace) => ({
          id: workspace.id,
          title: workspace.title,
          path: workspace.path
        })),
        ...currentWorkspaceId === void 0 ? {} : { currentWorkspaceId }
      });
      if (this.messaging.replyCard !== void 0) {
        await this.messaging.replyCard(message2.messageId, card);
      } else {
        await this.reply(
          message2.messageId,
          ["DSH \u9879\u76EE\uFF1A", ...visible.map((workspace) => `- ${workspace.title} (${workspace.id}) \xB7 ${workspace.path}`)].join("\n")
        );
      }
    } catch (error) {
      await this.reply(message2.messageId, `\u274C \u83B7\u53D6\u9879\u76EE\u5217\u8868\u5931\u8D25\uFF1A${errorMessage3(error)}`);
    }
  }
  /** Card callback: return the current project picker without changing the binding. */
  async handleProjectsView(chatId) {
    const { visible } = await this.visibleWorkspaces();
    const binding = this.store.get(chatId);
    const fallbackCwd = binding?.cwd ?? await this.comparableDefaultCwd();
    const currentWorkspaceId = binding?.workspaceId ?? visible.find((workspace) => samePath(workspace.path, fallbackCwd))?.id;
    return buildProjectListCard({
      projects: visible.map((workspace) => ({
        id: workspace.id,
        title: workspace.title,
        path: workspace.path
      })),
      ...currentWorkspaceId === void 0 ? {} : { currentWorkspaceId }
    });
  }
  /** Card callback: bind the chat to a workspace, auto-selecting its most recent session when present. */
  async handleWorkspaceSwitch(chatId, workspaceId) {
    if (this.shuttingDown) return { ok: false, message: "\u63D2\u4EF6\u6B63\u5728\u5378\u8F7D\uFF0C\u6682\u65F6\u4E0D\u80FD\u5207\u6362\u9879\u76EE\u3002" };
    if (this.busy(chatId)) return { ok: false, message: BUSY_TEXT };
    let result = { ok: false, message: "\u5207\u6362\u9879\u76EE\u672A\u5B8C\u6210\u3002" };
    await this.enqueueCommand(chatId, async () => {
      try {
        const { all, visible } = await this.visibleWorkspaces();
        const workspace = visible.find((item) => item.id === workspaceId);
        if (workspace === void 0) {
          result = { ok: false, message: "\u8BE5\u9879\u76EE\u4E0D\u5B58\u5728\u6216\u4E0D\u5728\u5141\u8BB8\u7684 workspace \u5185\u3002" };
          return;
        }
        const roots = all.map((item) => item.path);
        const cwd = await this.workspacePolicy.resolve(workspace.path, roots);
        const candidates = (await this.runtime.listSessions()).filter((session) => this.sessionInWorkspace(session, workspace) && session.blank !== true && session.archived !== true).sort((a, b) => b.updatedAt - a.updatedAt);
        const latest = candidates[0];
        if (latest !== void 0) {
          await this.runtime.attachSessionToWorkspace?.(latest.sessionId, latest.cwd ?? cwd).catch(() => void 0);
          await this.store.put(chatId, {
            workspaceId: workspace.id,
            sessionId: latest.sessionId,
            cwd: latest.cwd === void 0 ? cwd : await this.resolveAllowedPath(latest.cwd),
            updatedAt: this.now()
          });
          this.runtime.setApprovalBinding?.(chatId, latest.sessionId);
          this.requestConsoleUpdate(chatId);
          this.stopRunningWatch(chatId, "\u5DF2\u5207\u6362\u4F1A\u8BDD\uFF0C\u505C\u6B62\u540C\u6B65\u4E0A\u4E00\u4E2A\u4F1A\u8BDD\u7684\u8FDB\u5EA6\u3002");
          this.watchRunningSession(chatId, latest.sessionId);
          await this.sendWelcomeOnce(chatId);
          const title = latest.title ?? latest.sessionId;
          result = {
            ok: true,
            message: `\u2705 \u5DF2\u5207\u6362\u5230\u9879\u76EE ${workspace.title}
\u5F53\u524D\u4F1A\u8BDD\uFF1A${title}
Session: ${latest.sessionId}
\u5982\u9700\u5168\u65B0\u5BF9\u8BDD\uFF0C\u76F4\u63A5\u53D1\u9001 /new\u3002`
          };
        } else {
          await this.store.put(chatId, {
            workspaceId: workspace.id,
            cwd,
            updatedAt: this.now()
          });
          this.runtime.setApprovalBinding?.(chatId, void 0);
          this.requestConsoleUpdate(chatId);
          this.stopRunningWatch(chatId, "\u5DF2\u5207\u6362\u9879\u76EE\uFF0C\u505C\u6B62\u540C\u6B65\u4E0A\u4E00\u4E2A\u4F1A\u8BDD\u7684\u8FDB\u5EA6\u3002");
          result = {
            ok: true,
            message: `\u2705 \u5DF2\u5207\u6362\u5230\u9879\u76EE ${workspace.title}
\u8BE5\u9879\u76EE\u8FD8\u6CA1\u6709\u4F1A\u8BDD\uFF1B\u4E0B\u4E00\u6761\u6D88\u606F\u4F1A\u5728\u9879\u76EE\u4E2D\u65B0\u5EFA\u6807\u51C6 DSH \u4F1A\u8BDD\u3002`
          };
        }
      } catch (error) {
        result = { ok: false, message: errorMessage3(error) };
      }
    });
    return result;
  }
  /** Card callback: switch this chat to a project and prepare a fresh session for its next message. */
  async handleWorkspaceNew(chatId, workspaceId) {
    if (this.shuttingDown) return { ok: false, message: "\u63D2\u4EF6\u6B63\u5728\u5378\u8F7D\uFF0C\u6682\u65F6\u4E0D\u80FD\u5207\u6362\u9879\u76EE\u3002" };
    if (this.busy(chatId)) return { ok: false, message: BUSY_TEXT };
    let result = { ok: false, message: "\u5207\u6362\u9879\u76EE\u672A\u5B8C\u6210\u3002" };
    await this.enqueueCommand(chatId, async () => {
      try {
        const { all, visible } = await this.visibleWorkspaces();
        const workspace = visible.find((item) => item.id === workspaceId);
        if (workspace === void 0) {
          result = { ok: false, message: "\u8BE5\u9879\u76EE\u4E0D\u5B58\u5728\u6216\u4E0D\u5728\u5141\u8BB8\u7684 workspace \u5185\u3002" };
          return;
        }
        const roots = all.map((item) => item.path);
        const cwd = await this.workspacePolicy.resolve(workspace.path, roots);
        await this.store.put(chatId, {
          workspaceId: workspace.id,
          cwd,
          updatedAt: this.now()
        });
        this.runtime.setApprovalBinding?.(chatId, void 0);
        this.requestConsoleUpdate(chatId);
        this.stopRunningWatch(chatId, "\u5DF2\u51C6\u5907\u65B0\u4F1A\u8BDD\uFF0C\u505C\u6B62\u540C\u6B65\u4E0A\u4E00\u4E2A\u4F1A\u8BDD\u7684\u8FDB\u5EA6\u3002");
        result = {
          ok: true,
          message: `\u2705 \u5DF2\u5207\u6362\u5230\u9879\u76EE ${workspace.title}
\u5DF2\u51C6\u5907\u5168\u65B0\u4F1A\u8BDD\uFF1B\u53D1\u9001\u4E0B\u4E00\u6761\u6D88\u606F\u65F6\u4F1A\u5728\u8BE5\u9879\u76EE\u4E2D\u521B\u5EFA\u6807\u51C6 DSH \u4F1A\u8BDD\u3002`
        };
      } catch (error) {
        result = { ok: false, message: errorMessage3(error) };
      }
    });
    return result;
  }
  /** Card callback: return a project's session picker without changing the chat binding. */
  async handleWorkspaceView(chatId, workspaceId) {
    try {
      const { visible } = await this.visibleWorkspaces();
      const workspace = visible.find((item) => item.id === workspaceId);
      if (workspace === void 0) return { ok: false, message: "\u8BE5\u9879\u76EE\u4E0D\u5B58\u5728\u6216\u4E0D\u5728\u5141\u8BB8\u7684 workspace \u5185\u3002" };
      const data = await this.sessionCardData(chatId, { workspaceId });
      return { ok: true, card: buildSessionListCard(this.sessionPickerState(data)) };
    } catch (error) {
      return { ok: false, message: errorMessage3(error) };
    }
  }
  /** Card callback and /use: atomically bind workspace/session/cwd after path validation. */
  async handleSessionSwitch(chatId, sessionId) {
    if (this.shuttingDown) return { ok: false, message: "\u63D2\u4EF6\u6B63\u5728\u5378\u8F7D\uFF0C\u6682\u65F6\u4E0D\u80FD\u5207\u6362\u4F1A\u8BDD\u3002" };
    if (this.busy(chatId)) return { ok: false, message: BUSY_TEXT };
    let result = { ok: false, message: "\u5207\u6362\u4F1A\u8BDD\u672A\u5B8C\u6210\u3002" };
    await this.enqueueCommand(chatId, async () => {
      result = await this.performSessionSwitch(chatId, sessionId);
    });
    return result;
  }
  async performSessionSwitch(chatId, sessionId) {
    try {
      const { all, visible } = await this.visibleWorkspaces();
      const roots = all.map((item) => item.path);
      const summary = (await this.runtime.listSessions()).find((session) => session.sessionId === sessionId);
      let cwdCandidate = summary?.cwd;
      if (cwdCandidate === void 0) {
        const agent = await this.runtime.resumeAgent(sessionId);
        if (agent.cwd === void 0 || agent.cwd.trim().length === 0) {
          throw new Error("\u8BE5\u4F1A\u8BDD\u6CA1\u6709\u8BB0\u5F55\u5DE5\u4F5C\u76EE\u5F55");
        }
        cwdCandidate = agent.cwd;
      }
      if (cwdCandidate === void 0) throw new Error("\u8BE5\u4F1A\u8BDD\u6CA1\u6709\u8BB0\u5F55\u5DE5\u4F5C\u76EE\u5F55");
      const cwd = await this.workspacePolicy.resolve(cwdCandidate, roots);
      const owner = this.sessionOwners.get(sessionId);
      if (owner !== void 0 && owner !== chatId) {
        return { ok: false, message: SESSION_OWNED_TEXT };
      }
      let workspace = visible.find((item) => item.id === summary?.workspaceId);
      if (workspace === void 0) workspace = visible.find((item) => samePath(item.path, cwd));
      if (workspace === void 0) {
        const registryList = all.find((item) => samePath(item.path, cwd));
        workspace = registryList === void 0 ? await this.runtime.ensureWorkspace?.(cwd) : registryList;
      }
      await this.store.put(chatId, {
        sessionId,
        cwd,
        ...workspace === void 0 ? {} : { workspaceId: workspace.id },
        updatedAt: this.now()
      });
      await this.runtime.attachSessionToWorkspace?.(sessionId, cwd).catch(() => void 0);
      this.runtime.setApprovalBinding?.(chatId, sessionId);
      this.requestConsoleUpdate(chatId);
      this.stopRunningWatch(chatId, "\u5DF2\u5207\u6362\u4F1A\u8BDD\uFF0C\u505C\u6B62\u540C\u6B65\u4E0A\u4E00\u4E2A\u4F1A\u8BDD\u7684\u8FDB\u5EA6\u3002");
      this.watchRunningSession(chatId, sessionId);
      await this.sendWelcomeOnce(chatId);
      const title = summary?.title ?? sessionId;
      return {
        ok: true,
        message: `\u2705 \u5DF2\u5207\u6362\u5230\u4F1A\u8BDD ${title}
Session: ${sessionId}
\u5DE5\u4F5C\u76EE\u5F55: ${cwd}${workspace === void 0 ? "" : `
\u9879\u76EE: ${workspace.title}`}`
      };
    } catch (error) {
      return { ok: false, message: errorMessage3(error) };
    }
  }
  async handleTasks(message2) {
    if (this.taskManager === void 0) {
      await this.reply(message2.messageId, "\u4EFB\u52A1\u8DDF\u8E2A\u672A\u542F\u7528\u3002");
      return;
    }
    const tasks = this.taskManager.listRecent(10, message2.chatId);
    if (tasks.length === 0) {
      await this.reply(message2.messageId, "\u6682\u65E0\u4EFB\u52A1\u8BB0\u5F55\u3002");
      return;
    }
    const now = this.now();
    const lines = ["\u6700\u8FD1\u4EFB\u52A1\uFF1A"];
    for (const task of tasks) {
      const summary = (task.summary ?? task.error ?? task.prompt).replace(/\s+/g, " ").slice(0, 80);
      lines.push(
        `${task.taskId} \xB7 ${TASK_STATUS_LABELS[task.status]} \xB7 ${durationText(task, now)} \xB7 ${summary}`
      );
    }
    lines.push("\u53D1\u9001 /task <taskId> \u67E5\u770B\u4EFB\u52A1\u8BE6\u60C5\u3002");
    await this.reply(message2.messageId, lines.join("\n"));
  }
  async handleTask(message2, taskId) {
    if (this.taskManager === void 0) {
      await this.reply(message2.messageId, "\u4EFB\u52A1\u8DDF\u8E2A\u672A\u542F\u7528\u3002");
      return;
    }
    const task = this.taskManager.get(taskId);
    if (task === void 0 || task.chatId !== message2.chatId) {
      await this.reply(message2.messageId, `\u672A\u627E\u5230\u4EFB\u52A1 ${taskId}\u3002`);
      return;
    }
    const lines = [
      `\u4EFB\u52A1\uFF1A${task.taskId}`,
      `\u72B6\u6001\uFF1A${TASK_STATUS_LABELS[task.status]}`,
      `\u4F1A\u8BDD\uFF1A${task.sessionId}`,
      `\u521B\u5EFA\uFF1A${new Date(task.createdAt).toISOString()}`,
      `\u8017\u65F6\uFF1A${durationText(task, this.now())}`,
      `\u8BF7\u6C42\uFF1A${task.prompt}`
    ];
    if (task.feishuTaskGuid !== void 0) {
      lines.push(`\u98DE\u4E66\u4EFB\u52A1\uFF1Ahttps://applink.feishu.cn/client/todo/detail?guid=${encodeURIComponent(task.feishuTaskGuid)}`);
    }
    if (task.summary !== void 0) lines.push(`\u6458\u8981\uFF1A${task.summary}`);
    if (task.error !== void 0) lines.push(`\u9519\u8BEF\uFF1A${task.error}`);
    await this.reply(message2.messageId, lines.join("\n"));
  }
  async reactBestEffort(messageId) {
    try {
      await this.messaging.reactOnIt(messageId);
    } catch (error) {
      this.logger.warn(`feishu-bridge: receipt reaction failed: ${errorMessage3(error)}`);
    }
  }
  async reply(messageId, text) {
    try {
      await this.messaging.replyText(messageId, text);
    } catch (error) {
      this.logger.error(`feishu-bridge: failed to send reply: ${errorMessage3(error)}`);
    }
  }
};

// src/router/workspace-policy.ts
import { homedir as homedir2 } from "os";
import { isAbsolute as isAbsolute2, join as join3, relative, resolve as resolvePath, sep as sep2 } from "path";
import { realpath, stat as stat2 } from "fs/promises";
function expandHome(input) {
  if (input === "~") return homedir2();
  if (input.startsWith("~/") || input.startsWith("~\\")) return join3(homedir2(), input.slice(2));
  return input;
}
function isWithin(root, candidate) {
  const rel = relative(root, candidate);
  return rel === "" || !isAbsolute2(rel) && rel !== ".." && !rel.startsWith(`..${sep2}`);
}
var WorkspacePolicy = class {
  defaultRoot;
  configuredRoots;
  strictList;
  constructor(options) {
    this.defaultRoot = resolvePath(expandHome(options.defaultCwd));
    this.configuredRoots = [this.defaultRoot, ...(options.allowedWorkspaces ?? []).map((root) => resolvePath(expandHome(root)))];
    this.strictList = (options.allowedWorkspaces ?? []).length > 0;
  }
  async resolve(input, registeredRoots = []) {
    const trimmed = input.trim();
    if (trimmed.length === 0) throw new Error("\u76EE\u5F55\u4E0D\u80FD\u4E3A\u7A7A");
    const expanded = expandHome(trimmed);
    const candidate = isAbsolute2(expanded) ? resolvePath(expanded) : resolvePath(this.defaultRoot, expanded);
    let realCandidate;
    try {
      realCandidate = await realpath(candidate);
    } catch {
      throw new Error(`\u76EE\u5F55\u4E0D\u5B58\u5728\uFF1A${candidate}`);
    }
    const info = await stat2(realCandidate);
    if (!info.isDirectory()) throw new Error(`\u4E0D\u662F\u76EE\u5F55\uFF1A${realCandidate}`);
    const roots = await this.realRoots(this.strictList ? [] : registeredRoots);
    if (!roots.some((root) => isWithin(root, realCandidate))) {
      throw new Error(`\u76EE\u5F55\u4E0D\u5728\u5141\u8BB8\u7684 workspace \u5185\uFF1A${realCandidate}`);
    }
    return realCandidate;
  }
  async isAllowed(input, registeredRoots = []) {
    try {
      await this.resolve(input, registeredRoots);
      return true;
    } catch {
      return false;
    }
  }
  async realRoots(additionalRoots) {
    const resolved = [];
    for (const root of [...this.configuredRoots, ...additionalRoots.map(expandHome)]) {
      try {
        const real = await realpath(root.startsWith("~") || /^[A-Za-z]:|^[\\/]/.test(root) ? root : resolvePath(root));
        if ((await stat2(real)).isDirectory() && !resolved.includes(real)) resolved.push(real);
      } catch {
      }
    }
    if (resolved.length === 0) throw new Error("\u6CA1\u6709\u53EF\u7528\u7684\u5141\u8BB8\u5DE5\u4F5C\u76EE\u5F55");
    return resolved;
  }
};

// src/bridge/bridge.ts
function createBridge(options) {
  const workspacePolicy = options.workspacePolicy ?? new WorkspacePolicy({
    defaultCwd: options.config.defaultCwd,
    allowedWorkspaces: options.config.allowedWorkspaces
  });
  const router = new SessionRouter({
    runtime: options.runtime,
    messaging: options.messaging,
    store: options.store,
    workspacePolicy,
    defaultCwd: options.config.defaultCwd,
    streaming: options.config.streaming,
    streamThrottleMs: options.config.streamThrottleMs,
    ...options.taskManager === void 0 ? {} : { taskManager: options.taskManager },
    ...options.notifyThresholdMs === void 0 ? {} : { notifyThresholdMs: options.notifyThresholdMs },
    ...options.logger === void 0 ? {} : { logger: options.logger },
    ...options.now === void 0 ? {} : { now: options.now },
    ...options.console === void 0 ? {} : { console: options.console },
    ...options.pairing === void 0 ? {} : { pairing: options.pairing },
    ...options.feishuTasks === void 0 ? {} : { feishuTasks: options.feishuTasks },
    ...options.questions === void 0 ? {} : { questions: options.questions },
    ...options.welcomeStore === void 0 ? {} : { welcomeStore: options.welcomeStore },
    ...options.diagnostics === void 0 ? {} : { diagnostics: options.diagnostics },
    autoSendFiles: options.config.autoSendFiles
  });
  const gateway = new MessageGateway({
    allowUsers: options.config.allowUsers,
    ...options.pairing === void 0 ? {} : {
      isPairedUser: (openId) => options.pairing.isPaired(openId),
      isPairingActive: () => options.pairing.isActive()
    },
    ...options.logger === void 0 ? {} : { logger: options.logger },
    ...options.dedupe === void 0 ? {} : { dedupe: options.dedupe },
    onMessage: (message2) => router.handleMessage(message2)
  });
  return { gateway, router, workspacePolicy };
}

// src/bridge/dsh-agent-runtime.ts
import { randomUUID as randomUUID3 } from "crypto";
import { basename as basename2 } from "path";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { extractTextContent } from "@deepseek-ai/dsh-llm/message";
function recordOf(value) {
  return typeof value === "object" && value !== null ? value : void 0;
}
function toAgentSkill(value, requireUserInvocable) {
  const record = recordOf(value);
  if (record === void 0 || typeof record.name !== "string") return void 0;
  if (requireUserInvocable) {
    const invocation = recordOf(record.invocation);
    if (invocation !== void 0 && invocation.userInvocable === false) return void 0;
  }
  return {
    name: record.name,
    description: typeof record.description === "string" ? record.description : "",
    ...typeof record.whenToUse === "string" ? { whenToUse: record.whenToUse } : {},
    ...typeof record.path === "string" ? { path: record.path } : {}
  };
}
function errorOf(value) {
  if (value instanceof Error) return value;
  const message2 = recordOf(value)?.message;
  if (typeof message2 === "string" && message2.length > 0) return new Error(message2);
  return new Error(String(value));
}
function normalizedPath(path) {
  if (path === void 0 || path.length === 0) return void 0;
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}
function workspaceDirectory(registry, workspace) {
  if (typeof workspace.path === "string" && workspace.path.length > 0) return workspace.path;
  const environmentId = workspace.defaultEnvironmentId;
  if (environmentId !== void 0 && environmentId.length > 0) {
    try {
      const directory = registry?.environments?.mainDirectory(environmentId);
      if (typeof directory === "string" && directory.length > 0) return directory;
    } catch {
    }
  }
  return void 0;
}
function extractTitleObservation(value) {
  const record = recordOf(value);
  if (record === void 0) return void 0;
  const candidate = record.title;
  if (typeof candidate === "string" && candidate.length > 0) {
    const updatedAt = typeof record.updatedAt === "number" ? record.updatedAt : void 0;
    return { title: candidate, ...updatedAt === void 0 ? {} : { updatedAt } };
  }
  const nested = recordOf(candidate);
  if (nested !== void 0 && typeof nested.title === "string" && nested.title.length > 0) {
    const updatedAt = typeof nested.updatedAt === "number" ? nested.updatedAt : void 0;
    return { title: nested.title, ...updatedAt === void 0 ? {} : { updatedAt } };
  }
  return void 0;
}
function promptOutcomeFromEvents(events, baselineSeq) {
  const fresh = events.filter((event) => event.seq > baselineSeq);
  const producedFiles = extractProducedFilePaths(fresh);
  const fileField = producedFiles.length > 0 ? { files: producedFiles } : {};
  const lastTurnEnd = fresh.findLast((event) => event.type === "turn/end");
  const reason = recordOf(recordOf(lastTurnEnd?.data)?.reason);
  if (reason !== void 0) {
    if (reason.kind === "aborted" || reason.kind === "interrupted") {
      const cause = recordOf(reason.reason)?.kind;
      return typeof cause === "string" ? { kind: "cancelled", reason: cause } : { kind: "cancelled" };
    }
    if (reason.kind === "error") {
      const message2 = recordOf(reason.error)?.message;
      return {
        kind: "failed",
        message: typeof message2 === "string" && message2.length > 0 ? message2 : "Agent turn failed"
      };
    }
    if (reason.kind === "blocked") return { kind: "failed", message: "Agent turn was blocked" };
  }
  for (let index = fresh.length - 1; index >= 0; index--) {
    const event = fresh[index];
    if (event.type !== "assistant/message") continue;
    const content = recordOf(recordOf(event.data)?.message)?.content;
    if (!Array.isArray(content)) continue;
    const text = extractTextContent(content, { separator: "\n", trim: true });
    if (text.length > 0) return { kind: "completed", text, ...fileField };
  }
  return { kind: "empty", ...fileField };
}
function turnNumberOf(event) {
  const turn = recordOf(event?.data)?.turn;
  return typeof turn === "number" && Number.isFinite(turn) ? turn : void 0;
}
function promptOutcomeForMessage(events, baselineSeq, messageId) {
  const fresh = events.filter((event) => event.seq > baselineSeq);
  const userIndex = fresh.findIndex((event) => event.type === "user/message" && recordOf(event.data)?.id === messageId);
  if (userIndex === -1) return { kind: "cancelled", reason: "not-admitted" };
  let startIndex = -1;
  let turn;
  for (let index = userIndex; index >= 0; index--) {
    const candidate = fresh[index];
    if (candidate.type !== "turn/start") continue;
    const candidateTurn = turnNumberOf(candidate);
    if (candidateTurn !== void 0) {
      startIndex = index;
      turn = candidateTurn;
      break;
    }
  }
  if (startIndex === -1 || turn === void 0) {
    const slice = fresh.slice(userIndex);
    const firstSeq = slice[0]?.seq;
    return promptOutcomeFromEvents(slice, firstSeq === void 0 ? baselineSeq : firstSeq - 1);
  }
  let endIndex = fresh.length - 1;
  for (let index = userIndex; index < fresh.length; index++) {
    const candidate = fresh[index];
    if (index > startIndex && candidate.type === "turn/start") {
      const candidateTurn = turnNumberOf(candidate);
      if (candidateTurn !== void 0 && candidateTurn !== turn) {
        endIndex = index - 1;
        break;
      }
    }
    if (candidate.type === "turn/end" && turnNumberOf(candidate) === turn) {
      endIndex = index;
      break;
    }
  }
  return promptOutcomeFromEvents(fresh.slice(startIndex, endIndex + 1), -1);
}
function messageTurnStatus(events, baselineSeq, messageId) {
  const fresh = events.filter((event) => event.seq > baselineSeq);
  const userIndex = fresh.findIndex((event) => event.type === "user/message" && recordOf(event.data)?.id === messageId);
  if (userIndex === -1) return "not-admitted";
  let turn;
  for (let index = userIndex; index >= 0; index--) {
    const candidate = fresh[index];
    if (candidate.type !== "turn/start") continue;
    turn = turnNumberOf(candidate);
    if (turn !== void 0) break;
  }
  if (turn === void 0) return "active";
  for (let index = userIndex; index < fresh.length; index++) {
    const candidate = fresh[index];
    if (candidate.type === "turn/end" && turnNumberOf(candidate) === turn) return "ended";
    if (index > userIndex && candidate.type === "turn/start") {
      const nextTurn = turnNumberOf(candidate);
      if (nextTurn !== void 0 && nextTurn !== turn) return "ended";
    }
  }
  return "active";
}
function activeTurnForMessage(events, baselineSeq, messageId) {
  const fresh = events.filter((event) => event.seq > baselineSeq);
  const userIndex = fresh.findIndex((event) => event.type === "user/message" && recordOf(event.data)?.id === messageId);
  if (userIndex === -1) return void 0;
  let turn;
  for (let index = userIndex; index >= 0; index--) {
    const candidate = fresh[index];
    if (candidate.type !== "turn/start") continue;
    turn = turnNumberOf(candidate);
    if (turn !== void 0) break;
  }
  if (turn === void 0) return void 0;
  let ended = false;
  for (let index = userIndex; index < fresh.length; index++) {
    const candidate = fresh[index];
    if (candidate.type === "turn/end" && turnNumberOf(candidate) === turn) ended = true;
    if (index > userIndex && candidate.type === "turn/start") {
      const next = turnNumberOf(candidate);
      if (next !== void 0 && next !== turn) ended = true;
    }
  }
  return { turn, ended };
}
function activeTurnFromEvents(events) {
  const ended = /* @__PURE__ */ new Set();
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event.type === "turn/end") {
      const endedTurn = turnNumberOf(event);
      if (endedTurn !== void 0) ended.add(endedTurn);
      continue;
    }
    if (event.type !== "turn/start") continue;
    const turn = turnNumberOf(event);
    if (turn === void 0 || ended.has(turn)) continue;
    return {
      turn,
      startSeq: event.seq,
      ...typeof event.time === "number" ? { startedAt: event.time } : {}
    };
  }
  return void 0;
}
function turnOutcomeForTurn(events, turn) {
  let startIndex = -1;
  for (let index = 0; index < events.length; index++) {
    const event = events[index];
    if (event.type === "turn/start" && turnNumberOf(event) === turn) startIndex = index;
  }
  if (startIndex === -1) return { kind: "empty" };
  let endIndex = events.length - 1;
  for (let index = startIndex + 1; index < events.length; index++) {
    const event = events[index];
    if (event.type === "turn/start") {
      const nextTurn = turnNumberOf(event);
      if (nextTurn !== void 0 && nextTurn !== turn) {
        endIndex = index - 1;
        break;
      }
    }
    if (event.type === "turn/end" && turnNumberOf(event) === turn) {
      endIndex = index;
      break;
    }
  }
  return promptOutcomeFromEvents(events.slice(startIndex, endIndex + 1), -1);
}
function assistantTextFromEvent(event) {
  const content = recordOf(recordOf(event.data)?.message)?.content;
  if (!Array.isArray(content)) return void 0;
  const text = extractTextContent(content, { separator: "\n", trim: true });
  return text.length > 0 ? text : void 0;
}
function reasoningFromStream(stream) {
  if (!Array.isArray(stream)) return "";
  let text = "";
  for (const record of stream) {
    const item = recordOf(record);
    if (item === void 0) continue;
    if (item.type === "reasoning-chunks" && Array.isArray(item.texts)) {
      text += item.texts.filter((part) => typeof part === "string").join("");
    } else if (item.type === "chunk") {
      const chunk = recordOf(item.chunk);
      if (chunk?.type === "reasoning-delta" && typeof chunk.text === "string") text += chunk.text;
    }
  }
  return text;
}
function seedProgressFromTurn(events, turn, progress) {
  let answer;
  let reasoning = "";
  for (const event of events) {
    if (event.type !== "assistant/message" || turnNumberOf(event) !== turn) continue;
    const text = assistantTextFromEvent(event);
    if (text !== void 0) answer = text;
    reasoning += reasoningFromStream(recordOf(event.data)?.stream);
  }
  if (answer !== void 0) progress.answer = answer;
  if (reasoning.length > 0) progress.reasoning = reasoning;
}
function summaryFromArguments(value) {
  if (typeof value !== "string") return void 0;
  const summary = value.replace(/\s+/g, " ").trim();
  return summary.length === 0 ? void 0 : summary.slice(0, 200);
}
function parsedArguments(value) {
  if (typeof value === "string") {
    try {
      return recordOf(JSON.parse(value));
    } catch {
      return void 0;
    }
  }
  return recordOf(value);
}
function summaryForTool(name2, value) {
  if (name2 === "run_code") {
    const description = parsedArguments(value)?.description;
    if (typeof description === "string") return summaryFromArguments(description);
  }
  if (typeof value === "string") return summaryFromArguments(value);
  if (value === void 0 || value === null) return void 0;
  try {
    return summaryFromArguments(JSON.stringify(value));
  } catch {
    return void 0;
  }
}
function syncProgressTools(events, baselineSeq, turn, tools) {
  for (const event of events) {
    if (event.seq <= baselineSeq) continue;
    const data = recordOf(event.data);
    if (data === void 0) continue;
    if (event.type === "tool/ptc-dispatch-start" || event.type === "tool/ptc-dispatch") {
      const parentCallId = typeof data.parentCallId === "string" ? data.parentCallId : void 0;
      const subCallId = typeof data.subCallId === "string" ? data.subCallId : void 0;
      if (parentCallId === void 0 || subCallId === void 0 || !tools.has(parentCallId)) continue;
      const existing = tools.get(subCallId);
      const name2 = typeof data.name === "string" ? data.name : existing?.name ?? "tool";
      const summary = summaryForTool(name2, data.arguments);
      if (event.type === "tool/ptc-dispatch-start") {
        if (existing?.status === "completed" || existing?.status === "failed") continue;
        tools.set(subCallId, {
          id: subCallId,
          name: name2,
          status: "running",
          ...summary === void 0 ? {} : { summary }
        });
      } else {
        const view = {
          id: subCallId,
          name: name2,
          status: data.isError === true ? "failed" : "completed"
        };
        if (summary !== void 0) view.summary = summary;
        else if (existing?.summary !== void 0) view.summary = existing.summary;
        tools.set(subCallId, view);
      }
      continue;
    }
    if (turnNumberOf(event) !== turn) continue;
    if (event.type === "tool/call") {
      const id = typeof data.callId === "string" ? data.callId : void 0;
      if (id === void 0) continue;
      const existing = tools.get(id);
      const name2 = typeof data.name === "string" ? data.name : existing?.name ?? "tool";
      const summary = summaryForTool(name2, data.arguments);
      tools.set(id, {
        id,
        name: name2,
        status: existing?.status === "running" || existing === void 0 ? "running" : existing.status,
        ...summary === void 0 ? {} : { summary }
      });
    } else if (event.type === "tool/result") {
      const message2 = recordOf(data.message);
      const id = typeof message2?.toolCallId === "string" ? message2.toolCallId : typeof data.callId === "string" ? data.callId : void 0;
      if (id === void 0) continue;
      const existing = tools.get(id);
      tools.set(id, {
        id,
        name: existing?.name ?? "tool",
        status: data.error === void 0 ? "completed" : "failed",
        ...existing?.summary === void 0 ? {} : { summary: existing.summary }
      });
    }
  }
}
function findToolArguments(events, callId) {
  let found;
  for (const event of events) {
    const data = recordOf(event.data);
    if (data === void 0) continue;
    if (event.type === "tool/call") {
      if (data.callId === callId && typeof data.arguments === "string") found = data.arguments;
      continue;
    }
    if (event.type !== "tool/ptc-dispatch-start" && event.type !== "tool/ptc-dispatch") continue;
    if (data.subCallId !== callId || data.arguments === void 0) continue;
    if (typeof data.arguments === "string") {
      found = data.arguments;
    } else {
      try {
        found = JSON.stringify(data.arguments);
      } catch {
      }
    }
  }
  return found;
}
function latestTodoList(events, baselineSeq) {
  let latest;
  for (const event of events) {
    if (event.seq <= baselineSeq || event.type !== "todo/write") continue;
    const todos = recordOf(event.data)?.todos;
    if (!Array.isArray(todos)) continue;
    const items = [];
    for (const item of todos) {
      const record = recordOf(item);
      if (record === void 0 || typeof record.content !== "string") continue;
      const status = record.status === "completed" || record.status === "in_progress" ? record.status : "pending";
      items.push({ content: record.content, status });
    }
    latest = items;
  }
  return latest;
}
async function callNextApproval(next) {
  if (typeof next !== "function") return "unavailable";
  return await next();
}
var DshAgentRuntime = class {
  agents;
  sessionController;
  workspaceRegistry;
  sessionQuery;
  serviceLookup;
  generateSessionId;
  validateModel;
  approvalHandler;
  approvalMode;
  views = /* @__PURE__ */ new WeakMap();
  raws = /* @__PURE__ */ new WeakMap();
  activePrompts = /* @__PURE__ */ new WeakMap();
  approvalChatBySession = /* @__PURE__ */ new Map();
  boundSessionByChat = /* @__PURE__ */ new Map();
  persistentApprovalDisposers = /* @__PURE__ */ new Map();
  persistentApprovalRaw = /* @__PURE__ */ new Map();
  rootEventDisposers = [];
  constructor(options) {
    this.agents = options.agents;
    this.sessionController = options.sessionController;
    this.workspaceRegistry = options.workspaceRegistry;
    this.sessionQuery = options.sessionQuery;
    this.serviceLookup = options.serviceLookup;
    this.generateSessionId = options.generateSessionId ?? (() => `session-${randomUUID3()}`);
    this.validateModel = options.validateModel;
    this.approvalHandler = options.approvalHandler;
    this.approvalMode = options.approvalMode ?? "feishu-first";
    if (options.rootEvents !== void 0 && typeof options.rootEvents.on === "function") {
      const rootEvents = options.rootEvents;
      const created = rootEvents.on("agent/created", (payload) => {
        const raw = recordOf(payload)?.agent ?? payload;
        const record = recordOf(raw);
        if (record !== void 0 && typeof record.id === "string") {
          this.ensurePersistentApproval(raw);
        }
      });
      if (typeof created === "function") this.rootEventDisposers.push(created);
      const disposed = rootEvents.on("agent/disposed", (payload) => {
        const raw = recordOf(payload)?.agent ?? payload;
        const id = recordOf(raw)?.id;
        if (typeof id === "string") this.removePersistentApproval(id);
      });
      if (typeof disposed === "function") this.rootEventDisposers.push(disposed);
    }
  }
  /** Resolve optional DSH services at call time so a later provider activation cannot leave the bridge degraded. */
  refreshOptionalServices() {
    if (this.serviceLookup === void 0) return;
    this.sessionController = this.serviceLookup("sessionController");
    this.workspaceRegistry = this.serviceLookup("workspaceRegistry");
    this.sessionQuery = this.serviceLookup("sessionQuery");
  }
  /** Wrap a live DSH Agent in the stable view the router consumes. */
  asRoutedAgent(raw) {
    const existing = this.views.get(raw);
    if (existing !== void 0) return existing;
    const view = {
      get id() {
        return raw.id;
      },
      get status() {
        return raw.status;
      },
      get cwd() {
        return raw.session.header.cwd;
      },
      model: { current: () => raw.model.current() }
    };
    this.views.set(raw, view);
    this.raws.set(view, raw);
    return view;
  }
  /** Route approvals of this chat's currently bound session to this plugin (even for Desktop-started turns). */
  setApprovalBinding(chatId, sessionId) {
    const previous = this.boundSessionByChat.get(chatId);
    if (previous !== void 0 && previous !== sessionId) {
      this.boundSessionByChat.delete(chatId);
      if (this.approvalChatBySession.get(previous) === chatId) {
        this.approvalChatBySession.delete(previous);
        this.removePersistentApproval(previous);
      }
    }
    if (sessionId === void 0) return;
    const previousChat = this.approvalChatBySession.get(sessionId);
    if (previousChat !== void 0 && previousChat !== chatId) {
      this.boundSessionByChat.delete(previousChat);
    }
    this.boundSessionByChat.set(chatId, sessionId);
    this.approvalChatBySession.set(sessionId, chatId);
    const raw = this.agents.get(sessionId);
    if (raw !== void 0) this.ensurePersistentApproval(raw);
  }
  /** Remove all plugin-owned agent approval listeners and root event hooks. */
  dispose() {
    for (const sessionId of [...this.persistentApprovalDisposers.keys()]) {
      this.removePersistentApproval(sessionId);
    }
    for (const dispose of this.rootEventDisposers.splice(0)) {
      try {
        dispose();
      } catch {
      }
    }
    this.approvalChatBySession.clear();
    this.boundSessionByChat.clear();
  }
  ensurePersistentApproval(raw) {
    if (this.approvalHandler === void 0 || raw.ctx === void 0) return;
    if (this.persistentApprovalDisposers.has(raw.id)) {
      if (this.persistentApprovalRaw.get(raw.id) === raw) return;
      this.removePersistentApproval(raw.id);
    }
    const handler = this.approvalHandler;
    const disposer = raw.ctx.on("approval/request", async (request, next) => {
      const req = recordOf(request);
      if (req === void 0) return await callNextApproval(next);
      const chatId = this.approvalChatBySession.get(raw.id);
      if (chatId === void 0) return await callNextApproval(next);
      const toolName = typeof req.toolName === "string" ? req.toolName : "tool";
      const callId = typeof req.callId === "string" ? req.callId : void 0;
      const callArguments = callId === void 0 ? void 0 : findToolArguments(raw.session.snapshotEvents(), callId);
      const argumentsSummary = callArguments === void 0 ? void 0 : summaryForTool(toolName, callArguments);
      const reason = typeof req.reason === "string" ? req.reason : void 0;
      const signal = req.signal instanceof AbortSignal ? req.signal : void 0;
      return await handler({
        chatId,
        toolName,
        ...callId === void 0 ? {} : { callId },
        ...reason === void 0 ? {} : { reason },
        ...argumentsSummary === void 0 ? {} : { argumentsSummary },
        ...signal === void 0 ? {} : { signal },
        ...this.approvalMode === "race" && typeof next === "function" ? { competingDecision: () => callNextApproval(next) } : {}
      });
    });
    if (typeof disposer === "function") {
      this.persistentApprovalDisposers.set(raw.id, disposer);
      this.persistentApprovalRaw.set(raw.id, raw);
    }
  }
  removePersistentApproval(sessionId) {
    const dispose = this.persistentApprovalDisposers.get(sessionId);
    if (dispose === void 0) return;
    this.persistentApprovalDisposers.delete(sessionId);
    this.persistentApprovalRaw.delete(sessionId);
    try {
      dispose();
    } catch {
    }
  }
  async createAgent(cwd, workspaceId) {
    this.refreshOptionalServices();
    if (this.sessionController !== void 0) {
      let resolvedWorkspaceId = workspaceId;
      if (this.workspaceRegistry !== void 0) {
        resolvedWorkspaceId = void 0;
        try {
          let workspace = workspaceId === void 0 ? void 0 : this.workspaceRegistry.list().find((item) => item.id === workspaceId);
          if (workspace === void 0 || normalizedPath(workspaceDirectory(this.workspaceRegistry, workspace)) !== normalizedPath(cwd)) {
            workspace = await this.workspaceRegistry.create(cwd, basename2(cwd));
          }
          resolvedWorkspaceId = workspace?.id;
        } catch {
        }
      }
      const created = await this.sessionController.create(
        resolvedWorkspaceId === void 0 ? { cwd } : { workspaceId: resolvedWorkspaceId }
      );
      const resolved = await this.sessionController.resolveAgent(created.sessionId);
      if ("error" in resolved) throw errorOf(resolved.error);
      return this.asRoutedAgent(resolved.agent);
    }
    const handle = await this.agents.create({
      sessionId: this.generateSessionId(),
      meta: { cwd }
    });
    return this.asRoutedAgent(handle.agent);
  }
  async listWorkspaces() {
    this.refreshOptionalServices();
    if (this.workspaceRegistry === void 0) return [];
    try {
      const summaries = [];
      for (const workspace of this.workspaceRegistry.list()) {
        const path = workspaceDirectory(this.workspaceRegistry, workspace);
        if (path === void 0) continue;
        summaries.push({
          id: workspace.id,
          title: workspace.title || basename2(path),
          path,
          ...workspace.sessionIds === void 0 ? {} : { sessionIds: [...workspace.sessionIds] }
        });
      }
      return summaries;
    } catch {
      return [];
    }
  }
  async listSkills(options = {}) {
    const signal = new AbortController().signal;
    const sessionId = options.sessionId;
    if (sessionId !== void 0) {
      const catalog = this.serviceLookup?.("sessionSkillCatalog");
      if (typeof catalog?.list === "function") {
        try {
          const result = await catalog.list({ sessionId }, signal);
          if (Array.isArray(result?.skills)) {
            return result.skills.map((item) => toAgentSkill(item, false)).filter((item) => item !== void 0);
          }
        } catch {
        }
      }
    }
    const registry = this.serviceLookup?.("skills");
    if (typeof registry?.list === "function") {
      try {
        const list = await registry.list({
          ...options.cwd === void 0 ? {} : { cwd: options.cwd },
          signal
        });
        if (Array.isArray(list)) {
          return list.map((item) => toAgentSkill(item, true)).filter((item) => item !== void 0);
        }
      } catch {
      }
    }
    return [];
  }
  isAgentTeamEnabled(agent) {
    try {
      const raw = this.rawOf(agent);
      const service = this.serviceLookup?.("agentTeams");
      if (typeof service?.isEnabled !== "function") return void 0;
      return service.isEnabled(raw) === true;
    } catch {
      return void 0;
    }
  }
  async setAgentTeamEnabled(agent, enabled) {
    const raw = this.rawOf(agent);
    const service = this.serviceLookup?.("agentTeams");
    if (typeof service?.setEnabled !== "function") {
      throw new Error("\u5F53\u524D DSH \u672A\u52A0\u8F7D\u667A\u80FD\u4F53\u56E2\u961F\u670D\u52A1\uFF08ctx.agentTeams \u4E0D\u53EF\u7528\uFF09");
    }
    await service.setEnabled(raw, enabled);
    return this.isAgentTeamEnabled(agent) ?? enabled;
  }
  async ensureWorkspace(cwd, title) {
    this.refreshOptionalServices();
    if (this.workspaceRegistry === void 0) return void 0;
    try {
      const workspace = await this.workspaceRegistry.create(cwd, title ?? basename2(cwd));
      const path = workspaceDirectory(this.workspaceRegistry, workspace) ?? cwd;
      return {
        id: workspace.id,
        title: workspace.title || basename2(path),
        path,
        ...workspace.sessionIds === void 0 ? {} : { sessionIds: [...workspace.sessionIds] }
      };
    } catch {
      return void 0;
    }
  }
  async attachSessionToWorkspace(sessionId, cwd) {
    this.refreshOptionalServices();
    if (this.workspaceRegistry === void 0) return void 0;
    try {
      const workspace = await this.findWorkspaceByPath(cwd);
      if (workspace === void 0) return void 0;
      if (workspace.sessionIds !== void 0 && !workspace.sessionIds.includes(sessionId)) {
        await workspace.attachSession?.(sessionId);
      }
      return workspace.id;
    } catch {
      return void 0;
    }
  }
  /** Find the workspace whose main directory is `cwd` (DSH 0.4 canonical lookup, else ordered scan). */
  async findWorkspaceByPath(cwd) {
    const registry = this.workspaceRegistry;
    if (registry === void 0) return void 0;
    if (typeof registry.resolveByPath === "function") {
      try {
        const resolved = await registry.resolveByPath(cwd);
        if (resolved !== void 0) return resolved;
      } catch {
      }
    }
    const target = normalizedPath(cwd);
    if (target === void 0) return void 0;
    return registry.list().find((item) => normalizedPath(workspaceDirectory(registry, item)) === target);
  }
  async resumeAgent(sessionId) {
    this.refreshOptionalServices();
    const live = this.agents.get(sessionId);
    if (live !== void 0) return this.asRoutedAgent(live);
    if (this.sessionController !== void 0) {
      const resolved = await this.sessionController.resolveAgent(sessionId);
      if ("error" in resolved) throw errorOf(resolved.error);
      return this.asRoutedAgent(resolved.agent);
    }
    const handle = await this.agents.resume({ resumeSessionId: sessionId });
    return this.asRoutedAgent(handle.agent);
  }
  getLiveAgent(sessionId) {
    const raw = this.agents.get(sessionId);
    return raw === void 0 ? void 0 : this.asRoutedAgent(raw);
  }
  /**
   * Follow the turn that is already running on a live agent (for example a
   * Desktop-started main-session task) without submitting any new prompt.
   * Returns undefined when the agent is idle, has no visible active turn, or
   * exposes no live event context.
   */
  observeRunning(agent, observer) {
    const raw = this.rawOf(agent);
    if (raw.status !== "running" || raw.ctx === void 0) return void 0;
    const initialEvents = raw.session.snapshotEvents();
    const active = activeTurnFromEvents(initialEvents);
    if (active === void 0) return void 0;
    const { turn, startSeq } = active;
    const tools = /* @__PURE__ */ new Map();
    syncProgressTools(initialEvents, startSeq - 1, turn, tools);
    const progress = { answer: "", reasoning: "", tools: [...tools.values()] };
    const todos = latestTodoList(initialEvents, -1);
    if (todos !== void 0) progress.todos = todos;
    seedProgressFromTurn(initialEvents, turn, progress);
    let settled = false;
    let streamTurn;
    const disposers = [];
    let resolveDone;
    const done = new Promise((resolve3) => {
      resolveDone = resolve3;
    });
    const disposeListeners = () => {
      for (const dispose of disposers.splice(0)) {
        try {
          dispose();
        } catch {
        }
      }
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      disposeListeners();
      resolveDone(turnOutcomeForTurn(raw.session.snapshotEvents(), turn));
    };
    const stop = () => {
      if (settled) return;
      settled = true;
      disposeListeners();
      resolveDone({ kind: "cancelled", reason: "watch-stopped" });
    };
    const emit = () => {
      if (settled) return;
      observer?.onUpdate?.({
        answer: progress.answer,
        reasoning: progress.reasoning,
        tools: [...tools.values()],
        ...progress.todos === void 0 ? {} : { todos: progress.todos }
      });
    };
    const eventDisposer = raw.ctx.on("session/event", (sessionArg, eventArg) => {
      if (settled) return;
      const appended = recordOf(eventArg) ?? recordOf(sessionArg);
      if (appended === void 0) return;
      const event = appended;
      if (typeof event.seq !== "number" || typeof event.type !== "string") return;
      const eventTurn = turnNumberOf(event);
      if (event.type === "turn/end" && eventTurn === turn) {
        finish();
        return;
      }
      const isPtcDispatch = event.type === "tool/ptc-dispatch-start" || event.type === "tool/ptc-dispatch";
      if (eventTurn !== turn && !isPtcDispatch) return;
      if (event.type === "tool/call" || event.type === "tool/result" || isPtcDispatch) {
        syncProgressTools([event], -1, turn, tools);
        progress.tools = [...tools.values()];
        emit();
      } else if (event.type === "todo/write") {
        const updated = latestTodoList([event], -1);
        if (updated !== void 0) progress.todos = updated;
        emit();
      }
    });
    if (typeof eventDisposer === "function") disposers.push(eventDisposer);
    const streamDisposer = raw.ctx.on("agent/assistant-stream", (payload) => {
      if (settled) return;
      const frame = recordOf(recordOf(payload)?.frame);
      if (frame === void 0) return;
      if (frame.type === "start") {
        streamTurn = typeof frame.turn === "number" ? frame.turn : void 0;
        return;
      }
      if (frame.type === "end") {
        if (streamTurn === turn) streamTurn = void 0;
        return;
      }
      if (frame.type !== "chunk") return;
      const frameTurn = typeof frame.turn === "number" ? frame.turn : streamTurn;
      if (frameTurn !== turn) return;
      const chunk = recordOf(frame.chunk);
      if (chunk === void 0) return;
      if (chunk.type === "text-delta" && typeof chunk.text === "string") {
        progress.answer += chunk.text;
      } else if (chunk.type === "reasoning-delta" && typeof chunk.text === "string") {
        progress.reasoning += chunk.text;
      } else if (chunk.type === "tool-call-delta" && typeof chunk.id === "string") {
        const previous = tools.get(chunk.id);
        const rawArguments = `${previous?.summary ?? ""}${typeof chunk.argumentsDelta === "string" ? chunk.argumentsDelta : ""}`;
        const summary = summaryFromArguments(rawArguments);
        tools.set(chunk.id, {
          id: chunk.id,
          name: typeof chunk.name === "string" && chunk.name.length > 0 ? chunk.name : previous?.name ?? "tool",
          status: "running",
          ...summary === void 0 ? {} : { summary }
        });
      }
      const current = raw.session.snapshotEvents();
      syncProgressTools(current, startSeq - 1, turn, tools);
      progress.tools = [...tools.values()];
      const updatedTodos = latestTodoList(current, -1);
      if (updatedTodos !== void 0) progress.todos = updatedTodos;
      emit();
    });
    if (typeof streamDisposer === "function") disposers.push(streamDisposer);
    return {
      initial: {
        answer: progress.answer,
        reasoning: progress.reasoning,
        tools: [...progress.tools],
        ...progress.todos === void 0 ? {} : { todos: progress.todos }
      },
      ...active.startedAt === void 0 ? {} : { startedAt: active.startedAt },
      done,
      stop
    };
  }
  async prompt(agent, text, context, observer) {
    const raw = this.rawOf(agent);
    const events = raw.session.snapshotEvents();
    const baselineSeq = events.length === 0 ? -1 : events[events.length - 1].seq;
    const message2 = createUserMessage({
      content: [{ type: "text", text }],
      source: { kind: "feishu-bridge", chatId: context.chatId, messageId: context.messageId }
    });
    let woken = false;
    let wake;
    const wakePromise = new Promise((resolveWake) => {
      wake = () => {
        woken = true;
        resolveWake();
      };
    });
    const active = {
      messageId: message2.id,
      baselineSeq,
      wake
    };
    this.activePrompts.set(agent, active);
    const tools = /* @__PURE__ */ new Map();
    const progress = { answer: "", reasoning: "", tools: [] };
    const disposers = [];
    if (observer !== void 0 && raw.ctx !== void 0) {
      let streamTurn;
      const disposer = raw.ctx.on("agent/assistant-stream", (payload) => {
        const frame = recordOf(recordOf(payload)?.frame);
        if (frame?.type === "start") {
          streamTurn = typeof frame.turn === "number" ? frame.turn : void 0;
          return;
        }
        if (frame?.type === "end") {
          streamTurn = void 0;
          return;
        }
        if (frame?.type !== "chunk") return;
        const chunk = recordOf(frame.chunk);
        if (chunk === void 0) return;
        const current = raw.session.snapshotEvents();
        const activeTurn = activeTurnForMessage(current, baselineSeq, message2.id);
        const frameTurn = typeof frame.turn === "number" ? frame.turn : streamTurn ?? activeTurn?.turn;
        if (activeTurn === void 0 || activeTurn.ended || frameTurn !== activeTurn.turn) return;
        if (chunk.type === "text-delta" && typeof chunk.text === "string") {
          progress.answer += chunk.text;
        } else if (chunk.type === "reasoning-delta" && typeof chunk.text === "string") {
          progress.reasoning += chunk.text;
        } else if (chunk.type === "tool-call-delta" && typeof chunk.id === "string") {
          const previous = tools.get(chunk.id);
          const rawArguments = `${previous?.summary ?? ""}${typeof chunk.argumentsDelta === "string" ? chunk.argumentsDelta : ""}`;
          const summary = summaryFromArguments(rawArguments);
          tools.set(chunk.id, {
            id: chunk.id,
            name: typeof chunk.name === "string" && chunk.name.length > 0 ? chunk.name : previous?.name ?? "tool",
            status: "running",
            ...summary === void 0 ? {} : { summary }
          });
        }
        syncProgressTools(current, baselineSeq, activeTurn.turn, tools);
        progress.tools = [...tools.values()];
        const todos = latestTodoList(current, baselineSeq);
        if (todos !== void 0) progress.todos = todos;
        observer.onUpdate?.({
          answer: progress.answer,
          reasoning: progress.reasoning,
          tools: [...tools.values()],
          ...progress.todos === void 0 ? {} : { todos: progress.todos }
        });
      });
      if (typeof disposer === "function") disposers.push(disposer);
      const sessionDisposer = raw.ctx.on("session/event", (sessionArg, eventArg) => {
        const appended = recordOf(eventArg) ?? recordOf(sessionArg);
        if (appended === void 0) return;
        const event = appended;
        if (typeof event.seq !== "number" || typeof event.type !== "string") return;
        if (event.seq <= baselineSeq) return;
        if (event.type !== "tool/call" && event.type !== "tool/result" && event.type !== "tool/ptc-dispatch-start" && event.type !== "tool/ptc-dispatch") return;
        const current = raw.session.snapshotEvents();
        const activeTurn = activeTurnForMessage(current, baselineSeq, message2.id);
        if (activeTurn === void 0 || activeTurn.ended) return;
        syncProgressTools([event], baselineSeq, activeTurn.turn, tools);
        progress.tools = [...tools.values()];
        observer.onUpdate?.({
          answer: progress.answer,
          reasoning: progress.reasoning,
          tools: [...tools.values()],
          ...progress.todos === void 0 ? {} : { todos: progress.todos }
        });
      });
      if (typeof sessionDisposer === "function") disposers.push(sessionDisposer);
    }
    if (this.approvalHandler !== void 0 && raw.ctx !== void 0 && !this.persistentApprovalDisposers.has(raw.id)) {
      const approvalHandler = this.approvalHandler;
      const disposer = raw.ctx.on("approval/request", async (request, next) => {
        const req = recordOf(request);
        if (req === void 0) return await callNextApproval(next);
        const toolName = typeof req.toolName === "string" ? req.toolName : "tool";
        const callId = typeof req.callId === "string" ? req.callId : void 0;
        const callArguments = callId === void 0 ? void 0 : findToolArguments(raw.session.snapshotEvents(), callId);
        const argumentsSummary = callArguments === void 0 ? void 0 : summaryForTool(toolName, callArguments);
        const reason = typeof req.reason === "string" ? req.reason : void 0;
        const signal = req.signal instanceof AbortSignal ? req.signal : void 0;
        return await approvalHandler({
          chatId: context.chatId,
          messageId: context.messageId,
          toolName,
          ...callId === void 0 ? {} : { callId },
          ...reason === void 0 ? {} : { reason },
          ...argumentsSummary === void 0 ? {} : { argumentsSummary },
          ...signal === void 0 ? {} : { signal },
          ...this.approvalMode === "race" && typeof next === "function" ? { competingDecision: () => callNextApproval(next) } : {}
        });
      });
      if (typeof disposer === "function") disposers.push(disposer);
    }
    try {
      raw.followup(message2);
      await Promise.race([raw.whenIdle(), wakePromise]);
      if (woken) return { kind: "cancelled", reason: "stopped" };
      return promptOutcomeForMessage(raw.session.snapshotEvents(), baselineSeq, message2.id);
    } finally {
      for (const dispose of disposers) {
        try {
          dispose();
        } catch {
        }
      }
      if (this.activePrompts.get(agent) === active) this.activePrompts.delete(agent);
    }
  }
  async steer(agent, text, context) {
    this.rawOf(agent).steer(createUserMessage({
      content: [{ type: "text", text }],
      source: { kind: "feishu-bridge", chatId: context.chatId, messageId: context.messageId }
    }));
  }
  async cancel(agent) {
    const raw = this.rawOf(agent);
    const active = this.activePrompts.get(agent);
    if (active !== void 0 && raw.inbox !== void 0) {
      if (raw.inbox.remove(active.messageId)) {
        active.wake();
        return;
      }
      if (messageTurnStatus(raw.session.snapshotEvents(), active.baselineSeq, active.messageId) === "ended") {
        active.wake();
        return;
      }
    }
    raw.cancel({ kind: "user" }, { keepInbox: true });
  }
  async selectModel(agent, provider, model) {
    const raw = this.rawOf(agent);
    if (this.validateModel !== void 0) await this.validateModel({ provider, model });
    raw.model.select({ provider, model });
  }
  /** Routable models from DSH's modelController catalogue (provider-grouped). */
  async listModels() {
    const controller = this.serviceLookup?.("modelController");
    if (typeof controller?.catalog !== "function") return [];
    try {
      const catalog = await controller.catalog();
      const record = catalog !== null && typeof catalog === "object" ? catalog : {};
      const groups = Array.isArray(record.groups) ? record.groups : [];
      const offers = [];
      const seen = /* @__PURE__ */ new Set();
      for (const group of groups) {
        if (group === null || typeof group !== "object") continue;
        const groupRecord = group;
        const provider = typeof groupRecord.id === "string" ? groupRecord.id : void 0;
        if (provider === void 0) continue;
        const providerName = typeof groupRecord.name === "string" ? groupRecord.name : void 0;
        const models = Array.isArray(groupRecord.models) ? groupRecord.models : [];
        for (const model of models) {
          if (model === null || typeof model !== "object") continue;
          const modelRecord = model;
          const id = typeof modelRecord.id === "string" ? modelRecord.id : void 0;
          if (id === void 0) continue;
          const key = `${provider}\0${id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          offers.push({
            provider,
            ...providerName === void 0 ? {} : { providerName },
            model: id,
            ...typeof modelRecord.name === "string" && modelRecord.name.length > 0 ? { name: modelRecord.name } : {}
          });
        }
      }
      return offers;
    } catch {
      return [];
    }
  }
  async listSessions() {
    this.refreshOptionalServices();
    const signal = new AbortController().signal;
    const liveRunning = new Set(
      this.agents.list().filter((raw) => raw.status === "running").map((raw) => raw.id)
    );
    const workspaces = this.workspaceRegistry?.list() ?? [];
    let archivedIds = /* @__PURE__ */ new Set();
    try {
      archivedIds = new Set(this.workspaceRegistry?.archivedSessionIds ?? []);
    } catch {
    }
    const workspaceBySession = /* @__PURE__ */ new Map();
    const workspaceByPath = /* @__PURE__ */ new Map();
    for (const workspace of workspaces) {
      for (const sessionId of workspace.sessionIds ?? []) workspaceBySession.set(sessionId, workspace.id);
      const path = normalizedPath(workspaceDirectory(this.workspaceRegistry, workspace));
      if (path !== void 0) workspaceByPath.set(path, workspace.id);
    }
    const workspaceOf = (sessionId, cwd) => {
      const direct = workspaceBySession.get(sessionId);
      if (direct !== void 0) return direct;
      const path = normalizedPath(cwd);
      return path === void 0 ? void 0 : workspaceByPath.get(path);
    };
    const controllerItems = /* @__PURE__ */ new Map();
    if (this.sessionController !== void 0) {
      try {
        const result = await this.sessionController.list({}, signal);
        for (const item of result.items) {
          if (item.origin === "subagent" || item.origin === "side") continue;
          controllerItems.set(item.sessionId, item);
        }
      } catch {
      }
    }
    const titleObservations = /* @__PURE__ */ new Map();
    let queryRecords = [];
    if (this.sessionQuery !== void 0) {
      try {
        const records = await this.sessionQuery.listSessions(signal);
        queryRecords = records.filter((record) => record.header.origin !== "subagent" && record.header.origin !== "side").map((record) => ({ header: record.header }));
        const ids = queryRecords.map((record) => record.header.id);
        if (ids.length > 0 && this.sessionQuery.readTitleSnapshots !== void 0) {
          try {
            const results = await this.sessionQuery.readTitleSnapshots(ids, signal);
            for (const raw of results) {
              const record = recordOf(raw);
              if (record === void 0) continue;
              const id = record.sessionId;
              if (typeof id !== "string") continue;
              const status = record.status;
              if (status === "rejected") continue;
              const title = extractTitleObservation(record.value) ?? extractTitleObservation(record.result) ?? extractTitleObservation(record.title) ?? extractTitleObservation(record);
              if (title !== void 0) titleObservations.set(id, title);
            }
          } catch {
          }
        }
      } catch {
        queryRecords = [];
      }
    }
    if (queryRecords.length > 0) {
      return queryRecords.map((record) => {
        const id = record.header.id;
        const controllerItem = controllerItems.get(id);
        const titleObservation = titleObservations.get(id);
        const title = titleObservation?.title ?? controllerItem?.title;
        const cwd = controllerItem?.cwd ?? record.header.cwd;
        const workspaceId = controllerItem?.workspaceId ?? workspaceOf(id, cwd);
        return {
          sessionId: id,
          ...cwd === void 0 ? {} : { cwd },
          updatedAt: controllerItem?.updatedAt ?? titleObservation?.updatedAt ?? record.header.createdAt ?? 0,
          running: controllerItem?.running ?? liveRunning.has(id),
          ...title === void 0 ? {} : { title },
          ...workspaceId === void 0 ? {} : { workspaceId },
          ...controllerItem?.blank === void 0 ? {} : { blank: controllerItem.blank },
          ...archivedIds.has(id) ? { archived: true } : {}
        };
      });
    }
    if (this.sessionController !== void 0 && controllerItems.size > 0) {
      return [...controllerItems.values()].map((item) => {
        const workspaceId = item.workspaceId ?? workspaceOf(item.sessionId, item.cwd);
        return {
          sessionId: item.sessionId,
          ...item.cwd === void 0 ? {} : { cwd: item.cwd },
          updatedAt: item.updatedAt,
          running: item.running,
          ...item.title === void 0 ? {} : { title: item.title },
          ...workspaceId === void 0 ? {} : { workspaceId },
          ...archivedIds.has(item.sessionId) ? { archived: true } : {}
        };
      });
    }
    return this.agents.list().map((raw) => ({
      sessionId: raw.id,
      ...raw.session.header.cwd === void 0 ? {} : { cwd: raw.session.header.cwd },
      updatedAt: raw.session.header.createdAt ?? 0,
      running: raw.status === "running"
    }));
  }
  rawOf(agent) {
    const raw = this.raws.get(agent);
    if (raw === void 0) throw new Error(`feishu-bridge: unknown Agent view ${agent.id}`);
    return raw;
  }
};

// src/connection/credentials.ts
function resolveAppSecret(config, env = process.env) {
  const envName = config.appSecretEnv.trim();
  if (envName.length > 0) {
    const fromEnv = env[envName]?.trim();
    if (fromEnv !== void 0 && fromEnv.length > 0) return fromEnv;
  }
  const inline = config.appSecret?.trim();
  return inline !== void 0 && inline.length > 0 ? inline : void 0;
}

// src/bridge/card-actions.ts
function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}
function createCardActionHandler(deps) {
  const { router, logger } = deps;
  const infoToast = (content) => ({ toast: { type: "info", content } });
  const warnFailure = (label) => (error) => {
    logger.warn(`feishu-bridge: ${label} action failed: ${errorText(error)}`);
  };
  const actions = {
    "approval:decide": (parsed) => {
      const settled = deps.approvalHub?.handleButton({
        operatorOpenId: parsed.operatorOpenId,
        value: parsed.value
      }) === true;
      return {
        toast: settled ? { type: "success", content: "\u5DF2\u63D0\u4EA4\u5BA1\u6279" } : { type: "warning", content: "\u5BA1\u6279\u5DF2\u5904\u7406\u6216\u5DF2\u8FC7\u671F" }
      };
    },
    "task:stop": (parsed) => {
      void router.handleCardStop(parsed.chatId).then(async (stopped) => {
        if (!stopped) await deps.sendText(parsed.chatId, "\u5F53\u524D\u6CA1\u6709\u6B63\u5728\u8FD0\u884C\u7684\u4EFB\u52A1\u3002");
      }).catch(warnFailure("card stop"));
      return infoToast("\u6B63\u5728\u505C\u6B62\u4EFB\u52A1\u2026");
    },
    "session:new": (parsed) => {
      void router.handleCardNew(parsed.chatId, {
        ...parsed.value.workspaceId === void 0 ? {} : { workspaceId: parsed.value.workspaceId },
        ...parsed.value.cwd === void 0 ? {} : { cwd: parsed.value.cwd }
      }).then(async (result) => {
        await deps.sendText(parsed.chatId, result.message);
      }).catch(warnFailure("card new-session"));
      return infoToast("\u6B63\u5728\u65B0\u5EFA\u4F1A\u8BDD\u2026");
    },
    "project:switch": (parsed) => {
      if (parsed.value.workspaceId !== void 0) {
        const workspaceId = parsed.value.workspaceId;
        void router.handleWorkspaceSwitch(parsed.chatId, workspaceId).then(async (result) => {
          await deps.sendText(parsed.chatId, result.message);
        }).catch(warnFailure("workspace switch"));
      }
      return infoToast("\u6B63\u5728\u5207\u6362\u9879\u76EE\u2026");
    },
    "project:new": (parsed) => {
      if (parsed.value.workspaceId !== void 0) {
        const workspaceId = parsed.value.workspaceId;
        void router.handleWorkspaceNew(parsed.chatId, workspaceId).then(async (result) => {
          await deps.sendText(parsed.chatId, result.message);
        }).catch(warnFailure("workspace new-session"));
      }
      return infoToast("\u6B63\u5728\u65B0\u5EFA\u9879\u76EE\u4F1A\u8BDD\u2026");
    },
    "project:sessions": (parsed) => {
      if (parsed.value.workspaceId !== void 0) {
        const workspaceId = parsed.value.workspaceId;
        void router.handleWorkspaceView(parsed.chatId, workspaceId).then(async (result) => {
          if (result.ok && result.card !== void 0) {
            await deps.sendCard(parsed.chatId, result.card);
          } else if (result.message !== void 0) {
            await deps.sendText(parsed.chatId, result.message);
          }
        }).catch(warnFailure("workspace sessions"));
      }
      return infoToast("\u6B63\u5728\u52A0\u8F7D\u9879\u76EE\u4F1A\u8BDD\u2026");
    },
    "session:use": (parsed) => {
      if (parsed.value.sessionId !== void 0) {
        const sessionId = parsed.value.sessionId;
        void router.handleSessionSwitch(parsed.chatId, sessionId).then(async (result) => {
          await deps.sendText(parsed.chatId, result.message);
        }).catch(warnFailure("session switch"));
      }
      return infoToast("\u6B63\u5728\u5207\u6362\u4F1A\u8BDD\u2026");
    },
    "project:list": (parsed) => {
      void router.handleProjectsView(parsed.chatId).then(async (card) => {
        await deps.sendCard(parsed.chatId, card);
      }).catch(warnFailure("projects open"));
      return infoToast("\u6B63\u5728\u52A0\u8F7D\u9879\u76EE\u5217\u8868\u2026");
    },
    "session:list": (parsed) => {
      void router.handleSessionListView(parsed.chatId).then(async (card) => {
        await deps.sendCard(parsed.chatId, card);
      }).catch(warnFailure("session list"));
      return infoToast("\u6B63\u5728\u52A0\u8F7D\u4F1A\u8BDD\u5217\u8868\u2026");
    },
    "skill:use": (parsed) => {
      if (typeof parsed.value.skillName === "string") {
        void router.handleSkillPick(parsed.chatId, parsed.value.skillName).then(async (result) => {
          await deps.sendText(parsed.chatId, result.message);
        }).catch(warnFailure("skill use"));
      }
      return infoToast("\u5DF2\u9009\u62E9\u6280\u80FD\u2026");
    },
    "model:select": (parsed) => {
      if (typeof parsed.value.provider === "string" && typeof parsed.value.model === "string") {
        const provider = parsed.value.provider;
        const model = parsed.value.model;
        void router.handleModelPick(parsed.chatId, provider, model).then(async (result) => {
          await deps.sendText(parsed.chatId, result.message);
        }).catch(warnFailure("model select"));
      }
      return infoToast("\u6B63\u5728\u5207\u6362\u6A21\u578B\u2026");
    },
    "console:refresh": (parsed) => {
      void deps.consoleManager?.flush(parsed.chatId).catch(warnFailure("console refresh"));
      return infoToast("\u6B63\u5728\u5237\u65B0\u63A7\u5236\u53F0\u2026");
    }
  };
  return (rawEvent) => {
    const parsed = parseCardAction(rawEvent);
    if (parsed === null) return void 0;
    if (!deps.canOperate(parsed.operatorOpenId)) {
      logger.warn(`feishu-bridge: ignored card action from non-whitelisted operator ${parsed.operatorOpenId}`);
      return void 0;
    }
    const action = parsed.value.action;
    const handler = actions[action];
    if (handler !== void 0) return handler(parsed);
    if (action.startsWith("question:") && deps.questionBroker !== void 0) {
      void deps.questionBroker.handleAction(parsed.chatId, parsed.value).catch((error) => {
        logger.warn(`feishu-bridge: question card action failed: ${errorText(error)}`);
      });
      return void 0;
    }
    return void 0;
  };
}

// src/connection/feishu-transport.ts
import {
  Client,
  Domain,
  EventDispatcher,
  LoggerLevel,
  WSClient
} from "@larksuiteoapi/node-sdk";
var DEFAULT_SDK = {
  Client,
  WSClient,
  EventDispatcher,
  Domain: { Feishu: Domain.Feishu },
  LoggerLevel: { error: LoggerLevel.error }
};
var silentLogger4 = { info() {
}, warn() {
}, error() {
} };
var FEISHU_APP_ID_PATTERN = /^cli_[0-9a-fA-F]{16}$/;
var FeishuApiError = class extends Error {
  code;
  constructor(message2, code) {
    super(message2);
    this.name = "FeishuApiError";
    this.code = code;
  }
};
function assertApiOk(response, action) {
  if (typeof response !== "object" || response === null || !("code" in response)) return;
  const code = response.code;
  if (typeof code === "number" && code !== 0) {
    const message2 = response.msg;
    throw new FeishuApiError(
      `Feishu ${action} failed (code ${code}): ${typeof message2 === "string" ? message2 : "unknown error"}`,
      code
    );
  }
}
function extractKey(response, keyName, action) {
  assertApiOk(response, action);
  const record = typeof response === "object" && response !== null ? response : void 0;
  const data = typeof record?.data === "object" && record.data !== null ? record.data : void 0;
  const value = record?.[keyName] ?? data?.[keyName];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Feishu ${action} failed: response did not include ${keyName}`);
  }
  return value;
}
function errorMessage4(error) {
  return error instanceof Error ? error.message : String(error);
}
function recordField(value, key) {
  if (typeof value !== "object" || value === null) return void 0;
  const record = value;
  if (key === void 0) return record;
  const child = record[key];
  return typeof child === "object" && child !== null ? child : void 0;
}
var LarkFeishuTransport = class {
  client;
  wsClient;
  sdk;
  appId;
  appSecret;
  onEvent;
  onCardAction;
  onConnectionStateChange;
  logger;
  state = "stopped";
  started = false;
  disposed = false;
  /** Identifies the current WSClient; callbacks from an older client after restart() are ignored. */
  wsGeneration = 0;
  constructor(options) {
    this.sdk = options.sdk ?? DEFAULT_SDK;
    this.appId = options.appId;
    this.appSecret = options.appSecret;
    this.onEvent = options.onEvent;
    this.onCardAction = options.onCardAction;
    this.onConnectionStateChange = options.onConnectionStateChange;
    this.logger = options.logger ?? silentLogger4;
    this.client = new this.sdk.Client({
      appId: this.appId,
      appSecret: this.appSecret,
      domain: this.sdk.Domain.Feishu,
      loggerLevel: this.sdk.LoggerLevel.error
    });
    this.wsClient = this.createWsClient();
  }
  createWsClient() {
    const generation = ++this.wsGeneration;
    const isCurrent = () => !this.disposed && generation === this.wsGeneration;
    return new this.sdk.WSClient({
      appId: this.appId,
      appSecret: this.appSecret,
      domain: this.sdk.Domain.Feishu,
      loggerLevel: this.sdk.LoggerLevel.error,
      autoReconnect: true,
      onReady: () => {
        if (!isCurrent()) return;
        this.setState("connected");
        this.logger.info("feishu-bridge: WebSocket connected");
      },
      onReconnecting: () => {
        if (!isCurrent()) return;
        this.setState("reconnecting");
        this.logger.warn("feishu-bridge: WebSocket reconnecting");
      },
      onReconnected: () => {
        if (!isCurrent()) return;
        this.setState("connected");
        this.logger.info("feishu-bridge: WebSocket reconnected");
      },
      onError: (error) => {
        if (!isCurrent()) return;
        this.setState("failed");
        this.logger.error(`feishu-bridge: WebSocket error: ${redactErrorMessage(error)}`);
      }
    });
  }
  async start() {
    if (this.disposed) return;
    if (!FEISHU_APP_ID_PATTERN.test(this.appId)) {
      this.state = "failed";
      throw new Error("feishu-bridge: appId \u683C\u5F0F\u65E0\u6548\uFF1B\u98DE\u4E66 App ID \u5E94\u4E3A cli_ \u52A0 16 \u4F4D\u5341\u516D\u8FDB\u5236\u5B57\u7B26");
    }
    if (this.started) return;
    this.started = true;
    this.state = "starting";
    const dispatcher = new this.sdk.EventDispatcher({ loggerLevel: this.sdk.LoggerLevel.error });
    dispatcher.register({
      "im.message.receive_v1": (data) => {
        try {
          this.onEvent(data);
        } catch (error) {
          this.logger.error(`feishu-bridge: event handler failed: ${errorMessage4(error)}`);
        }
      },
      "card.action.trigger": (data) => {
        try {
          return this.onCardAction?.(data) ?? {};
        } catch (error) {
          this.logger.error(`feishu-bridge: card action handler failed: ${errorMessage4(error)}`);
          return {};
        }
      }
    });
    try {
      await this.wsClient.start({ eventDispatcher: dispatcher });
    } catch (error) {
      if (!this.disposed) {
        this.setState("failed");
        throw error;
      }
    }
  }
  /**
   * Replace the SDK WebSocket client and connect again after a terminal
   * connection failure. The OpenAPI client and its credentials are kept.
   */
  async restart() {
    if (this.disposed) return;
    this.logger.warn("feishu-bridge: restarting WebSocket client");
    try {
      this.wsClient.close({ force: true });
    } catch (error) {
      this.logger.warn(`feishu-bridge: closing failed WebSocket client failed: ${errorMessage4(error)}`);
    }
    this.wsClient = this.createWsClient();
    this.started = false;
    await this.start();
  }
  async close() {
    if (this.disposed) return;
    this.disposed = true;
    try {
      this.wsClient.close({ force: true });
    } finally {
      this.setState("stopped");
    }
  }
  setState(next) {
    if (this.state === next) return;
    this.state = next;
    try {
      this.onConnectionStateChange?.(next);
    } catch (error) {
      this.logger.warn(`feishu-bridge: connection state listener failed: ${errorMessage4(error)}`);
    }
  }
  connectionState() {
    return this.state;
  }
  async replyText(messageId, text) {
    const response = await this.client.im.message.reply({
      path: { message_id: messageId },
      data: { msg_type: "text", content: JSON.stringify({ text }) }
    });
    assertApiOk(response, "message reply");
  }
  async reactOnIt(messageId) {
    const response = await this.client.im.messageReaction.create({
      path: { message_id: messageId },
      data: { reaction_type: { emoji_type: "OnIt" } }
    });
    assertApiOk(response, "reaction create");
  }
  async replyCard(messageId, card) {
    const response = await this.client.im.message.reply({
      path: { message_id: messageId },
      data: { msg_type: "interactive", content: JSON.stringify(card) }
    });
    return extractKey(response, "message_id", "card reply");
  }
  async patchCard(messageId, card) {
    const response = await this.client.im.message.patch({
      path: { message_id: messageId },
      data: { content: JSON.stringify(card) }
    });
    assertApiOk(response, "card patch");
  }
  async sendTextToChat(chatId, text) {
    const response = await this.client.im.message.create({
      params: { receive_id_type: "chat_id" },
      data: { receive_id: chatId, msg_type: "text", content: JSON.stringify({ text }) }
    });
    assertApiOk(response, "chat message create");
  }
  async sendCardToChat(chatId, card) {
    const response = await this.client.im.message.create({
      params: { receive_id_type: "chat_id" },
      data: { receive_id: chatId, msg_type: "interactive", content: JSON.stringify(card) }
    });
    return extractKey(response, "message_id", "chat card create");
  }
  async pinMessage(messageId) {
    const pin = this.client.im.pin;
    if (pin === void 0) throw new Error("feishu-bridge: IM pin API is unavailable");
    assertApiOk(await pin.create({ data: { message_id: messageId } }), "message pin");
  }
  async unpinMessage(messageId) {
    const pin = this.client.im.pin;
    if (pin === void 0) return;
    try {
      assertApiOk(await pin.delete({ path: { message_id: messageId } }), "message unpin");
    } catch (error) {
      this.logger.warn(`feishu-bridge: message unpin failed: ${errorMessage4(error)}`);
    }
  }
  async listPinnedMessageIds(chatId) {
    const pin = this.client.im.pin;
    if (pin === void 0) throw new Error("feishu-bridge: IM pin API is unavailable");
    const response = await pin.list({ params: { chat_id: chatId, page_size: 50 } });
    assertApiOk(response, "message pin list");
    const record = typeof response === "object" && response !== null ? response : {};
    const data = typeof record.data === "object" && record.data !== null ? record.data : {};
    const items = Array.isArray(data.items) ? data.items : [];
    return items.map((item) => typeof item === "object" && item !== null ? item.message_id : void 0).filter((id) => typeof id === "string");
  }
  async createFeishuTask(input) {
    const taskApi = this.client.task?.v2.task;
    if (taskApi === void 0) throw new Error("feishu-bridge: Task v2 API is unavailable");
    const data = {
      summary: input.summary,
      description: input.description,
      ...input.assigneeOpenId === void 0 ? {} : {
        members: [{ id: input.assigneeOpenId, type: "user", role: "assignee" }]
      },
      ...input.tasklistGuid === void 0 ? {} : { tasklists: [{ tasklist_guid: input.tasklistGuid }] }
    };
    const response = await taskApi.create({ data });
    assertApiOk(response, "task create");
    const record = typeof response === "object" && response !== null ? response : {};
    const responseData = typeof record.data === "object" && record.data !== null ? record.data : {};
    const task = typeof responseData.task === "object" && responseData.task !== null ? responseData.task : {};
    const guid = task.guid;
    if (typeof guid !== "string" || guid.length === 0) throw new Error("Feishu task create failed: response did not include task guid");
    return { guid };
  }
  async updateFeishuTask(guid, patch) {
    const taskApi = this.client.task?.v2.task;
    if (taskApi === void 0) throw new Error("feishu-bridge: Task v2 API is unavailable");
    const task = {};
    const updateFields = [];
    if (patch.completedAt !== void 0) {
      task.completed_at = String(patch.completedAt);
      updateFields.push("completed_at");
    }
    if (patch.description !== void 0) {
      task.description = patch.description;
      updateFields.push("description");
    }
    if (patch.summary !== void 0) {
      task.summary = patch.summary;
      updateFields.push("summary");
    }
    if (updateFields.length === 0) return;
    const response = await taskApi.patch({ path: { task_guid: guid }, data: { task, update_fields: updateFields } });
    assertApiOk(response, "task update");
  }
  async deleteFeishuTask(guid) {
    const taskApi = this.client.task?.v2.task;
    if (taskApi === void 0) throw new Error("feishu-bridge: Task v2 API is unavailable");
    assertApiOk(await taskApi.delete({ path: { task_guid: guid } }), "task delete");
  }
  async getFeishuTask(guid) {
    const taskApi = this.client.task?.v2.task;
    if (taskApi === void 0) throw new Error("feishu-bridge: Task v2 API is unavailable");
    const response = await taskApi.get({ path: { task_guid: guid } });
    assertApiOk(response, "task get");
    const data = recordField(response, "data");
    const task = recordField(data, "task");
    if (task === void 0) return void 0;
    return {
      guid: typeof task.guid === "string" ? task.guid : guid,
      ...typeof task.summary === "string" ? { summary: task.summary } : {},
      ...typeof task.description === "string" ? { description: task.description } : {},
      ...typeof task.completed_at === "string" ? { completedAt: task.completed_at } : {}
    };
  }
  async addFeishuTaskComment(guid, content) {
    const commentApi = this.client.task?.v2.comment;
    if (commentApi === void 0) throw new Error("feishu-bridge: Task v2 comment API is unavailable");
    const response = await commentApi.create({
      data: { content, resource_type: "task", resource_id: guid }
    });
    assertApiOk(response, "task comment create");
  }
  async listFeishuTaskAttachments(guid) {
    const attachmentApi = this.client.task?.v2.attachment;
    if (attachmentApi === void 0) throw new Error("feishu-bridge: Task v2 attachment API is unavailable");
    const result = [];
    let pageToken;
    for (let page = 0; page < 10; page++) {
      const response = await attachmentApi.list({
        params: {
          resource_type: "task",
          resource_id: guid,
          page_size: 50,
          ...pageToken === void 0 ? {} : { page_token: pageToken }
        }
      });
      assertApiOk(response, "task attachment list");
      const data = recordField(response, "data");
      const items = Array.isArray(data?.items) ? data.items : [];
      for (const item of items) {
        const record = recordField(item);
        if (record === void 0) continue;
        const attachmentGuid = typeof record.guid === "string" ? record.guid : void 0;
        const name2 = typeof record.name === "string" && record.name.length > 0 ? record.name : attachmentGuid;
        if (attachmentGuid === void 0 || name2 === void 0) continue;
        result.push({
          guid: attachmentGuid,
          name: name2,
          ...typeof record.size === "number" ? { size: record.size } : {},
          ...typeof record.url === "string" && record.url.length > 0 ? { url: record.url } : {}
        });
      }
      const next = typeof data?.page_token === "string" ? data.page_token : void 0;
      if (data?.has_more !== true || next === void 0 || next === pageToken) break;
      pageToken = next;
    }
    return result;
  }
  async downloadFeishuTaskAttachment(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Feishu task attachment download failed: HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  }
  async sendFile(messageId, file, fileName) {
    const uploaded = await this.client.im.file.create({
      data: { file_type: "stream", file_name: fileName, file }
    });
    const fileKey = extractKey(uploaded, "file_key", "file upload");
    const response = await this.client.im.message.reply({
      path: { message_id: messageId },
      data: { msg_type: "file", content: JSON.stringify({ file_key: fileKey }) }
    });
    assertApiOk(response, "file reply");
  }
  async sendImage(messageId, image, fileName) {
    void fileName;
    const uploaded = await this.client.im.image.create({
      data: { image_type: "message", image }
    });
    const imageKey = extractKey(uploaded, "image_key", "image upload");
    const response = await this.client.im.message.reply({
      path: { message_id: messageId },
      data: { msg_type: "image", content: JSON.stringify({ image_key: imageKey }) }
    });
    assertApiOk(response, "image reply");
  }
  async downloadMedia(messageId, attachment, destination) {
    const resource = await this.client.im.messageResource.get({
      path: { message_id: messageId, file_key: attachment.fileKey },
      params: { type: attachment.kind }
    });
    await resource.writeFile(destination);
  }
};
function redactErrorMessage(error) {
  return error.message.replace(/((?:tenant_access_token|app_secret|appSecret)\s*[:=]\s*"?)([^"\s,}&]+)/gi, "$1[REDACTED]");
}

// src/gateway/persistent-dedupe.ts
var DEDUPE_PREFIX = "dedupe:";
function createPersistentDedupe(table, now = Date.now) {
  const cache = new DedupeCache({
    now,
    onAccept: (keys, expiresAt) => {
      for (const key of keys) {
        const storageKey = `${DEDUPE_PREFIX}${key}`;
        void table.put(storageKey, { key: storageKey, deliveredAt: expiresAt }).catch(() => void 0);
      }
    }
  });
  try {
    for (const [storageKey, record] of table.entries()) {
      if (!storageKey.startsWith(DEDUPE_PREFIX)) continue;
      if (typeof record?.deliveredAt !== "number" || record.deliveredAt <= now()) {
        void table.delete(storageKey).catch(() => void 0);
        continue;
      }
      cache.restore(storageKey.slice(DEDUPE_PREFIX.length), record.deliveredAt);
    }
  } catch {
  }
  return cache;
}

// src/connection/app-registration.ts
import QRCode from "qrcode";
var FEISHU_APP_REGISTRATION_ENDPOINT = "https://accounts.feishu.cn/oauth/v1/app/registration";
var silentLogger5 = { info() {
}, warn() {
}, error() {
} };
function asString(value) {
  return typeof value === "string" && value.length > 0 ? value : void 0;
}
function asRecord2(value) {
  return typeof value === "object" && value !== null ? value : void 0;
}
function asNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : void 0;
}
function errorText2(error) {
  return error instanceof Error ? error.message : String(error);
}
var FeishuAppRegistrationFlow = class {
  endpoint;
  fetchImpl;
  now;
  logger;
  flow;
  constructor(options = {}) {
    this.endpoint = options.endpoint ?? FEISHU_APP_REGISTRATION_ENDPOINT;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? silentLogger5;
  }
  /** True while a QR flow is waiting for the user to scan. */
  isActive() {
    return this.flow !== void 0 && this.flow.terminal === void 0;
  }
  /** Start a new registration flow, replacing any previous one. */
  async begin() {
    this.flow = void 0;
    const body = new URLSearchParams({
      action: "begin",
      archetype: "PersonalAgent",
      auth_method: "client_secret",
      request_user_info: "open_id tenant_brand"
    });
    const data = await this.post(body);
    const beginError = asString(data.error);
    if (beginError !== void 0) {
      throw new Error(`\u98DE\u4E66\u626B\u7801\u7ED1\u5B9A\u6682\u65F6\u4E0D\u53EF\u7528\uFF1A${asString(data.error_description) ?? beginError}`);
    }
    const deviceCode = asString(data.device_code);
    const userCode = asString(data.user_code);
    if (deviceCode === void 0 || userCode === void 0) {
      const reason = asString(data.error_description) ?? asString(data.error);
      throw new Error(`\u98DE\u4E66\u626B\u7801\u7ED1\u5B9A\u6682\u65F6\u4E0D\u53EF\u7528\uFF1A${reason ?? "\u5F00\u653E\u5E73\u53F0\u8FD4\u56DE\u4E86\u4E0D\u5B8C\u6574\u7684\u54CD\u5E94"}`);
    }
    const verificationUrl = asString(data.verification_uri_complete) ?? asString(data.verification_uri) ?? `https://open.feishu.cn/page/cli?user_code=${encodeURIComponent(userCode)}`;
    const expiresIn = asNumber(data.expires_in) ?? 600;
    const interval = asNumber(data.interval) ?? 5;
    const qrDataUrl = await QRCode.toDataURL(verificationUrl, {
      errorCorrectionLevel: "M",
      margin: 2,
      width: 280
    });
    const startedAt = this.now();
    this.flow = {
      deviceCode,
      userCode,
      verificationUrl,
      qrDataUrl,
      expiresAt: startedAt + Math.max(30, expiresIn) * 1e3,
      intervalMs: Math.max(1, interval) * 1e3,
      // The first status check may poll immediately (like lark-cli does).
      lastPollAt: startedAt - Math.max(1, interval) * 1e3
    };
    this.logger.info("feishu-bridge: app registration flow started");
    return {
      userCode,
      verificationUrl,
      qrDataUrl,
      expiresAt: this.flow.expiresAt,
      intervalMs: this.flow.intervalMs
    };
  }
  /** Poll for the registration result, honoring Feishu's interval and expiry. */
  async poll() {
    const flow = this.flow;
    if (flow === void 0) return { state: "idle" };
    if (flow.terminal !== void 0) return flow.terminal;
    const now = this.now();
    if (now >= flow.expiresAt) {
      flow.terminal = { state: "expired" };
      return flow.terminal;
    }
    if (now - flow.lastPollAt < flow.intervalMs) return { state: "pending" };
    flow.lastPollAt = now;
    let data;
    try {
      data = await this.post(new URLSearchParams({ action: "poll", device_code: flow.deviceCode }));
    } catch (error) {
      this.logger.warn(`feishu-bridge: app registration poll failed: ${errorText2(error)}`);
      return { state: "error", message: `\u8F6E\u8BE2\u98DE\u4E66\u6388\u6743\u72B6\u6001\u5931\u8D25\uFF1A${errorText2(error)}` };
    }
    const errorCode2 = asString(data.error);
    if (errorCode2 !== void 0) {
      switch (errorCode2) {
        case "authorization_pending":
          return { state: "pending" };
        case "slow_down":
          flow.intervalMs = Math.min(6e4, flow.intervalMs + 5e3);
          return { state: "pending" };
        case "access_denied":
          flow.terminal = { state: "denied" };
          return flow.terminal;
        case "expired_token":
        case "invalid_grant":
          flow.terminal = { state: "expired" };
          return flow.terminal;
        default: {
          const message2 = asString(data.error_description) ?? errorCode2;
          flow.terminal = { state: "error", message: message2 };
          return flow.terminal;
        }
      }
    }
    const userInfo = asRecord2(data.user_info);
    const tenantBrand = asString(userInfo?.tenant_brand);
    if (tenantBrand !== void 0 && tenantBrand !== "feishu") {
      flow.terminal = {
        state: "error",
        message: "\u5F53\u524D\u8D26\u53F7\u5C5E\u4E8E Lark \u56FD\u9645\u7248\uFF1Bdsh-feishu-link \u4EC5\u652F\u6301\u98DE\u4E66\u56FD\u5185\u7248\uFF08open.feishu.cn\uFF09\u3002"
      };
      return flow.terminal;
    }
    const appId = asString(data.client_id) ?? asString(data.app_id);
    const appSecret = asString(data.client_secret) ?? asString(data.app_secret);
    if (appId === void 0 || appSecret === void 0) return { state: "pending" };
    flow.terminal = { state: "ok", appId, appSecret };
    this.logger.info(`feishu-bridge: app registration completed for ${appId}`);
    return flow.terminal;
  }
  cancel() {
    if (this.flow !== void 0) this.logger.info("feishu-bridge: app registration flow cancelled");
    this.flow = void 0;
  }
  async post(body) {
    const response = await this.fetchImpl(this.endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString()
    });
    let json;
    try {
      json = await response.json();
    } catch {
      throw new Error(`\u98DE\u4E66\u5F00\u653E\u5E73\u53F0\u8FD4\u56DE\u4E86\u975E JSON \u54CD\u5E94\uFF08HTTP ${response.status}\uFF09`);
    }
    const data = asRecord2(json);
    if (data === void 0) throw new Error(`\u98DE\u4E66\u5F00\u653E\u5E73\u53F0\u8FD4\u56DE\u4E86\u65E0\u6548\u54CD\u5E94\uFF08HTTP ${response.status}\uFF09`);
    return data;
  }
};

// src/console/console-manager.ts
var silentLogger6 = { info() {
}, warn() {
}, error() {
} };
var ConsoleManager = class {
  enabled;
  messaging;
  getSnapshot;
  setConsoleMessageId;
  debounceMs;
  logger;
  timers = /* @__PURE__ */ new Map();
  queues = /* @__PURE__ */ new Map();
  requestedWhileRunning = /* @__PURE__ */ new Set();
  pinSupported = true;
  disposed = false;
  constructor(options) {
    this.enabled = options.enabled;
    this.messaging = options.messaging;
    this.getSnapshot = options.getSnapshot;
    this.setConsoleMessageId = options.setConsoleMessageId;
    this.debounceMs = options.debounceMs ?? 300;
    this.logger = options.logger ?? silentLogger6;
  }
  /** Schedule a debounced refresh for one chat. Safe to call many times. */
  requestUpdate(chatId) {
    if (!this.enabled || this.disposed) return;
    const existing = this.timers.get(chatId);
    if (existing !== void 0) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.timers.delete(chatId);
      void this.flush(chatId);
    }, this.debounceMs);
    if (typeof timer === "object" && timer !== null && "unref" in timer) timer.unref();
    this.timers.set(chatId, timer);
  }
  /** Pending timer exists for a chat (used by tests/diagnostics). */
  isScheduled(chatId) {
    return this.timers.has(chatId);
  }
  /** Immediately synchronize the console for a chat; serialized per chat. */
  flush(chatId) {
    if (!this.enabled || this.disposed) return Promise.resolve();
    const previous = this.queues.get(chatId) ?? Promise.resolve();
    const next = previous.catch(() => void 0).then(async () => {
      if (this.disposed) return;
      try {
        await this.sync(chatId);
      } catch (error) {
        this.logger.warn(`feishu-bridge: console update failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
    this.queues.set(chatId, next);
    void next.finally(() => {
      if (this.queues.get(chatId) === next) this.queues.delete(chatId);
    });
    return next;
  }
  /** Flush any chat that has a pending debounced update. */
  async flushAll() {
    const chats = [.../* @__PURE__ */ new Set([...this.timers.keys(), ...this.queues.keys()])];
    for (const chat of chats) {
      const timer = this.timers.get(chat);
      if (timer !== void 0) {
        clearTimeout(timer);
        this.timers.delete(chat);
      }
      await this.flush(chat);
    }
  }
  dispose() {
    this.disposed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
  /** Refresh the console before replying to a pressed button, so the card never looks stale. */
  async respondTo(chatId) {
    this.requestUpdate(chatId);
  }
  async sync(chatId) {
    const snapshot = await this.getSnapshot(chatId);
    if (snapshot === void 0 || this.disposed) return;
    const card = buildConsoleCard(snapshot);
    const messageId = snapshot.consoleMessageId;
    if (messageId !== void 0 && messageId.length > 0) {
      if (this.pinSupported && this.messaging.listPinnedMessageIds !== void 0) {
        try {
          const pinned = await this.messaging.listPinnedMessageIds(chatId);
          if (!pinned.includes(messageId)) {
            await this.rebuild(chatId, card);
            return;
          }
        } catch (error) {
          this.logger.warn(`feishu-bridge: could not check console pin: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      try {
        await this.messaging.patchCard(messageId, card);
        return;
      } catch (error) {
        this.logger.warn(`feishu-bridge: console patch failed, rebuilding: ${error instanceof Error ? error.message : String(error)}`);
        await this.rebuild(chatId, card);
        return;
      }
    }
    await this.rebuild(chatId, card);
  }
  async rebuild(chatId, card) {
    const messageId = await this.messaging.sendCardToChat(chatId, card);
    try {
      await this.setConsoleMessageId(chatId, messageId);
    } catch (error) {
      this.logger.warn(`feishu-bridge: console message id persist failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (this.messaging.pinMessage !== void 0) {
      try {
        await this.messaging.pinMessage(messageId);
      } catch (error) {
        this.pinSupported = false;
        this.logger.warn(`feishu-bridge: console pin failed (will keep patching): ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
};

// src/store/domain.ts
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
import { z as zod } from "zod";
var bindingRecordSchema = zod.object({
  sessionId: zod.string().optional(),
  cwd: zod.string(),
  workspaceId: zod.string().optional(),
  consoleMessageId: zod.string().optional(),
  updatedAt: zod.number()
});
var taskRecordSchema = zod.object({
  taskId: zod.string(),
  chatId: zod.string(),
  sessionId: zod.string(),
  prompt: zod.string(),
  status: zod.enum(["queued", "running", "waiting_approval", "done", "failed", "cancelled"]),
  createdAt: zod.number(),
  startedAt: zod.number().optional(),
  finishedAt: zod.number().optional(),
  messageId: zod.string().optional(),
  summary: zod.string().optional(),
  error: zod.string().optional(),
  mutated: zod.boolean().optional(),
  feishuTaskGuid: zod.string().optional(),
  feishuTaskClosedAt: zod.number().optional(),
  origin: zod.enum(["plugin", "user"]).optional()
});
var pairedUserSchema = zod.object({
  openId: zod.string(),
  chatId: zod.string(),
  pairedAt: zod.number(),
  name: zod.string().optional()
});
var deliverySchema = zod.object({
  key: zod.string(),
  deliveredAt: zod.number()
});
var feishuDomainSpec = defineDomain({
  // DSH 0.3.0-rc.2 accepts only lower_snake identifiers for Storage Domain names.
  name: "feishu_bridge",
  version: 1,
  tables: {
    bindings: domainTable(bindingRecordSchema),
    tasks: domainTable(taskRecordSchema),
    paired_users: domainTable(pairedUserSchema),
    deliveries: domainTable(deliverySchema)
  }
});
var DomainBindingStore = class {
  constructor(domain) {
    this.domain = domain;
  }
  get(chatId) {
    return this.domain.table("bindings").get(chatId);
  }
  async put(chatId, binding) {
    const table = this.domain.table("bindings");
    const previous = binding.consoleMessageId === void 0 ? table.get(chatId) : void 0;
    await table.put(chatId, previous?.consoleMessageId === void 0 ? binding : { ...binding, consoleMessageId: previous.consoleMessageId });
  }
  entries() {
    return this.domain.table("bindings").entries();
  }
};
var DomainDeliveryStore = class {
  constructor(domain) {
    this.domain = domain;
  }
  has(key) {
    return this.domain.table("deliveries").get(key) !== void 0;
  }
  async mark(key) {
    await this.domain.table("deliveries").put(key, { key, deliveredAt: Date.now() });
  }
};
var DomainPairingStore = class {
  constructor(domain) {
    this.domain = domain;
  }
  get(openId) {
    return this.domain.table("paired_users").get(openId);
  }
  list() {
    return [...this.domain.table("paired_users").entries()].map(([, user]) => user);
  }
  async put(user) {
    await this.domain.table("paired_users").put(user.openId, user);
  }
  async remove(openId) {
    await this.domain.table("paired_users").delete(openId);
  }
};
var DomainTaskStore = class {
  constructor(domain) {
    this.domain = domain;
  }
  get(taskId) {
    return this.domain.table("tasks").get(taskId);
  }
  async put(taskId, task) {
    await this.domain.table("tasks").put(taskId, task);
  }
  list() {
    return [...this.domain.table("tasks").entries()].map(([, task]) => task);
  }
};

// src/gateway/pairing.ts
import { randomInt } from "crypto";
var silentLogger7 = { info() {
}, warn() {
}, error() {
} };
var PairingService = class {
  store;
  now;
  ttlMs;
  maxAttempts;
  generateCode;
  logger;
  paired = /* @__PURE__ */ new Set();
  code;
  loaded = false;
  constructor(options = {}) {
    this.store = options.store;
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? 5 * 6e4;
    this.maxAttempts = options.maxAttempts ?? 5;
    this.generateCode = options.generateCode ?? (() => String(randomInt(0, 1e6)).padStart(6, "0"));
    this.logger = options.logger ?? silentLogger7;
  }
  /** Load persisted paired users once (Storage Domain). */
  async initialize() {
    if (this.loaded) return;
    this.loaded = true;
    const users = this.store?.list() ?? [];
    for (const user of users) this.paired.add(user.openId);
  }
  isPaired(openId) {
    return this.paired.has(openId);
  }
  /** Generate a new six-digit code, replacing any previous active code. */
  generate() {
    const code = this.generateCode();
    const expiresAt = this.now() + this.ttlMs;
    this.code = { value: code, expiresAt, failedAttempts: 0 };
    return { code, expiresAt, remainingMs: this.ttlMs };
  }
  /** Describe the active code (for the config page); expired codes are purged. */
  describeCurrent() {
    if (this.code === void 0) return void 0;
    const remainingMs = this.code.expiresAt - this.now();
    if (remainingMs <= 0) {
      this.code = void 0;
      return void 0;
    }
    return { code: this.code.value, expiresAt: this.code.expiresAt, remainingMs };
  }
  isActive() {
    return this.describeCurrent() !== void 0;
  }
  clear() {
    this.code = void 0;
  }
  /**
   * Attempt to consume the active code. Five consecutive wrong entries
   * invalidate the code even if it has not expired.
   */
  async attempt(openId, chatId, input) {
    await this.initialize();
    const info = this.describeCurrent();
    if (info === void 0 || this.code === void 0) return { ok: false, reason: "inactive" };
    if (input !== info.code) {
      this.code.failedAttempts++;
      if (this.code.failedAttempts >= this.maxAttempts) {
        this.code = void 0;
        this.logger.warn(`feishu-bridge: pairing code invalidated after ${this.maxAttempts} failed attempts`);
        return { ok: false, reason: "locked" };
      }
      return { ok: false, reason: "invalid" };
    }
    this.code = void 0;
    const user = { openId, chatId, pairedAt: this.now() };
    if (this.paired.has(openId)) return { ok: true };
    this.paired.add(openId);
    try {
      await this.store?.put(user);
    } catch (error) {
      this.logger.warn(`feishu-bridge: pairing persist failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { ok: true };
  }
  /** Paired users, newest first, for the config page. */
  async listPaired() {
    await this.initialize();
    return (this.store?.list() ?? []).slice().sort((a, b) => b.pairedAt - a.pairedAt);
  }
  /** Explicitly unbind a paired user from the configuration page. */
  async unpair(openId) {
    await this.initialize();
    this.paired.delete(openId);
    await this.store?.remove(openId);
  }
  /** Remove every temporary code (e.g. plugin unload). Paired users persist. */
  dispose() {
    this.clear();
  }
};

// src/logging.ts
function redactSecrets(message2, secrets) {
  let output = message2;
  const literals = [...new Set(
    secrets.filter((secret) => typeof secret === "string" && secret.length > 0)
  )].sort((a, b) => b.length - a.length);
  for (const secret of literals) output = output.split(secret).join("[REDACTED]");
  return output.replace(
    /((?:"?(?:app_secret|appSecret|tenant_access_token|app_access_token)"?\s*[:=]\s*"?))([^"\s,}&]+)/gi,
    "$1[REDACTED]"
  );
}
function createSafeLogger(logger, secrets) {
  return {
    info: (message2) => logger.info(redactSecrets(message2, secrets)),
    warn: (message2) => logger.warn(redactSecrets(message2, secrets)),
    error: (message2) => logger.error(redactSecrets(message2, secrets))
  };
}

// src/store/session-chat-index.ts
function createIndexedBindingStore(store) {
  const sessionByChat = /* @__PURE__ */ new Map();
  const chatsBySession = /* @__PURE__ */ new Map();
  const unlink = (chatId) => {
    const previous = sessionByChat.get(chatId);
    if (previous === void 0) return;
    sessionByChat.delete(chatId);
    const chats = chatsBySession.get(previous);
    if (chats !== void 0) {
      chats.delete(chatId);
      if (chats.size === 0) chatsBySession.delete(previous);
    }
  };
  const link = (chatId, sessionId) => {
    if (sessionId === void 0 || sessionId.length === 0) {
      unlink(chatId);
      return;
    }
    if (sessionByChat.get(chatId) === sessionId) return;
    unlink(chatId);
    sessionByChat.set(chatId, sessionId);
    let chats = chatsBySession.get(sessionId);
    if (chats === void 0) {
      chats = /* @__PURE__ */ new Set();
      chatsBySession.set(sessionId, chats);
    }
    chats.add(chatId);
  };
  for (const [chatId, binding] of store.entries?.() ?? []) {
    if (binding.sessionId !== void 0) link(chatId, binding.sessionId);
  }
  const indexed = {
    get: (chatId) => store.get(chatId),
    put: async (chatId, binding) => {
      await store.put(chatId, binding);
      link(chatId, binding.sessionId);
    },
    ...store.entries === void 0 ? {} : { entries: () => store.entries() }
  };
  return {
    store: indexed,
    index: {
      // Deterministic choice if (unexpectedly) several chats reference one session.
      chatIdFor: (sessionId) => chatsBySession.get(sessionId)?.values().next().value
    }
  };
}

// src/tasks/task-manager.ts
var TaskManager = class {
  store;
  now;
  firstNumber;
  nextNumber;
  initializing;
  constructor(options) {
    this.store = options.store;
    this.now = options.now ?? Date.now;
    this.firstNumber = options.firstNumber ?? 1e3;
  }
  async init() {
    if (this.nextNumber !== void 0) return;
    if (this.initializing === void 0) {
      this.initializing = Promise.resolve().then(() => {
        let max = this.firstNumber - 1;
        for (const task of this.store.list()) {
          const match = /^T-(\d+)$/.exec(task.taskId);
          if (match !== null) max = Math.max(max, Number(match[1]));
        }
        this.nextNumber = Math.max(this.firstNumber, max + 1);
      });
    }
    await this.initializing;
  }
  async create(input) {
    await this.init();
    const now = this.now();
    const task = {
      taskId: `T-${this.nextNumber++}`,
      chatId: input.chatId,
      sessionId: input.sessionId,
      prompt: input.prompt,
      status: "running",
      createdAt: now,
      startedAt: now,
      ...input.messageId === void 0 ? {} : { messageId: input.messageId }
    };
    await this.store.put(task.taskId, task);
    return task;
  }
  get(taskId) {
    return this.store.get(taskId);
  }
  listRecent(limit = 10, chatId) {
    return this.store.list().filter((task) => chatId === void 0 || task.chatId === chatId).sort((a, b) => b.createdAt - a.createdAt || b.taskId.localeCompare(a.taskId, "en", { numeric: true })).slice(0, Math.max(0, limit));
  }
  async update(taskId, patch) {
    const current = this.store.get(taskId);
    if (current === void 0) return void 0;
    const next = { ...current, ...patch };
    await this.store.put(taskId, next);
    return next;
  }
  /**
   * Reflect a pending approval on the newest active task for this chat.
   */
  async setWaitingApproval(chatId, waiting) {
    const candidates = this.listRecent(100, chatId);
    const active = candidates.find((task) => waiting ? task.status === "running" || task.status === "waiting_approval" : task.status === "waiting_approval");
    if (active === void 0) return;
    await this.update(active.taskId, { status: waiting ? "waiting_approval" : "running" });
  }
};

// src/tasks/feishu-task-sync.ts
var silentLogger8 = { info() {
}, warn() {
}, error() {
} };
var FeishuTaskSync = class {
  api;
  store;
  enabled;
  mutationToolNames;
  tasklistGuid;
  maxCompleted;
  now;
  logger;
  /** One in-flight create promise per local task, so concurrent stream updates cannot duplicate tasks. */
  creatingTasks = /* @__PURE__ */ new Map();
  constructor(options) {
    this.api = options.api;
    this.store = options.store;
    this.enabled = options.enabled;
    this.mutationToolNames = new Set(options.mutationToolNames);
    this.tasklistGuid = options.tasklistGuid !== void 0 && options.tasklistGuid.trim().length > 0 ? options.tasklistGuid.trim() : void 0;
    this.maxCompleted = Math.max(0, options.maxCompleted ?? 20);
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? silentLogger8;
  }
  get isEnabled() {
    return this.enabled;
  }
  isMutationTask(tools) {
    return tools.some((tool) => this.mutationToolNames.has(tool.name));
  }
  /**
   * Called while a prompt streams; creates the Feishu task on the first
   * mutating tool call and immediately writes a "processing" comment.
   */
  async observe(input) {
    if (!this.enabled) return false;
    const inflight = this.creatingTasks.get(input.taskId);
    if (inflight !== void 0) return await inflight;
    const record = this.store.get(input.taskId);
    if (record === void 0) return false;
    if (record.feishuTaskGuid !== void 0) return true;
    if (!this.isMutationTask(input.tools)) return false;
    const creation = this.createTask(input, record);
    this.creatingTasks.set(input.taskId, creation);
    try {
      return await creation;
    } finally {
      if (this.creatingTasks.get(input.taskId) === creation) this.creatingTasks.delete(input.taskId);
    }
  }
  async createTask(input, record) {
    try {
      const created = await this.api.createTask({
        summary: `DSH \xB7 ${truncate(input.prompt.replace(/\s+/g, " ").trim() || "\u4FEE\u6539\u7C7B\u4EFB\u52A1", 80)}`,
        description: [
          "\u7531 dsh-feishu-link \u81EA\u52A8\u540C\u6B65\u7684 DSH \u4EFB\u52A1\u3002",
          `\u4EFB\u52A1\uFF1A${input.taskId}`,
          `\u4F1A\u8BDD\uFF1A${input.sessionId}`,
          `\u8BF7\u6C42\uFF1A${truncate(input.prompt, 1e3)}`
        ].join("\n"),
        ...input.assigneeOpenId === void 0 ? {} : { assigneeOpenId: input.assigneeOpenId },
        ...this.tasklistGuid === void 0 ? {} : { tasklistGuid: this.tasklistGuid }
      });
      if (typeof created.guid !== "string" || created.guid.length === 0) return false;
      await this.store.put(input.taskId, {
        ...record,
        feishuTaskGuid: created.guid,
        mutated: true,
        origin: "plugin"
      });
      await this.comment(created.guid, [
        "\u{1F916} DSH \u6B63\u5728\u5904\u7406",
        `\u4EFB\u52A1\uFF1A${input.taskId}`,
        `\u4F1A\u8BDD\uFF1A${input.sessionId}`
      ].join("\n"));
      return true;
    } catch (error) {
      this.logger.warn(`feishu-bridge: Feishu task create failed: ${errorMessage5(error)}`);
      return false;
    }
  }
  /** Called when the tracked task reaches a terminal state. */
  async finalize(taskId, status, summary, error) {
    if (!this.enabled) return;
    const record = this.store.get(taskId);
    if (record === void 0 || record.feishuTaskGuid === void 0) return;
    const finishedAt = record.finishedAt ?? this.now();
    const completedAt = status === "done" ? finishedAt : void 0;
    const elapsed = Math.max(0, finishedAt - (record.startedAt ?? record.createdAt)) / 1e3;
    const lines = [
      `\u72B6\u6001\uFF1A${STATUS_TEXT[status]}`,
      summary === void 0 ? void 0 : `\u6458\u8981\uFF1A${truncate(summary, 1e3)}`,
      error === void 0 ? void 0 : `\u9519\u8BEF\uFF1A${truncate(error, 1e3)}`
    ].filter((line) => line !== void 0);
    let updated = true;
    let permanent = false;
    try {
      await this.api.updateTask(record.feishuTaskGuid, {
        ...completedAt === void 0 ? {} : { completedAt },
        description: [
          "\u7531 dsh-feishu-link \u81EA\u52A8\u540C\u6B65\u7684 DSH \u4EFB\u52A1\u3002",
          `\u4EFB\u52A1\uFF1A${taskId}`,
          `\u4F1A\u8BDD\uFF1A${record.sessionId}`,
          `\u8BF7\u6C42\uFF1A${truncate(record.prompt, 1e3)}`,
          ...lines
        ].join("\n")
      });
    } catch (error2) {
      updated = false;
      permanent = isPermanentTaskSyncError(error2);
      this.logger.warn(`feishu-bridge: Feishu task update failed: ${errorMessage5(error2)}`);
    }
    if (permanent) {
      await this.giveUp(taskId, record);
      return;
    }
    const commentLines = status === "done" ? [
      `\u2705 \u5DF2\u5B8C\u6210 \xB7 \u8017\u65F6 ${elapsed.toFixed(1)}s`,
      summary === void 0 ? void 0 : `\u6458\u8981\uFF1A${truncate(summary, 1500)}`
    ] : [
      `${status === "cancelled" ? "\u23F9 \u5DF2\u4E2D\u65AD" : "\u274C \u5904\u7406\u5931\u8D25"} \xB7 \u8017\u65F6 ${elapsed.toFixed(1)}s`,
      `\u539F\u56E0\uFF1A${truncate(error ?? summary ?? STATUS_TEXT[status], 1e3)}`
    ];
    const commented = await this.comment(
      record.feishuTaskGuid,
      commentLines.filter((line) => line !== void 0).join("\n")
    );
    if (commented === "permanent") {
      await this.giveUp(taskId, record);
      return;
    }
    if (updated && commented === "ok") {
      const latest = this.store.get(taskId) ?? record;
      await this.store.put(taskId, { ...latest, feishuTaskClosedAt: this.now() });
    }
    if (completedAt !== void 0) await this.pruneCompleted();
  }
  /**
   * Startup reconciliation: retry terminal tasks whose Feishu completion
   * update/comment failed or was interrupted (e.g. by a plugin reload).
   */
  async reconcile() {
    if (!this.enabled) return;
    const terminal = /* @__PURE__ */ new Set(["done", "failed", "cancelled"]);
    for (const record of this.store.list()) {
      if (record.feishuTaskGuid === void 0 || record.feishuTaskClosedAt !== void 0) continue;
      if (!terminal.has(record.status)) continue;
      await this.finalize(record.taskId, record.status, record.summary, record.error);
    }
  }
  /**
   * Fetch a user-sent task's details and attachments with the bot identity.
   * Never throws: callers turn failures into a friendly reply.
   */
  async loadUserTask(taskGuid) {
    if (!this.enabled) {
      return { ok: false, reason: "error", message: "\u98DE\u4E66\u4EFB\u52A1\u540C\u6B65\u672A\u542F\u7528\uFF08syncMutationTasks=false\uFF09" };
    }
    if (typeof this.api.getTask !== "function") {
      return { ok: false, reason: "error", message: "\u5F53\u524D\u4F20\u8F93\u5C42\u4E0D\u652F\u6301\u83B7\u53D6\u98DE\u4E66\u4EFB\u52A1" };
    }
    let detail;
    try {
      detail = await this.api.getTask(taskGuid);
    } catch (error) {
      if (errorCode(error) === 403) {
        return {
          ok: false,
          reason: "forbidden",
          message: "\u673A\u5668\u4EBA\u65E0\u6743\u8BFB\u53D6\u8BE5\u4EFB\u52A1\u3002\u8BF7\u5C06\u673A\u5668\u4EBA\u6DFB\u52A0\u4E3A\u8BE5\u4EFB\u52A1\u7684\u8D1F\u8D23\u4EBA\u6216\u5173\u6CE8\u4EBA\u540E\u91CD\u8BD5\u3002"
        };
      }
      return { ok: false, reason: "error", message: `\u8BFB\u53D6\u98DE\u4E66\u4EFB\u52A1\u5931\u8D25\uFF1A${errorMessage5(error)}` };
    }
    if (detail === void 0) return { ok: false, reason: "not_found", message: "\u672A\u627E\u5230\u8BE5\u98DE\u4E66\u4EFB\u52A1\uFF0C\u53EF\u80FD\u5DF2\u88AB\u5220\u9664\u3002" };
    const attachments = [];
    if (typeof this.api.listAttachments === "function" && typeof this.api.downloadAttachment === "function") {
      try {
        const list = await this.api.listAttachments(taskGuid);
        for (let index = 0; index < list.length; index++) {
          const attachment = list[index];
          if (attachment.url === void 0) continue;
          try {
            const buffer = await this.api.downloadAttachment(attachment.url);
            attachments.push({ name: attachment.name || `attachment-${index + 1}`, buffer });
          } catch (error) {
            this.logger.warn(`feishu-bridge: Feishu task attachment download failed (${attachment.name}): ${errorMessage5(error)}`);
          }
        }
      } catch (error) {
        if (errorCode(error) === 403) {
          return {
            ok: false,
            reason: "forbidden",
            message: "\u673A\u5668\u4EBA\u65E0\u6743\u8BFB\u53D6\u8BE5\u4EFB\u52A1\u3002\u8BF7\u5C06\u673A\u5668\u4EBA\u6DFB\u52A0\u4E3A\u8BE5\u4EFB\u52A1\u7684\u8D1F\u8D23\u4EBA\u6216\u5173\u6CE8\u4EBA\u540E\u91CD\u8BD5\u3002"
          };
        }
        this.logger.warn(`feishu-bridge: Feishu task attachment list failed: ${errorMessage5(error)}`);
      }
    }
    return {
      ok: true,
      title: detail.summary?.trim() || "\u98DE\u4E66\u4EFB\u52A1",
      description: detail.description?.trim() ?? "",
      completed: detail.completedAt !== void 0 && detail.completedAt !== "0" && detail.completedAt !== "",
      attachments
    };
  }
  /** Link the local task to a user-origin Feishu task and write the start comment. */
  async attachUserTask(input) {
    if (!this.enabled) return;
    const record = this.store.get(input.taskId);
    if (record === void 0) return;
    await this.store.put(input.taskId, {
      ...record,
      feishuTaskGuid: input.guid,
      origin: "user"
    });
    await this.comment(input.guid, [
      "\u{1F916} DSH \u5DF2\u5F00\u59CB\u5904\u7406",
      `\u4EFB\u52A1\uFF1A${input.title}`,
      ...input.projectTitle === void 0 || input.projectTitle.length === 0 ? [] : [`\u9879\u76EE\uFF1A${input.projectTitle}`],
      `\u4F1A\u8BDD\uFF1A${input.sessionId}`,
      `\u672C\u5730\u4EFB\u52A1\uFF1A${input.taskId}`
    ].join("\n"));
  }
  /** Keep at most maxCompleted completed synced tasks; delete older ones from Feishu. */
  async pruneCompleted() {
    if (!this.enabled) return;
    const completed = this.store.list().filter((task) => task.feishuTaskGuid !== void 0 && task.status === "done").sort((a, b) => (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt));
    for (const task of completed.slice(this.maxCompleted)) {
      if (task.feishuTaskGuid === void 0) continue;
      try {
        await this.api.deleteTask(task.feishuTaskGuid);
        const { feishuTaskGuid: _removed, ...rest } = task;
        await this.store.put(task.taskId, rest);
      } catch (error) {
        this.logger.warn(`feishu-bridge: Feishu task cleanup failed (${task.feishuTaskGuid}): ${errorMessage5(error)}`);
      }
    }
  }
  async giveUp(taskId, record) {
    const latest = this.store.get(taskId) ?? record;
    await this.store.put(taskId, { ...latest, feishuTaskClosedAt: this.now() });
    this.logger.info(`feishu-bridge: Feishu task ${taskId} is no longer accessible; stopping completion retries`);
  }
  async comment(guid, content) {
    if (this.api.addComment === void 0) return "ok";
    try {
      await this.api.addComment(guid, content);
      return "ok";
    } catch (error) {
      this.logger.warn(`feishu-bridge: Feishu task comment failed: ${errorMessage5(error)}`);
      return isPermanentTaskSyncError(error) ? "permanent" : "failed";
    }
  }
};
var STATUS_TEXT = {
  queued: "\u6392\u961F\u4E2D",
  running: "\u8FD0\u884C\u4E2D",
  waiting_approval: "\u7B49\u5F85\u5BA1\u6279",
  done: "\u5DF2\u5B8C\u6210",
  failed: "\u5931\u8D25",
  cancelled: "\u5DF2\u4E2D\u65AD"
};
function truncate(text, max) {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}\u2026`;
}
function errorMessage5(error) {
  return error instanceof Error ? error.message : String(error);
}
function errorCode(error) {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = error.code;
    if (typeof code === "number") return code;
  }
  const match = /\(code (\d+)\)/.exec(errorMessage5(error));
  return match === null ? void 0 : Number(match[1]);
}
function taskSyncHttpStatus(error) {
  if (typeof error === "object" && error !== null) {
    const record = error;
    const responseStatus = record.response?.status;
    if (typeof responseStatus === "number") return responseStatus;
    if (typeof responseStatus === "string" && /^\d{3}$/.test(responseStatus)) return Number(responseStatus);
    if (typeof record.status === "number") return record.status;
  }
  const match = /(?:status code|HTTP)\s+(\d{3})/i.exec(errorMessage5(error)) ?? /\(code (\d+)\)/.exec(errorMessage5(error));
  return match === null ? errorCode(error) : Number(match[1]);
}
function isPermanentTaskSyncError(error) {
  const status = taskSyncHttpStatus(error);
  return status === 400 || status === 403 || status === 404 || status === 410 || status === 422;
}

// src/automation/automation-observer.ts
var silentLogger9 = { info() {
}, warn() {
}, error() {
} };
function asRecord3(value) {
  return typeof value === "object" && value !== null ? value : void 0;
}
function textOfContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (typeof block === "string") parts.push(block);
    else {
      const record = asRecord3(block);
      if (record?.type === "text" && typeof record.text === "string") parts.push(record.text);
    }
  }
  return parts.join("\n");
}
function parseScheduleReminders(text) {
  const lines = text.split(/\r?\n/);
  if (lines[0] === "[SCHEDULE REMINDER]") {
    const idLine = lines.find((line) => line.startsWith("schedule_id_json: "));
    const occurrenceLine = lines.find((line) => line.startsWith("occurrence_at: "));
    if (idLine === void 0 || occurrenceLine === void 0) return void 0;
    try {
      const scheduleId = JSON.parse(idLine.slice("schedule_id_json: ".length));
      if (typeof scheduleId !== "string") return void 0;
      return [{ scheduleId, occurrenceAt: occurrenceLine.slice("occurrence_at: ".length).trim() }];
    } catch {
      return void 0;
    }
  }
  if (lines[0] === "[SCHEDULE REMINDER BATCH]") {
    const jsonLine = lines.find((line) => line.startsWith("reminders_json: "));
    if (jsonLine === void 0) return void 0;
    try {
      const rows = JSON.parse(jsonLine.slice("reminders_json: ".length));
      if (!Array.isArray(rows)) return void 0;
      const result = [];
      for (const row of rows) {
        const record = asRecord3(row);
        if (record === void 0 || typeof record.schedule_id !== "string" || typeof record.occurrence_at !== "string") continue;
        result.push({ scheduleId: record.schedule_id, occurrenceAt: record.occurrence_at });
      }
      return result.length > 0 ? result : void 0;
    } catch {
      return void 0;
    }
  }
  return void 0;
}
var AutomationObserver = class {
  options;
  logger;
  now;
  disposers = [];
  openTurn = /* @__PURE__ */ new Map();
  turnText = /* @__PURE__ */ new Map();
  pendingSchedule = /* @__PURE__ */ new Map();
  jobOrigin = /* @__PURE__ */ new Map();
  handled = /* @__PURE__ */ new Set();
  disposed = false;
  constructor(options) {
    this.options = options;
    this.logger = options.logger ?? silentLogger9;
    this.now = options.now ?? Date.now;
    if (typeof options.rootEvents.on === "function") {
      this.listen("session/event", (session, event) => {
        this.handleSessionEvent(session, event);
      });
      this.listen("goal/changed", (payload) => {
        this.handleGoalChanged(payload);
      });
    }
    this.subscribeJobs();
  }
  dispose() {
    this.disposed = true;
    for (const dispose of this.disposers.splice(0)) {
      try {
        dispose();
      } catch {
      }
    }
    this.openTurn.clear();
    this.turnText.clear();
    this.pendingSchedule.clear();
    this.jobOrigin.clear();
    this.handled.clear();
  }
  listen(eventName, listener) {
    try {
      const disposer = this.options.rootEvents.on(eventName, listener);
      if (typeof disposer === "function") this.disposers.push(disposer);
    } catch (error) {
      this.logger.warn(`feishu-bridge: could not listen to ${eventName}: ${errorMessage6(error)}`);
    }
  }
  subscribeJobs() {
    const jobs = asRecord3(this.options.optionalService?.("jobs"));
    const events = asRecord3(jobs?.events);
    if (typeof events?.subscribe !== "function") return;
    try {
      const unsubscribe = events.subscribe(
        { owners: "all" },
        (event) => {
          this.handleJobEvent(event);
        }
      );
      if (typeof unsubscribe === "function") this.disposers.push(unsubscribe);
    } catch (error) {
      this.logger.warn(`feishu-bridge: could not subscribe to jobs: ${errorMessage6(error)}`);
    }
  }
  originOfCurrentTurn(sessionId) {
    return this.openTurn.get(sessionId)?.origin;
  }
  handleSessionEvent(session, event) {
    if (this.disposed) return;
    const sessionRecord = asRecord3(session);
    const eventRecord = asRecord3(event);
    const sessionId = sessionRecord?.id;
    const type = eventRecord?.type;
    const data = asRecord3(eventRecord?.data);
    if (typeof sessionId !== "string" || typeof type !== "string" || data === void 0) return;
    if (type === "turn/start") {
      const turn = typeof data.turn === "number" ? data.turn : void 0;
      if (turn === void 0) return;
      this.openTurn.set(sessionId, { turn, origin: "other" });
      this.turnText.set(`${sessionId}:${turn}`, "");
      return;
    }
    if (type === "assistant/message") {
      const turn = typeof data.turn === "number" ? data.turn : void 0;
      const message2 = asRecord3(data.message);
      const text = textOfContent(message2?.content);
      if (turn === void 0 || text.trim().length === 0) return;
      this.turnText.set(`${sessionId}:${turn}`, text);
      return;
    }
    if (type === "user/message") {
      const source = asRecord3(data.source);
      const kind = typeof source?.kind === "string" ? source.kind : "other";
      const open = this.openTurn.get(sessionId);
      const turn = open?.turn;
      if (open !== void 0) open.origin = kind;
      if (kind === "schedule") {
        const reminders = parseScheduleReminders(textOfContent(data.content));
        if (reminders === void 0 || turn === void 0) return;
        const chatId = this.options.findChatBySession(sessionId);
        if (chatId === void 0) return;
        const key = `${sessionId}:${turn}`;
        const previous = this.pendingSchedule.get(key);
        this.pendingSchedule.set(key, {
          sessionId,
          chatId,
          turn,
          scheduleIds: [.../* @__PURE__ */ new Set([...previous?.scheduleIds ?? [], ...reminders.map((item) => item.scheduleId)])],
          startedAt: previous?.startedAt ?? this.now()
        });
      }
      return;
    }
    if (type === "job/registered") {
      const jobId = typeof data.jobId === "string" ? data.jobId : void 0;
      if (jobId === void 0) return;
      const origin = this.originOfCurrentTurn(sessionId) ?? "other";
      this.jobOrigin.set(jobId, origin);
      return;
    }
    if (type === "turn/end") {
      const turn = typeof data.turn === "number" ? data.turn : void 0;
      if (turn === void 0) return;
      const open = this.openTurn.get(sessionId);
      if (open !== void 0 && open.turn === turn) this.openTurn.delete(sessionId);
      const key = `${sessionId}:${turn}`;
      const pending = this.pendingSchedule.get(key);
      if (pending !== void 0) {
        this.pendingSchedule.delete(key);
        const reason = asRecord3(data.reason);
        const reasonKind = typeof reason?.kind === "string" ? reason.kind : "unknown";
        const outcome = reasonKind === "completed" ? "completed" : reasonKind === "error" ? "failed" : reasonKind === "aborted" ? "cancelled" : reasonKind === "blocked" ? "blocked" : "incomplete";
        const errorRecord = asRecord3(reason?.error);
        const detail = reasonKind === "error" ? typeof errorRecord?.message === "string" ? errorRecord.message : "\u6267\u884C\u5931\u8D25" : reasonKind === "aborted" ? "\u6267\u884C\u88AB\u53D6\u6D88" : reasonKind === "max-tokens" ? "\u8FBE\u5230\u6700\u5927\u8F93\u51FA\u957F\u5EA6" : void 0;
        void this.deliver({
          kind: "schedule",
          key: `schedule:${sessionId}:${turn}:${pending.scheduleIds.join(",")}`,
          sessionId,
          chatId: pending.chatId,
          title: `\u5B9A\u65F6\u4EFB\u52A1${pending.scheduleIds.length > 0 ? ` ${pending.scheduleIds.join("\u3001")}` : ""} \u5DF2\u89E6\u53D1`,
          outcome,
          startedAt: pending.startedAt,
          finishedAt: this.now(),
          summary: this.turnText.get(key) ?? "",
          ...detail === void 0 ? {} : { detail }
        });
        this.turnText.delete(key);
      }
      return;
    }
  }
  handleGoalChanged(payload) {
    if (this.disposed) return;
    const record = asRecord3(payload);
    const agent = asRecord3(record?.agent);
    const change = asRecord3(record?.change);
    const operation = typeof change?.operation === "string" ? change.operation : void 0;
    if (operation !== "complete" && operation !== "block") return;
    const sessionId = typeof agent?.id === "string" ? agent.id : void 0;
    if (sessionId === void 0) return;
    const chatId = this.options.findChatBySession(sessionId);
    if (chatId === void 0) return;
    if (this.originOfCurrentTurn(sessionId) === "feishu-bridge") return;
    const ref = asRecord3(change?.ref);
    const goal = asRecord3(change?.goal);
    const goalId = typeof ref?.id === "string" ? ref.id : typeof goal?.id === "string" ? goal.id : "goal";
    const revision = typeof ref?.revision === "number" ? ref.revision : 0;
    const blocked = asRecord3(goal?.blockedReason);
    const detail = operation === "block" ? typeof blocked?.message === "string" ? blocked.message : "Goal \u5DF2\u963B\u585E" : void 0;
    void this.deliver({
      kind: "goal",
      key: `goal:${sessionId}:${goalId}:${revision}:${operation}`,
      sessionId,
      chatId,
      title: typeof goal?.objective === "string" && goal.objective.trim().length > 0 ? goal.objective : "Goal",
      outcome: operation === "complete" ? "completed" : "blocked",
      ...detail === void 0 ? {} : { detail }
    });
  }
  handleJobEvent(event) {
    if (this.disposed) return;
    const record = asRecord3(event);
    if (record?.type !== "settled") return;
    if (record.cause === "teardown") return;
    const job = asRecord3(record.job);
    const sessionId = typeof job?.owner === "string" ? job.owner : void 0;
    if (sessionId === void 0) return;
    const chatId = this.options.findChatBySession(sessionId);
    if (chatId === void 0) return;
    const jobId = typeof job?.id === "string" ? job.id : void 0;
    if (jobId === void 0) return;
    if (this.openTurn.has(sessionId)) return;
    try {
      if (this.options.isSessionRunning?.(sessionId) === true) return;
    } catch {
    }
    const status = typeof job?.status === "string" ? job.status : "failed";
    const outcome = status === "completed" ? "completed" : status === "killed" ? "cancelled" : "failed";
    const exitCode = typeof job?.exitCode === "number" ? job.exitCode : void 0;
    const isFailure = outcome === "completed" && exitCode !== void 0 && exitCode !== 0;
    void this.deliver({
      kind: "job",
      key: `job:${sessionId}:${jobId}`,
      sessionId,
      chatId,
      title: typeof job?.label === "string" && job.label.length > 0 ? job.label : `\u540E\u53F0\u4F5C\u4E1A ${jobId}`,
      outcome: isFailure ? "failed" : outcome,
      startedAt: typeof job?.startedAt === "number" ? job.startedAt : void 0,
      finishedAt: typeof job?.finishedAt === "number" ? job.finishedAt : this.now(),
      ...typeof job?.detail === "string" && job.detail.length > 0 ? { detail: job.detail } : {},
      ...exitCode === void 0 ? {} : { summary: `exit code: ${exitCode}` }
    });
  }
  async deliver(input) {
    if (this.disposed || this.handled.has(input.key)) return;
    this.handled.add(input.key);
    try {
      if (await this.options.hasDelivered(input.key)) {
        return;
      }
      const card = buildAutomationCard({
        kind: input.kind,
        sessionId: input.sessionId,
        title: input.title,
        outcome: input.outcome,
        ...input.summary === void 0 ? {} : { summary: input.summary },
        ...input.detail === void 0 ? {} : { detail: input.detail },
        ...input.startedAt === void 0 ? {} : { startedAt: input.startedAt },
        ...input.finishedAt === void 0 ? {} : { finishedAt: input.finishedAt }
      });
      await this.options.sendCard(input.chatId, card);
      await this.options.markDelivered(input.key);
    } catch (error) {
      this.handled.delete(input.key);
      this.logger.warn(`feishu-bridge: automation notification failed: ${errorMessage6(error)}`);
    }
  }
};
function errorMessage6(error) {
  return error instanceof Error ? error.message : String(error);
}

// src/config-rpc.ts
var CONFIG_RPC_CHANNEL = "/feishu-bridge-config";
function ok(value) {
  return { ok: true, value };
}
function fail(code, message2) {
  return { ok: false, error: { code, message: message2, details: {} } };
}
function validateConfigPatch(value) {
  if (typeof value !== "object" || value === null) throw new Error("\u4FDD\u5B58\u5185\u5BB9\u683C\u5F0F\u65E0\u6548");
  const record = value;
  const patch = {};
  if (record.appId !== void 0) {
    if (typeof record.appId !== "string") throw new Error("appId \u5FC5\u987B\u662F\u5B57\u7B26\u4E32");
    const appId = record.appId.trim();
    if (appId.length > 0 && !/^cli_[0-9a-f]{16}$/.test(appId)) {
      throw new Error("App ID \u683C\u5F0F\u65E0\u6548\uFF1A\u5E94\u4E3A cli_ \u52A0 16 \u4F4D\u5341\u516D\u8FDB\u5236\u5B57\u7B26");
    }
    patch.appId = appId;
  }
  if (record.appSecretEnv !== void 0) {
    if (typeof record.appSecretEnv !== "string") throw new Error("appSecretEnv \u5FC5\u987B\u662F\u5B57\u7B26\u4E32");
    const ref = record.appSecretEnv.trim();
    if (ref.length > 0 && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(ref)) {
      throw new Error("appSecretEnv \u5FC5\u987B\u662F\u4E00\u4E2A\u5408\u6CD5\u7684\u73AF\u5883\u53D8\u91CF/\u51ED\u636E\u5F15\u7528\u540D\uFF08\u5B57\u6BCD\u3001\u6570\u5B57\u3001\u4E0B\u5212\u7EBF\uFF09");
    }
    patch.appSecretEnv = ref;
  }
  if (record.appSecret !== void 0) {
    if (typeof record.appSecret !== "string") throw new Error("appSecret \u5FC5\u987B\u662F\u5B57\u7B26\u4E32");
    if (record.appSecret.trim().length > 0) patch.appSecret = record.appSecret.trim();
  }
  if (record.defaultCwd !== void 0) {
    if (typeof record.defaultCwd !== "string" || record.defaultCwd.trim().length === 0) throw new Error("defaultCwd \u4E0D\u80FD\u4E3A\u7A7A");
    patch.defaultCwd = record.defaultCwd.trim();
  }
  if (record.allowedWorkspaces !== void 0) {
    if (!Array.isArray(record.allowedWorkspaces) || record.allowedWorkspaces.some((item) => typeof item !== "string")) {
      throw new Error("allowedWorkspaces \u5FC5\u987B\u662F\u5B57\u7B26\u4E32\u6570\u7EC4");
    }
    patch.allowedWorkspaces = record.allowedWorkspaces.map((item) => item.trim()).filter((item) => item.length > 0);
  }
  if (record.streaming !== void 0) {
    if (typeof record.streaming !== "boolean") throw new Error("streaming \u5FC5\u987B\u662F\u5E03\u5C14\u503C");
    patch.streaming = record.streaming;
  }
  if (record.approvalMode !== void 0) {
    if (record.approvalMode !== "feishu-first" && record.approvalMode !== "race") throw new Error("approvalMode \u53EA\u80FD\u662F feishu-first \u6216 race");
    patch.approvalMode = record.approvalMode;
  }
  if (record.questionMode !== void 0) {
    if (record.questionMode !== "feishu-first" && record.questionMode !== "race" && record.questionMode !== "desktop") {
      throw new Error("questionMode \u53EA\u80FD\u662F feishu-first\u3001race \u6216 desktop");
    }
    patch.questionMode = record.questionMode;
  }
  if (record.approvalTimeoutSec !== void 0) {
    if (typeof record.approvalTimeoutSec !== "number" || !Number.isFinite(record.approvalTimeoutSec) || record.approvalTimeoutSec < 10 || record.approvalTimeoutSec > 3600) {
      throw new Error("approvalTimeoutSec \u5FC5\u987B\u5728 10 \u5230 3600 \u79D2\u4E4B\u95F4");
    }
    patch.approvalTimeoutSec = record.approvalTimeoutSec;
  }
  if (record.pinConsole !== void 0) {
    if (typeof record.pinConsole !== "boolean") throw new Error("pinConsole \u5FC5\u987B\u662F\u5E03\u5C14\u503C");
    patch.pinConsole = record.pinConsole;
  }
  if (record.autoSendFiles !== void 0) {
    if (typeof record.autoSendFiles !== "boolean") throw new Error("autoSendFiles \u5FC5\u987B\u662F\u5E03\u5C14\u503C");
    patch.autoSendFiles = record.autoSendFiles;
  }
  if (record.syncMutationTasks !== void 0) {
    if (typeof record.syncMutationTasks !== "boolean") throw new Error("syncMutationTasks \u5FC5\u987B\u662F\u5E03\u5C14\u503C");
    patch.syncMutationTasks = record.syncMutationTasks;
  }
  if (record.mutationToolNames !== void 0) {
    if (!Array.isArray(record.mutationToolNames) || record.mutationToolNames.some((item) => typeof item !== "string")) {
      throw new Error("mutationToolNames \u5FC5\u987B\u662F\u5B57\u7B26\u4E32\u6570\u7EC4");
    }
    patch.mutationToolNames = record.mutationToolNames.map((item) => item.trim()).filter((item) => item.length > 0);
  }
  if (record.feishuTaskListGuid !== void 0) {
    if (typeof record.feishuTaskListGuid !== "string") throw new Error("feishuTaskListGuid \u5FC5\u987B\u662F\u5B57\u7B26\u4E32");
    patch.feishuTaskListGuid = record.feishuTaskListGuid.trim();
  }
  if (record.feishuTaskMaxCompleted !== void 0) {
    if (typeof record.feishuTaskMaxCompleted !== "number" || !Number.isFinite(record.feishuTaskMaxCompleted) || record.feishuTaskMaxCompleted < 0 || record.feishuTaskMaxCompleted > 1e3 || !Number.isInteger(record.feishuTaskMaxCompleted)) {
      throw new Error("feishuTaskMaxCompleted \u5FC5\u987B\u662F 0 \u5230 1000 \u7684\u6574\u6570");
    }
    patch.feishuTaskMaxCompleted = record.feishuTaskMaxCompleted;
  }
  return patch;
}
function registerConfigRpc(ctx, deps) {
  const owner = ctx;
  if (typeof owner.inject !== "function") return;
  try {
    owner.inject(["connection", "webServer", "configEditor"], (scope) => {
      const rpc = scope.connection?.rpc;
      if (rpc === void 0 || typeof rpc.handle !== "function") return void 0;
      const handle = rpc.handle;
      const dispose = handle.call(rpc, CONFIG_RPC_CHANNEL, async (method, payload, signal, peer) => {
        try {
          if (peer?.principal?.kind !== "owner") return fail("feishu-bridge/forbidden", "\u4EC5\u672C\u673A DSH \u6240\u6709\u8005\u53EF\u4FEE\u6539\u6B64\u63D2\u4EF6\u914D\u7F6E");
          if (signal?.aborted === true) return fail("feishu-bridge/aborted", "\u8BF7\u6C42\u5DF2\u53D6\u6D88");
          if (method === "get") return ok(await deps.snapshot());
          if (method === "save") {
            const patch = validateConfigPatch(payload);
            await deps.save(patch);
            return ok(null);
          }
          if (method === "pairing.generate") {
            return ok(await deps.generatePairingCode());
          }
          if (method === "pairing.list") {
            return ok(await deps.listPairedUsers());
          }
          if (method === "pairing.unpair") {
            const record = payload;
            if (typeof record?.openId !== "string" || record.openId.length === 0) return fail("feishu-bridge/bad-request", "\u7F3A\u5C11 openId");
            await deps.unpairUser(record.openId);
            return ok(await deps.listPairedUsers());
          }
          if (method === "registration.begin") {
            if (deps.registrationBegin === void 0) return fail("feishu-bridge/unavailable", "\u5F53\u524D\u73AF\u5883\u4E0D\u652F\u6301\u626B\u7801\u7ED1\u5B9A");
            const info = await deps.registrationBegin();
            return ok({ state: "pending", ...info });
          }
          if (method === "registration.status") {
            if (deps.registrationPoll === void 0) return fail("feishu-bridge/unavailable", "\u5F53\u524D\u73AF\u5883\u4E0D\u652F\u6301\u626B\u7801\u7ED1\u5B9A");
            const result = await deps.registrationPoll();
            if (result.state === "ok") {
              await deps.save({ appId: result.appId, appSecret: result.appSecret });
              deps.registrationCancel?.();
              return ok({ state: "saved", appId: result.appId });
            }
            return ok(result);
          }
          if (method === "registration.cancel") {
            deps.registrationCancel?.();
            return ok(null);
          }
          return fail("feishu-bridge/unknown-method", `\u672A\u77E5\u65B9\u6CD5 ${method}`);
        } catch (error) {
          return fail("feishu-bridge/request-failed", error instanceof Error ? error.message : String(error));
        }
      });
      if (typeof scope.effect === "function") {
        scope.effect(() => dispose, "feishu-bridge: configuration RPC");
      }
      return void 0;
    });
  } catch (error) {
    owner.logger?.warn?.(`feishu-bridge: configuration RPC unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// src/questions/question-broker.ts
import { randomUUID as randomUUID4 } from "crypto";

// src/questions/question-card.ts
var RECOMMENDED_SUFFIX = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i;
function splitRecommendedLabel(label) {
  const recommended = RECOMMENDED_SUFFIX.test(label);
  return { label: recommended ? label.replace(RECOMMENDED_SUFFIX, "") : label, recommended };
}
function truncate2(text, max) {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}\u2026`;
}
function button(label, value, type = "default") {
  return {
    tag: "button",
    text: { tag: "plain_text", content: truncate2(label, 60) },
    type,
    behaviors: [{ type: "callback", value }]
  };
}
function buildQuestionCard(state) {
  const elements = [];
  if (!state.settled) {
    elements.push({ tag: "markdown", content: "DSH \u9700\u8981\u4F60\u7684\u56DE\u7B54\u624D\u80FD\u7EE7\u7EED\u3002\u8BF7\u70B9\u51FB\u9009\u9879\uFF0C\u6216\u6309\u63D0\u793A\u76F4\u63A5\u56DE\u590D\u6587\u5B57\u3002" });
  }
  state.questions.forEach((question, questionIndex) => {
    const heading = question.header?.trim();
    const title = heading === void 0 || heading.length === 0 ? `\u95EE\u9898 ${questionIndex + 1}` : `\u95EE\u9898 ${questionIndex + 1} \xB7 ${heading}`;
    const parts = [`**${title}**`, question.question];
    if (question.detail !== void 0 && question.detail.trim().length > 0) parts.push(truncate2(question.detail.trim(), 1500));
    if (!question.committed && question.multiSelect) parts.push("\uFF08\u53EF\u591A\u9009\uFF1A\u9009\u597D\u540E\u70B9\u300C\u63D0\u4EA4\u6B64\u9898\u300D\uFF09");
    elements.push({ tag: "markdown", content: parts.join("\n") });
    if (question.committed) {
      const answer = question.selected.length > 0 ? question.selected.join("\u3001") : "";
      const custom = question.custom?.trim() ?? "";
      const summary = [answer, custom].filter((text) => text.length > 0).join("\uFF1B");
      elements.push({ tag: "markdown", content: summary.length > 0 ? `\u2705 \u5DF2\u56DE\u7B54\uFF1A${truncate2(summary, 500)}` : "\u23ED \u5DF2\u8DF3\u8FC7\u6B64\u9898" });
      return;
    }
    if (state.settled) return;
    question.options.forEach((option, optionIndex) => {
      const isSelected = question.selected.includes(option.label);
      elements.push(button(
        `${question.multiSelect && isSelected ? "\u2705 " : ""}${option.displayLabel}`,
        {
          type: "question:pick",
          requestId: state.requestId,
          questionId: question.id,
          optionIndex
        },
        !question.multiSelect && isSelected ? "primary" : "default"
      ));
      if (option.description !== void 0 && option.description.trim().length > 0) {
        elements.push({ tag: "markdown", content: `\u3000${truncate2(option.description.trim(), 300)}` });
      }
    });
    if (question.awaitingText === true) {
      elements.push({ tag: "markdown", content: "\u270D\uFE0F \u8BF7\u76F4\u63A5\u56DE\u590D\u4E00\u6761\u6587\u5B57\u4F5C\u4E3A\u672C\u9898\u7B54\u6848\uFF08\u53D1\u9001 `/cancel` \u53EF\u8DF3\u8FC7\u6B64\u9898\uFF09\u3002" });
    } else {
      if (question.multiSelect) {
        elements.push(button("\u63D0\u4EA4\u6B64\u9898", {
          type: "question:submit",
          requestId: state.requestId,
          questionId: question.id
        }, "primary"));
      }
      elements.push(button("\u5176\u4ED6\u2026\uFF08\u56DE\u590D\u6587\u5B57\uFF09", {
        type: "question:text",
        requestId: state.requestId,
        questionId: question.id
      }));
      elements.push(button("\u8DF3\u8FC7\u6B64\u9898", {
        type: "question:skip",
        requestId: state.requestId,
        questionId: question.id
      }));
    }
    if (question.awaitingText === true) {
      elements.push(button("\u8DF3\u8FC7\u6B64\u9898", {
        type: "question:skip",
        requestId: state.requestId,
        questionId: question.id
      }));
    }
  });
  if (state.settled) {
    elements.push({
      tag: "markdown",
      content: state.cancelled ? "**\u95EE\u9898\u5DF2\u53D6\u6D88\uFF0C\u7B49\u5F85\u5DF2\u7ED3\u675F\u3002**" : state.answeredOnDesktop === true ? "**\u5DF2\u5728\u684C\u9762\u7AEF\u56DE\u7B54\uFF0CDSH \u4F1A\u7EE7\u7EED\u5904\u7406\u3002\u6B64\u5361\u7247\u4E0D\u518D\u9700\u8981\u64CD\u4F5C\u3002**" : "**\u7B54\u6848\u5DF2\u63D0\u4EA4\uFF0CDSH \u4F1A\u7EE7\u7EED\u5904\u7406\u3002**"
    });
  }
  return {
    schema: "2.0",
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: state.settled ? state.cancelled ? "grey" : "green" : "orange",
      title: {
        tag: "plain_text",
        content: state.settled ? state.cancelled ? "DSH \u63D0\u95EE \xB7 \u5DF2\u53D6\u6D88" : state.answeredOnDesktop === true ? "DSH \u63D0\u95EE \xB7 \u684C\u9762\u7AEF\u5DF2\u56DE\u7B54" : "DSH \u63D0\u95EE \xB7 \u5DF2\u56DE\u7B54" : "DSH \u63D0\u95EE \xB7 \u7B49\u5F85\u56DE\u7B54"
      }
    },
    body: { elements }
  };
}

// src/questions/question-broker.ts
var silentLogger10 = { info() {
}, warn() {
}, error() {
} };
var UserQuestionBroker = class {
  messaging;
  logger;
  runs = /* @__PURE__ */ new Map();
  disposed = false;
  constructor(options) {
    this.messaging = options.messaging;
    this.logger = options.logger ?? silentLogger10;
  }
  async handle(chatId, request, options = {}) {
    if (this.disposed) throw new Error("feishu-bridge: user questions are no longer available");
    const id = randomUUID4();
    let resolveAnswer;
    let rejectAnswer;
    const answer = new Promise((resolve3, reject) => {
      resolveAnswer = resolve3;
      rejectAnswer = reject;
    });
    const run = {
      id,
      chatId,
      states: request.questions.map((question) => ({
        id: question.id,
        question: question.question,
        ...question.detail === void 0 ? {} : { detail: question.detail },
        ...question.header === void 0 ? {} : { header: question.header },
        multiSelect: question.multiSelect === true,
        options: (question.options ?? []).map((option) => {
          const split = splitRecommendedLabel(option.label);
          return {
            label: split.label,
            displayLabel: split.recommended ? `${split.label}\uFF08\u63A8\u8350\uFF09` : split.label,
            ...option.description === void 0 ? {} : { description: option.description },
            recommended: split.recommended
          };
        }),
        selected: [],
        committed: false
      })),
      settled: false,
      cancelled: false,
      chain: Promise.resolve(),
      resolve: resolveAnswer,
      reject: rejectAnswer,
      ...request.signal === void 0 ? {} : { signal: request.signal }
    };
    this.runs.set(id, run);
    this.advanceAwaiting(run);
    if (request.signal !== void 0) {
      if (request.signal.aborted) {
        this.cancelRun(run, new Error("feishu-bridge: user question was aborted"));
        return answer;
      }
      const listener = () => {
        this.cancelRun(run, new Error("feishu-bridge: user question was aborted"));
      };
      run.abortListener = listener;
      request.signal.addEventListener("abort", listener, { once: true });
    }
    let desktop;
    if (options.competing !== void 0) {
      desktop = Promise.resolve().then(options.competing);
      desktop.then((raw) => {
        const answer2 = parseCompetingAnswer(raw, run.states);
        if (answer2 === void 0) {
          if (!run.settled) this.logger.warn("feishu-bridge: ignored an invalid Desktop answer to a user question");
          return;
        }
        this.settleFromDesktop(run, answer2);
      }, (error) => {
        if (error !== null && typeof error === "object" && error.code === "FEISHU_ANSWERED") {
          return;
        }
        this.logger.info(`feishu-bridge: Desktop answerer unavailable for a user question: ${message(error)}`);
      });
    }
    try {
      run.cardMessageId = await this.messaging.sendCardToChat(chatId, buildQuestionCard(this.cardState(run)));
    } catch (error) {
      if (desktop !== void 0) {
        try {
          const answer2 = parseCompetingAnswer(await desktop, run.states);
          if (answer2 !== void 0) {
            this.settleFromDesktop(run, answer2);
            return answer2;
          }
        } catch {
        }
      }
      if (!run.settled) {
        this.removeRun(run);
        run.settled = true;
        run.reject(error instanceof Error ? error : new Error(String(error)));
      }
      return answer;
    }
    if (run.settled) {
      await this.render(run).catch(() => {
      });
    }
    return answer;
  }
  /** Race mode: the Desktop UI answered first. Close the Feishu card without buttons. */
  settleFromDesktop(run, answer) {
    if (run.settled) return;
    run.settled = true;
    run.answeredOnDesktop = true;
    this.removeRun(run);
    run.resolve(answer);
    if (run.cardMessageId !== void 0) {
      void this.render(run).catch((error) => this.logger.warn(`feishu-bridge: question card patch failed: ${message(error)}`));
    }
  }
  /** Apply one card callback for a question card. Returns false when it no longer applies. */
  async handleAction(chatId, value) {
    const action = value.action ?? value.type;
    if (action === void 0 || !action.startsWith("question:")) return false;
    const requestId = value.requestId;
    const questionId = value.questionId;
    if (typeof requestId !== "string" || typeof questionId !== "string") return false;
    const run = this.runs.get(requestId);
    if (run === void 0 || run.chatId !== chatId || run.settled) return false;
    let handled = false;
    await this.serialize(run, async () => {
      if (run.settled) return;
      const state = run.states.find((item) => item.id === questionId);
      if (state === void 0 || state.committed) return;
      if (action === "question:pick") {
        if (typeof value.optionIndex !== "number" || !Number.isInteger(value.optionIndex)) return;
        const option = state.options[value.optionIndex];
        if (option === void 0) return;
        if (state.multiSelect) {
          state.selected = state.selected.includes(option.label) ? state.selected.filter((label) => label !== option.label) : [...state.selected, option.label];
        } else {
          state.selected = [option.label];
          delete state.custom;
          state.committed = true;
          if (run.awaitingQuestionId === state.id) run.awaitingQuestionId = void 0;
        }
        handled = true;
      } else if (action === "question:submit") {
        if (state.selected.length === 0 && (state.custom?.trim().length ?? 0) === 0) return;
        state.committed = true;
        if (run.awaitingQuestionId === state.id) run.awaitingQuestionId = void 0;
        handled = true;
      } else if (action === "question:text") {
        run.awaitingQuestionId = state.id;
        handled = true;
      } else if (action === "question:skip") {
        state.selected = [];
        delete state.custom;
        state.committed = true;
        if (run.awaitingQuestionId === state.id) run.awaitingQuestionId = void 0;
        handled = true;
      } else {
        return;
      }
      this.advanceAwaiting(run);
      await this.render(run).catch((error) => this.logger.warn(`feishu-bridge: question card patch failed: ${message(error)}`));
      if (this.allCommitted(run)) await this.finish(run);
    });
    return handled;
  }
  /** True when this chat's next plain message should be consumed as a custom question answer. */
  hasPendingText(chatId) {
    return this.findAwaitingRun(chatId) !== void 0;
  }
  /**
   * Consume a plain text message as a custom answer. Slash input other than
   * /cancel is left for the normal command/passthrough router.
   */
  async answerText(chatId, text) {
    const run = this.findAwaitingRun(chatId);
    if (run === void 0) return false;
    const trimmed = text.trim();
    if (trimmed.length === 0) return false;
    const cancel = /^\/cancel\s*$/i.test(trimmed);
    if (trimmed.startsWith("/") && !cancel) return false;
    let handled = false;
    await this.serialize(run, async () => {
      if (run.settled) return;
      const state = run.states.find((item) => item.id === run.awaitingQuestionId);
      if (state === void 0 || state.committed) return;
      if (cancel) {
        state.selected = [];
        delete state.custom;
      } else {
        if (!state.multiSelect) state.selected = [];
        state.custom = trimmed;
      }
      state.committed = true;
      run.awaitingQuestionId = void 0;
      this.advanceAwaiting(run);
      handled = true;
      await this.render(run).catch((error) => this.logger.warn(`feishu-bridge: question card patch failed: ${message(error)}`));
      if (this.allCommitted(run)) await this.finish(run);
    });
    return handled;
  }
  /** Unload: fail all pending questions (the tool returns an error) and close their cards. */
  dispose() {
    this.disposed = true;
    for (const run of [...this.runs.values()]) {
      this.cancelRun(run, new Error("feishu-bridge: user questions were cancelled because the plugin unloaded"));
    }
  }
  findAwaitingRun(chatId) {
    let found;
    for (const run of this.runs.values()) {
      if (run.chatId === chatId && !run.settled && run.awaitingQuestionId !== void 0) found = run;
    }
    return found;
  }
  advanceAwaiting(run) {
    if (run.awaitingQuestionId !== void 0) {
      const current = run.states.find((item) => item.id === run.awaitingQuestionId);
      if (current === void 0 || current.committed) run.awaitingQuestionId = void 0;
    }
    if (run.awaitingQuestionId === void 0) {
      const next = run.states.find((item) => !item.committed && item.options.length === 0);
      if (next !== void 0) run.awaitingQuestionId = next.id;
    }
  }
  allCommitted(run) {
    return run.states.length > 0 && run.states.every((item) => item.committed);
  }
  serialize(run, task) {
    const next = run.chain.then(task, task);
    run.chain = next.catch(() => {
    });
    return next;
  }
  async finish(run) {
    if (run.settled) return;
    run.settled = true;
    this.removeRun(run);
    await this.render(run).catch((error) => this.logger.warn(`feishu-bridge: question card patch failed: ${message(error)}`));
    run.resolve({
      answers: run.states.map((item) => ({
        id: item.id,
        selected: [...item.selected],
        ...item.custom === void 0 || item.custom.length === 0 ? {} : { custom: item.custom }
      }))
    });
  }
  cancelRun(run, error) {
    if (run.settled) return;
    run.settled = true;
    run.cancelled = true;
    run.reject(error);
    this.removeRun(run);
    if (run.cardMessageId !== void 0) {
      void this.render(run).catch(() => {
      });
    }
  }
  removeRun(run) {
    if (run.signal !== void 0 && run.abortListener !== void 0) {
      run.signal.removeEventListener("abort", run.abortListener);
    }
    this.runs.delete(run.id);
  }
  cardState(run) {
    const questions = run.states.map((state) => ({
      id: state.id,
      question: state.question,
      ...state.detail === void 0 ? {} : { detail: state.detail },
      ...state.header === void 0 ? {} : { header: state.header },
      multiSelect: state.multiSelect,
      options: state.options,
      selected: [...state.selected],
      ...state.custom === void 0 ? {} : { custom: state.custom },
      committed: state.committed,
      awaitingText: run.awaitingQuestionId === state.id
    }));
    return {
      requestId: run.id,
      questions,
      settled: run.settled,
      ...run.cancelled ? { cancelled: true } : {},
      ...run.answeredOnDesktop === true ? { answeredOnDesktop: true } : {}
    };
  }
  async render(run) {
    if (run.cardMessageId === void 0) return;
    await this.messaging.patchCard(run.cardMessageId, buildQuestionCard(this.cardState(run)));
  }
};
function message(error) {
  return error instanceof Error ? error.message : String(error);
}
function parseCompetingAnswer(raw, states) {
  if (raw === null || typeof raw !== "object") return void 0;
  const answers = raw.answers;
  if (!Array.isArray(answers)) return void 0;
  const byId = /* @__PURE__ */ new Map();
  for (const item of answers) {
    if (item === null || typeof item !== "object") return void 0;
    const entry = item;
    if (typeof entry.id !== "string" || byId.has(entry.id)) return void 0;
    if (!Array.isArray(entry.selected) || entry.selected.some((option) => typeof option !== "string")) return void 0;
    if (entry.custom !== void 0 && typeof entry.custom !== "string") return void 0;
    const custom = typeof entry.custom === "string" && entry.custom.length > 0 ? entry.custom : void 0;
    byId.set(entry.id, {
      id: entry.id,
      selected: [...entry.selected],
      ...custom === void 0 ? {} : { custom }
    });
  }
  if (byId.size !== states.length || states.some((state) => !byId.has(state.id))) return void 0;
  return { answers: states.map((state) => byId.get(state.id)) };
}

// src/questions/question-listener.ts
function createUserQuestionListener(options) {
  return async (request, next) => {
    if (!options.active()) return await next();
    const broker = options.broker();
    if (broker === void 0) return await next();
    const candidate = request;
    const sessionId = typeof candidate.agent?.id === "string" ? candidate.agent.id : void 0;
    if (sessionId === void 0) return await next();
    if (options.mode === "desktop") return await next();
    const chatId = options.chatIdForSession(sessionId);
    if (chatId === void 0) return await next();
    if (options.mode === "race" && typeof next === "function") {
      const gateway = options.gateway?.();
      let before = /* @__PURE__ */ new Set();
      try {
        return await broker.handle(chatId, candidate, {
          competing: () => {
            before = pendingQuestionEvents(gateway, sessionId);
            return next();
          }
        });
      } finally {
        let dismissed = false;
        try {
          dismissed = dismissDesktopQuestion(gateway, sessionId, before);
        } catch {
        }
        try {
          options.onDismiss?.(sessionId, dismissed);
        } catch {
        }
      }
    }
    return await broker.handle(chatId, candidate);
  };
}
var FEISHU_ANSWERED_CODE = "FEISHU_ANSWERED";
function pendingQuestionEvents(gateway, agentId) {
  const found = /* @__PURE__ */ new Set();
  if (gateway === null || typeof gateway !== "object") return found;
  const pending = gateway.pendingRemoteEvents;
  if (pending === null || pending === void 0 || typeof pending.values !== "function") return found;
  for (const entry of pending.values()) {
    const frame = entry?.frame;
    if (frame === void 0 || frame === null) continue;
    if (frame.event === "user-questions/request" && frame.agentId === agentId) found.add(entry);
  }
  return found;
}
function dismissDesktopQuestion(gateway, agentId, exclude) {
  if (gateway === null || typeof gateway !== "object") return false;
  const candidate = gateway;
  if (typeof candidate.cancelRemoteEvent !== "function") return false;
  const pending = candidate.pendingRemoteEvents;
  if (pending === null || pending === void 0 || typeof pending.values !== "function") return false;
  let dismissed = false;
  for (const entry of [...pending.values()]) {
    if (exclude !== void 0 && exclude.has(entry)) continue;
    const frame = entry?.frame;
    if (frame === void 0 || frame === null) continue;
    if (frame.event !== "user-questions/request") continue;
    if (frame.agentId !== agentId) continue;
    try {
      const error = new Error("feishu-bridge: question was answered from Feishu");
      error.code = FEISHU_ANSWERED_CODE;
      candidate.cancelRemoteEvent(entry, error);
      dismissed = true;
    } catch {
    }
  }
  return dismissed;
}

// src/config.ts
import { homedir as homedir3 } from "os";
import Schema from "@deepseek-ai/schemastery";
var Config = Schema.object({
  appId: Schema.string().pattern(/^$|^cli_[0-9a-f]{16}$/).default("").description("Feishu app ID: cli_ followed by 16 hex characters (empty until configured)."),
  appSecret: Schema.string().role("secret").description("Feishu app secret. Prefer appSecretEnv."),
  appSecretEnv: Schema.string().default("FEISHU_APP_SECRET").description("Environment variable holding the Feishu app secret."),
  allowUsers: Schema.array(Schema.string()).default([]).description("Allowed Feishu open_id values. Empty denies everyone."),
  defaultCwd: Schema.string().default(homedir3()).description("Default working directory for new sessions."),
  allowedWorkspaces: Schema.array(Schema.string()).default([]).description("Additional roots allowed for /cwd and /new."),
  streaming: Schema.boolean().default(true).description("Post answers, reasoning and tool calls as a live-updating Feishu card."),
  streamThrottleMs: Schema.number().min(100).max(5e3).default(400).description("Minimum interval in milliseconds between streaming card updates (100-5000)."),
  approvalMode: Schema.union([
    Schema.const("feishu-first"),
    Schema.const("race")
  ]).default("feishu-first").description("Where to handle tool approvals when the session is also open in Desktop: feishu-first asks Feishu first, race accepts whichever side answers first."),
  questionMode: Schema.union([
    Schema.const("feishu-first"),
    Schema.const("race"),
    Schema.const("desktop")
  ]).default("race").description("Where to handle ask_user_question prompts when the session is also open in Desktop: race shows the question on both Feishu and Desktop and accepts the first answer, feishu-first only lets the Feishu card answer, desktop passes the question through to Desktop only."),
  approvalTimeoutSec: Schema.number().min(10).max(3600).default(120).description("Seconds to wait for an approval before it times out (10-3600)."),
  pinConsole: Schema.boolean().default(true).description("Pin a persistent DSH console card to the top of the chat."),
  autoSendFiles: Schema.boolean().default(true).description("Auto-send shareable files (documents, images, archives) the Agent produced during a turn."),
  syncMutationTasks: Schema.boolean().default(false).description("Sync mutation-type tasks to Feishu Task v2."),
  mutationToolNames: Schema.array(Schema.string()).default(["bash", "pwsh", "write", "edit", "apply_patch"]).description("Tool names (exact match) treated as mutating / side-effecting tasks."),
  feishuTaskListGuid: Schema.string().default("").description("Optional Feishu Task v2 tasklist GUID; empty creates standalone tasks."),
  feishuTaskMaxCompleted: Schema.number().min(0).max(1e3).default(20).description("Max completed plugin-synced Feishu tasks to retain (0-1000)."),
  configRevision: Schema.number().default(0).description("Internal revision bumped when settings are saved.")
});

// src/index.ts
var name = "dsh-feishu-link";
var inject = ["agents", "storageDomain"];
function optionalService(ctx, serviceName) {
  const getter = ctx.get;
  if (typeof getter !== "function") return void 0;
  return getter.call(ctx, serviceName);
}
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}
var CREDENTIAL_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
function credentialsOf(ctx) {
  return optionalService(ctx, "credentials");
}
async function readStoredSecret(ctx, refName) {
  const ref = (refName || "").trim();
  if (!CREDENTIAL_REF_PATTERN.test(ref)) return void 0;
  const credentials = credentialsOf(ctx);
  if (typeof credentials?.resolve !== "function") return void 0;
  try {
    const hit = await credentials.resolve(ref);
    const value = typeof hit === "object" && hit !== null ? hit.value : void 0;
    return typeof value === "string" && value.length > 0 ? value : void 0;
  } catch {
    return void 0;
  }
}
async function describeSecret(ctx, config, env) {
  const credentials = credentialsOf(ctx);
  const ref = (config.appSecretEnv || "").trim();
  if (typeof credentials?.describe === "function" && CREDENTIAL_REF_PATTERN.test(ref)) {
    try {
      const info = await credentials.describe(ref);
      if (info?.configured === true) {
        return {
          configured: true,
          ...typeof info.source === "string" ? { source: info.source } : {},
          credentialsAvailable: true
        };
      }
    } catch {
    }
  }
  const fallback = resolveAppSecret(config, env) !== void 0;
  return { configured: fallback, ...fallback ? { source: "\u73AF\u5883\u53D8\u91CF / \u914D\u7F6E" } : {}, credentialsAvailable: credentials !== void 0 };
}
async function apply(ctx, config, deps = {}) {
  const env = deps.env ?? process.env;
  const appId = config.appId.trim();
  const hostLogger = ctx.logger;
  const initialSecret = await readStoredSecret(ctx, config.appSecretEnv) ?? resolveAppSecret(config, env);
  const secretLiterals = [config.appSecret, initialSecret];
  const safeLogger = createSafeLogger(hostLogger, secretLiterals);
  const recentLogs = new RecentLogBuffer(80, deps.now);
  const logFile = new RotatingLogFile();
  const logger = captureLogger(safeLogger, recentLogs, (entry) => logFile.append(entry));
  const appRegistration = new FeishuAppRegistrationFlow({ logger });
  let transport;
  let router;
  let runtime;
  let approvalHub;
  let consoleManager;
  let automationObserver;
  let questionBroker;
  let pairing;
  let unprovide;
  let closed = false;
  let connectionWatchdog;
  let questionEventDisposer;
  const connectionHistory = [];
  let credentialWaitTimer;
  let bridgeCleanup;
  let activating = false;
  let activated = false;
  const stopCredentialWait = () => {
    if (credentialWaitTimer !== void 0) {
      clearInterval(credentialWaitTimer);
      credentialWaitTimer = void 0;
    }
  };
  const cleanup = async () => {
    if (closed) return;
    closed = true;
    stopCredentialWait();
    await bridgeCleanup?.();
  };
  const snapshotConfig = async () => {
    const secretInfo = await describeSecret(ctx, config, env);
    const currentPairing = pairing?.describeCurrent();
    const pluginVersion = readPluginVersion();
    const warnings = recentLogs.list().filter((entry) => entry.level !== "info").slice(-8).map((entry) => ({ at: entry.at, level: entry.level, message: entry.message }));
    return {
      appId,
      appSecretEnv: config.appSecretEnv,
      secretConfigured: secretInfo.configured,
      ...secretInfo.source === void 0 ? {} : { secretSource: secretInfo.source },
      credentialsAvailable: secretInfo.credentialsAvailable,
      defaultCwd: config.defaultCwd,
      allowedWorkspaces: [...config.allowedWorkspaces],
      streaming: config.streaming,
      approvalMode: config.approvalMode,
      questionMode: config.questionMode,
      approvalTimeoutSec: config.approvalTimeoutSec,
      pinConsole: config.pinConsole,
      autoSendFiles: config.autoSendFiles,
      syncMutationTasks: config.syncMutationTasks,
      mutationToolNames: [...config.mutationToolNames],
      feishuTaskListGuid: config.feishuTaskListGuid,
      feishuTaskMaxCompleted: config.feishuTaskMaxCompleted,
      connectionState: transport?.connectionState() ?? "stopped",
      configAvailable: typeof ctx.fiber?.entry !== "undefined" && typeof optionalService(ctx, "configEditor")?.edit === "function",
      ...currentPairing === void 0 ? {} : { pairing: currentPairing },
      pairedUsers: pairing === void 0 ? [] : await pairing.listPaired(),
      ...pluginVersion === void 0 ? {} : { pluginVersion },
      logFile: defaultLogFilePath(),
      recentLogs: warnings
    };
  };
  const saveConfig = async (patch) => {
    const editor = optionalService(ctx, "configEditor");
    const entry = ctx.fiber?.entry;
    if (typeof editor?.edit !== "function" || entry === void 0) {
      throw new Error("\u5F53\u524D DSH profile \u4E0D\u652F\u6301\u5728\u7EBF\u4FDD\u5B58\u914D\u7F6E\uFF08\u7F3A\u5C11 configEditor\uFF09\u3002\u8BF7\u7F16\u8F91 profile \u7684 cordis.patch.yml \u540E\u91CD\u542F\u3002");
    }
    const ref = (patch.appSecretEnv ?? config.appSecretEnv ?? "").trim() || "FEISHU_APP_SECRET";
    if (patch.appSecret !== void 0 && patch.appSecret.length > 0) {
      const credentials = credentialsOf(ctx);
      if (typeof credentials?.set !== "function") {
        throw new Error("\u5F53\u524D\u73AF\u5883\u672A\u6302\u8F7D credentials \u670D\u52A1\uFF0C\u65E0\u6CD5\u5B89\u5168\u4FDD\u5B58 App Secret\uFF1B\u8BF7\u6539\u7528\u73AF\u5883\u53D8\u91CF\u63D0\u4F9B\u3002");
      }
      if (!CREDENTIAL_REF_PATTERN.test(ref)) throw new Error("\u51ED\u636E\u5F15\u7528\u540D\u65E0\u6548\uFF08appSecretEnv\uFF09");
      await credentials.set(ref, patch.appSecret);
    }
    const fields = {};
    if (patch.appId !== void 0) fields.appId = patch.appId;
    if (patch.appSecretEnv !== void 0) fields.appSecretEnv = patch.appSecretEnv;
    if (patch.defaultCwd !== void 0) fields.defaultCwd = patch.defaultCwd;
    if (patch.allowedWorkspaces !== void 0) fields.allowedWorkspaces = patch.allowedWorkspaces;
    if (patch.streaming !== void 0) fields.streaming = patch.streaming;
    if (patch.approvalMode !== void 0) fields.approvalMode = patch.approvalMode;
    if (patch.questionMode !== void 0) fields.questionMode = patch.questionMode;
    if (patch.approvalTimeoutSec !== void 0) fields.approvalTimeoutSec = patch.approvalTimeoutSec;
    if (patch.pinConsole !== void 0) fields.pinConsole = patch.pinConsole;
    if (patch.autoSendFiles !== void 0) fields.autoSendFiles = patch.autoSendFiles;
    if (patch.syncMutationTasks !== void 0) fields.syncMutationTasks = patch.syncMutationTasks;
    if (patch.mutationToolNames !== void 0) fields.mutationToolNames = patch.mutationToolNames;
    if (patch.feishuTaskListGuid !== void 0) fields.feishuTaskListGuid = patch.feishuTaskListGuid;
    if (patch.feishuTaskMaxCompleted !== void 0) fields.feishuTaskMaxCompleted = patch.feishuTaskMaxCompleted;
    await editor.edit(entry, (current) => {
      const next = { ...current, ...fields };
      delete next.appSecret;
      next.configRevision = (typeof current.configRevision === "number" ? current.configRevision : 0) + 1;
      return next;
    });
  };
  registerConfigRpc(ctx, {
    snapshot: snapshotConfig,
    save: saveConfig,
    generatePairingCode: () => {
      if (pairing === void 0) throw new Error("\u98DE\u4E66\u6865\u5C1A\u672A\u8FDE\u63A5\u5230 DSH\uFF08\u8BF7\u8865\u5168 App ID / App Secret \u5E76\u7B49\u5F85\u91CD\u8F7D\uFF09");
      return pairing.generate();
    },
    listPairedUsers: async () => pairing === void 0 ? [] : await pairing.listPaired(),
    unpairUser: async (openId) => {
      if (pairing !== void 0) await pairing.unpair(openId);
    },
    registrationBegin: () => appRegistration.begin(),
    registrationPoll: () => appRegistration.poll(),
    registrationCancel: () => appRegistration.cancel()
  });
  if (appId.length === 0) {
    logger.error("feishu-bridge: \u672A\u914D\u7F6E appId\uFF1B\u8BF7\u5728\u63D2\u4EF6\u914D\u7F6E\u4E2D\u586B\u5199\u98DE\u4E66 App ID\u3002");
    return;
  }
  const activate = async (appSecret) => {
    if (closed) return;
    secretLiterals.push(appSecret);
    if (config.allowUsers.length === 0) {
      logger.warn("feishu-bridge: allowUsers \u4E3A\u7A7A\uFF0C\u6240\u6709\u98DE\u4E66\u6D88\u606F\u90FD\u4F1A\u88AB\u62D2\u7EDD\uFF1B\u8BF7\u67E5\u770B\u65E5\u5FD7\u91CC\u7684 open_id \u540E\u914D\u7F6E\u767D\u540D\u5355\u3002");
    }
    const domain = await ctx.storageDomain.open(feishuDomainSpec);
    bridgeCleanup = async () => {
      appRegistration.cancel();
      try {
        questionEventDisposer?.();
      } catch (error) {
        logger.warn(`feishu-bridge: question listener dispose failed: ${messageOf(error)}`);
      }
      questionEventDisposer = void 0;
      if (connectionWatchdog !== void 0) {
        clearInterval(connectionWatchdog);
        connectionWatchdog = void 0;
      }
      unprovide?.();
      unprovide = void 0;
      try {
        await approvalHub?.dispose();
      } catch (error) {
        logger.error(`feishu-bridge: \u53D6\u6D88\u5F85\u5BA1\u6279\u8BF7\u6C42\u5931\u8D25\uFF1A${messageOf(error)}`);
      }
      consoleManager?.dispose();
      automationObserver?.dispose();
      questionBroker?.dispose();
      pairing?.dispose();
      runtime?.dispose();
      try {
        await router?.shutdown();
      } catch (error) {
        logger.error(`feishu-bridge: \u505C\u6B62\u6865\u63A5\u4EFB\u52A1\u5931\u8D25\uFF1A${messageOf(error)}`);
      }
      try {
        await transport?.close();
      } catch (error) {
        logger.error(`feishu-bridge: \u5173\u95ED\u98DE\u4E66\u8FDE\u63A5\u5931\u8D25\uFF1A${messageOf(error)}`);
      }
      try {
        await domain.close();
      } catch (error) {
        logger.error(`feishu-bridge: \u5173\u95ED\u6301\u4E45\u5316\u57DF\u5931\u8D25\uFF1A${messageOf(error)}`);
      }
      logger.info("feishu-bridge: unmounted");
    };
    try {
      const dedupe = createPersistentDedupe(
        domain.table("deliveries"),
        deps.now ?? Date.now
      );
      const indexedBindings = createIndexedBindingStore(new DomainBindingStore(domain));
      const store = indexedBindings.store;
      const taskStore = new DomainTaskStore(domain);
      const taskManager = new TaskManager({
        store: taskStore,
        ...deps.now === void 0 ? {} : { now: deps.now }
      });
      pairing = new PairingService({ store: new DomainPairingStore(domain), logger });
      await pairing.initialize();
      let feishuTasks;
      const validateModel = async (selection) => {
        const llm = optionalService(ctx, "llm");
        if (typeof llm?.resolveCallConfig === "function") await llm.resolveCallConfig(selection);
      };
      let gateway;
      let cardActionHandler;
      const createTransport = deps.createTransport ?? ((options) => new LarkFeishuTransport(options));
      const activeTransport = createTransport({
        appId,
        appSecret,
        logger,
        onEvent: (rawEvent) => gateway?.handleEvent(rawEvent),
        onCardAction: (rawEvent) => cardActionHandler?.(rawEvent),
        onConnectionStateChange: (state) => {
          connectionHistory.push({ at: Date.now(), state });
          if (connectionHistory.length > 20) connectionHistory.splice(0, connectionHistory.length - 20);
          for (const [chatId, binding] of store.entries?.() ?? []) {
            if (binding.consoleMessageId !== void 0) consoleManager?.requestUpdate(chatId);
          }
        }
      });
      transport = activeTransport;
      const access = new AccessControl(config.allowUsers);
      const canOperate = (openId) => access.isAllowed(openId) || pairing?.isPaired(openId) === true;
      approvalHub = new ApprovalHub({
        transport: activeTransport,
        allowUsers: config.allowUsers,
        isAllowed: canOperate,
        timeoutMs: config.approvalTimeoutSec * 1e3,
        logger,
        audit: (record) => {
          logger.info(`feishu-bridge: audit ${JSON.stringify(record)}`);
          void taskManager.setWaitingApproval(record.chatId, record.action === "asked").catch((error) => logger.warn(`feishu-bridge: approval task state update failed: ${messageOf(error)}`));
          router?.setWaitingApproval(record.chatId, record.action === "asked");
        }
      });
      const activeRuntime = new DshAgentRuntime({
        agents: ctx.agents,
        serviceLookup: (serviceName) => optionalService(ctx, serviceName),
        validateModel,
        approvalHandler: (request) => approvalHub.request(request),
        approvalMode: config.approvalMode,
        rootEvents: ctx
      });
      runtime = activeRuntime;
      consoleManager = new ConsoleManager({
        enabled: config.pinConsole,
        messaging: activeTransport,
        getSnapshot: (chatId) => router.getConsoleSnapshot(chatId),
        setConsoleMessageId: async (chatId, messageId) => {
          const binding = store.get(chatId);
          if (binding !== void 0) {
            await store.put(chatId, { ...binding, consoleMessageId: messageId, updatedAt: binding.updatedAt });
          } else {
            await store.put(chatId, { cwd: config.defaultCwd, consoleMessageId: messageId, updatedAt: Date.now() });
          }
        },
        logger
      });
      feishuTasks = new FeishuTaskSync({
        api: {
          createTask: async (input) => {
            if (activeTransport.createFeishuTask === void 0) throw new Error("transport has no Task v2 support");
            return await activeTransport.createFeishuTask(input);
          },
          updateTask: async (guid, patch) => {
            if (activeTransport.updateFeishuTask === void 0) throw new Error("transport has no Task v2 support");
            await activeTransport.updateFeishuTask(guid, patch);
          },
          deleteTask: async (guid) => {
            if (activeTransport.deleteFeishuTask === void 0) throw new Error("transport has no Task v2 support");
            await activeTransport.deleteFeishuTask(guid);
          },
          ...activeTransport.addFeishuTaskComment === void 0 ? {} : {
            addComment: (guid, content) => activeTransport.addFeishuTaskComment(guid, content)
          },
          ...activeTransport.getFeishuTask === void 0 ? {} : {
            getTask: (guid) => activeTransport.getFeishuTask(guid)
          },
          ...activeTransport.listFeishuTaskAttachments === void 0 ? {} : {
            listAttachments: (guid) => activeTransport.listFeishuTaskAttachments(guid)
          },
          ...activeTransport.downloadFeishuTaskAttachment === void 0 ? {} : {
            downloadAttachment: (url) => activeTransport.downloadFeishuTaskAttachment(url)
          }
        },
        store: taskStore,
        enabled: config.syncMutationTasks,
        mutationToolNames: config.mutationToolNames,
        tasklistGuid: config.feishuTaskListGuid,
        maxCompleted: config.feishuTaskMaxCompleted,
        logger
      });
      void feishuTasks.reconcile().catch((error) => {
        logger.warn(`feishu-bridge: Feishu task reconciliation failed: ${messageOf(error)}`);
      });
      questionBroker = new UserQuestionBroker({ messaging: activeTransport, logger });
      const welcomeDeliveries = new DomainDeliveryStore(domain);
      const diagnosticsPort = {
        environment: () => ({
          pluginVersion: readPluginVersion(),
          dshVersion: readDshVersion(),
          streaming: config.streaming,
          streamThrottleMs: config.streamThrottleMs,
          approvalMode: config.approvalMode,
          questionMode: config.questionMode,
          pinConsole: config.pinConsole,
          allowUsersConfigured: config.allowUsers.length > 0,
          allowUsersCount: config.allowUsers.length,
          isAllowed: canOperate,
          connectionHistory,
          ...gateway === void 0 ? {} : { gatewayStats: gateway.statistics() },
          recentLogs: recentLogs.list()
        }),
        writeReport: async (report) => {
          const target = diagnosticReportPath();
          await mkdir2(dirname2(target), { recursive: true });
          await writeFile3(target, `${JSON.stringify({ ...report, reportPath: target }, null, 2)}
`, "utf8");
          return target;
        }
      };
      const bridge = createBridge({
        config: { ...config, appId },
        runtime: activeRuntime,
        messaging: activeTransport,
        store,
        taskManager,
        logger,
        console: { requestUpdate: (chatId) => consoleManager.requestUpdate(chatId) },
        pairing,
        feishuTasks,
        questions: questionBroker,
        welcomeStore: {
          has: (chatId) => welcomeDeliveries.has(`welcome:${chatId}`),
          mark: async (chatId) => {
            await welcomeDeliveries.mark(`welcome:${chatId}`);
          }
        },
        diagnostics: diagnosticsPort,
        dedupe,
        ...deps.now === void 0 ? {} : { now: deps.now }
      });
      gateway = bridge.gateway;
      router = bridge.router;
      for (const [chatId, binding] of store.entries?.() ?? []) {
        if (binding.sessionId !== void 0) {
          activeRuntime.setApprovalBinding(chatId, binding.sessionId);
        }
      }
      cardActionHandler = createCardActionHandler({
        router,
        approvalHub,
        questionBroker,
        consoleManager,
        sendText: async (chatId, text) => {
          await activeTransport.sendTextToChat(chatId, text);
        },
        sendCard: async (chatId, card) => await activeTransport.sendCardToChat(chatId, card),
        canOperate,
        logger
      });
      unprovide = ctx.provide("feishuBridge", {
        status: () => ({
          connectionState: activeTransport.connectionState(),
          appId,
          defaultCwd: config.defaultCwd,
          allowUsersConfigured: config.allowUsers.length > 0,
          allowedWorkspacesConfigured: config.allowedWorkspaces.length
        }),
        sendMessage: async (target, content) => {
          await activeTransport.sendTextToChat(target, content);
        }
      });
      const deliveries = new DomainDeliveryStore(domain);
      automationObserver = new AutomationObserver({
        rootEvents: ctx,
        optionalService: (serviceName) => optionalService(ctx, serviceName),
        isSessionRunning: (sessionId) => {
          const agents = ctx.agents;
          return agents.get?.(sessionId)?.status === "running";
        },
        findChatBySession: (sessionId) => {
          return indexedBindings.index.chatIdFor(sessionId);
        },
        sendCard: (chatId, card) => activeTransport.sendCardToChat(chatId, card),
        hasDelivered: (key) => deliveries.has(key),
        markDelivered: (key) => deliveries.mark(key),
        logger
      });
      const questionEvents = ctx;
      if (typeof questionEvents.on === "function") {
        try {
          const disposer = questionEvents.on("user-questions/request", createUserQuestionListener({
            mode: config.questionMode,
            active: () => !closed,
            broker: () => questionBroker,
            chatIdForSession: (sessionId) => indexedBindings.index.chatIdFor(sessionId),
            gateway: () => optionalService(ctx, "typertGateway"),
            onDismiss: (sessionId, dismissed) => {
              logger.info(`feishu-bridge: question waiter for ${sessionId} ended; desktop request dismissed=${dismissed}`);
            }
          }), { prepend: true });
          if (typeof disposer === "function") {
            questionEventDisposer = disposer;
          } else if (disposer !== null && typeof disposer === "object" && typeof disposer.dispose === "function") {
            questionEventDisposer = () => disposer.dispose();
          }
        } catch (error) {
          logger.warn(`feishu-bridge: could not register user-question answerer: ${messageOf(error)}`);
        }
      }
      logger.info(`feishu-bridge: loaded (appId=${appId})`);
      void Promise.resolve().then(() => {
        if (!closed) return activeTransport.start();
        return void 0;
      }).catch((error) => {
        logger.error(`feishu-bridge: WebSocket \u542F\u52A8\u5931\u8D25\uFF1A${messageOf(error)}`);
      });
      const watchIntervalMs = deps.connectionWatchIntervalMs ?? 3e4;
      const startingTimeoutMs = deps.connectionStartingTimeoutMs ?? 6e4;
      const restartTransport = activeTransport.restart?.bind(activeTransport);
      if (watchIntervalMs > 0 && restartTransport !== void 0) {
        let attempts = 0;
        let nextAttemptAt = 0;
        let restarting = false;
        let startingSince;
        connectionWatchdog = setInterval(() => {
          if (closed || restarting) return;
          const now = Date.now();
          const state = activeTransport.connectionState();
          if (state === "connected") {
            attempts = 0;
            nextAttemptAt = 0;
            startingSince = void 0;
            return;
          }
          if (state === "starting") {
            startingSince ??= now;
            if (now - startingSince < startingTimeoutMs) return;
          } else {
            startingSince = void 0;
            if (state !== "failed") return;
          }
          if (now < nextAttemptAt) return;
          attempts += 1;
          nextAttemptAt = now + Math.min(3e5, watchIntervalMs * 2 ** Math.min(attempts - 1, 4));
          restarting = true;
          startingSince = void 0;
          logger.warn(`feishu-bridge: connection ${state === "starting" ? "stuck in starting" : "failed"}; restarting Feishu WebSocket (attempt ${attempts})`);
          void restartTransport().catch((error) => {
            logger.error(`feishu-bridge: WebSocket restart failed: ${messageOf(error)}`);
          }).finally(() => {
            restarting = false;
          });
        }, watchIntervalMs);
        connectionWatchdog.unref?.();
      }
    } catch (error) {
      await cleanup();
      throw error;
    }
  };
  ctx.effect(() => cleanup, "feishu-bridge: connection and storage");
  if (initialSecret !== void 0) {
    try {
      await activate(initialSecret);
    } catch (error) {
      await cleanup();
      throw error;
    }
    return;
  }
  const waitMs = deps.credentialsWaitMs ?? 1e4;
  const canWait = typeof ctx.inject === "function";
  if (waitMs <= 0 || !canWait) {
    logger.error(
      `feishu-bridge: \u672A\u914D\u7F6E AppSecret\uFF1B\u8BF7\u586B\u5199 appSecret\uFF0C\u6216\u8BBE\u7F6E\u73AF\u5883\u53D8\u91CF ${config.appSecretEnv || "FEISHU_APP_SECRET"}\u3002`
    );
    return;
  }
  logger.warn(`feishu-bridge: AppSecret \u5C1A\u672A\u5C31\u7EEA\uFF0C\u540E\u53F0\u7B49\u5F85 credentials \u670D\u52A1\uFF08\u6700\u591A ${Math.round(waitMs / 1e3)}s\uFF09\u2026`);
  const deadline = Date.now() + waitMs;
  let waitBusy = false;
  credentialWaitTimer = setInterval(() => {
    if (closed || activating || activated || waitBusy) return;
    if (Date.now() >= deadline) {
      stopCredentialWait();
      logger.error(
        `feishu-bridge: \u672A\u914D\u7F6E AppSecret\uFF1B\u8BF7\u586B\u5199 appSecret\uFF0C\u6216\u8BBE\u7F6E\u73AF\u5883\u53D8\u91CF ${config.appSecretEnv || "FEISHU_APP_SECRET"}\u3002`
      );
      return;
    }
    waitBusy = true;
    void (async () => {
      try {
        const secret = await readStoredSecret(ctx, config.appSecretEnv);
        if (secret === void 0 || closed || activating || activated) return;
        stopCredentialWait();
        activating = true;
        try {
          await activate(secret);
          activated = true;
        } catch (error) {
          logger.error(`feishu-bridge: \u5EF6\u8FDF\u542F\u52A8\u5931\u8D25\uFF1A${messageOf(error)}`);
          await cleanup();
        } finally {
          activating = false;
        }
      } finally {
        waitBusy = false;
      }
    })();
  }, 250);
  credentialWaitTimer.unref?.();
}
export {
  Config,
  apply,
  buildApprovalCard,
  buildTaskCard,
  createBridge,
  inject,
  name
};
//# sourceMappingURL=index.js.map