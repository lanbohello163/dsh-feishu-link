window.__ModuleLoader__.load({id:'dsh-feishu-link',factory(require){var module={exports:{}};var exports=module.exports;
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client/index.tsx
var client_exports = {};
__export(client_exports, {
  ConfigurationPage: () => ConfigurationPage,
  apply: () => apply,
  inject: () => inject
});
module.exports = __toCommonJS(client_exports);
var import_react = require("react");
var import_jsx_runtime = require("react/jsx-runtime");
var CHANNEL = "/feishu-bridge-config";
var LOCALE_NS = "feishuBridge";
var inject = ["slots", "locale", "connection"];
function draftFrom(snapshot) {
  return {
    appId: snapshot.appId,
    appSecretEnv: snapshot.appSecretEnv,
    appSecret: "",
    defaultCwd: snapshot.defaultCwd,
    allowedWorkspaces: snapshot.allowedWorkspaces.join("\n"),
    streaming: snapshot.streaming,
    approvalMode: snapshot.approvalMode,
    questionMode: snapshot.questionMode,
    approvalTimeoutSec: String(snapshot.approvalTimeoutSec),
    pinConsole: snapshot.pinConsole,
    autoSendFiles: snapshot.autoSendFiles,
    syncMutationTasks: snapshot.syncMutationTasks,
    mutationToolNames: snapshot.mutationToolNames.join(", "),
    feishuTaskListGuid: snapshot.feishuTaskListGuid,
    feishuTaskMaxCompleted: String(snapshot.feishuTaskMaxCompleted)
  };
}
function connectionLabel(state) {
  if (state === "connected") return { text: "\u{1F7E2} \u5DF2\u8FDE\u63A5", color: "var(--dsw-alias-state-success-primary, #2a9d62)" };
  if (state === "starting" || state === "reconnecting") return { text: state === "reconnecting" ? "\u{1F7E1} \u91CD\u8FDE\u4E2D" : "\u{1F7E1} \u8FDE\u63A5\u4E2D", color: "var(--dsw-alias-state-warning-primary, #b8860b)" };
  if (state === "failed") return { text: "\u{1F534} \u8FDE\u63A5\u5931\u8D25", color: "var(--dsw-alias-state-error-primary, #c0392b)" };
  return { text: "\u26AA \u672A\u8FDE\u63A5\uFF08\u7B49\u5F85\u914D\u7F6E\u5B8C\u6210\uFF09", color: "var(--dsw-alias-label-secondary, #777)" };
}
function formatTime(timestamp) {
  try {
    return new Date(timestamp).toLocaleString();
  } catch {
    return String(timestamp);
  }
}
function countdownText(ms) {
  const total = Math.max(0, Math.floor(ms / 1e3));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}
function apply(ctx) {
  ctx.effect(() => ctx.locale.register(LOCALE_NS, {
    zh: { settings: "dsh-feishu-link" },
    en: { settings: "dsh-feishu-link" }
  }), "feishu-bridge: settings locale");
  const call = async (method, payload, signal) => {
    const result = await ctx.connection.rpc.call(CHANNEL, method, payload, signal);
    if (result === null || typeof result !== "object") throw new Error("\u914D\u7F6E\u670D\u52A1\u6CA1\u6709\u8FD4\u56DE\u7ED3\u679C");
    if (!result.ok) throw new Error(result.error?.message ?? "\u914D\u7F6E\u8BF7\u6C42\u5931\u8D25");
    return result.value;
  };
  const load = async (signal) => await call("get", null, signal);
  const save = async (patch, signal) => {
    await call("save", patch, signal);
  };
  const generatePairing = async () => await call("pairing.generate", null);
  const listPaired = async () => await call("pairing.list", null);
  const unpair = async (openId) => await call("pairing.unpair", { openId });
  const registrationBegin = async () => await call("registration.begin", null);
  const registrationStatus = async () => await call("registration.status", null);
  const registrationCancel = async () => {
    await call("registration.cancel", null);
  };
  ctx.slots.inject("plugins.bundle.config", () => ctx.slots.register({
    name: "plugins.bundle.config",
    key: "dsh-feishu-link",
    inject: () => ({ load, save, generatePairing, listPaired, unpair, registrationBegin, registrationStatus, registrationCancel })
  }, ConfigurationPage));
}
function ConfigurationPage(props) {
  const [snapshot, setSnapshot] = (0, import_react.useState)(null);
  const [draft, setDraft] = (0, import_react.useState)(null);
  const [dirty, setDirty] = (0, import_react.useState)(false);
  const [error, setError] = (0, import_react.useState)("");
  const [notice, setNotice] = (0, import_react.useState)("");
  const [busy, setBusy] = (0, import_react.useState)(false);
  const [pairBusy, setPairBusy] = (0, import_react.useState)(false);
  const [pairing, setPairing] = (0, import_react.useState)(null);
  const [pairedUsers, setPairedUsers] = (0, import_react.useState)([]);
  const [now, setNow] = (0, import_react.useState)(() => Date.now());
  const [copied, setCopied] = (0, import_react.useState)(false);
  const [mode, setMode] = (0, import_react.useState)(null);
  const [registration, setRegistration] = (0, import_react.useState)(null);
  const [registrationBusy, setRegistrationBusy] = (0, import_react.useState)(false);
  const refresh = (0, import_react.useCallback)(async (signal) => {
    const next = await props.load(signal);
    setSnapshot(next);
    setPairedUsers(next.pairedUsers ?? []);
    setPairing(next.pairing ?? null);
    setNow(Date.now());
    return next;
  }, [props.load]);
  (0, import_react.useEffect)(() => {
    const controller = new AbortController();
    setError("");
    refresh(controller.signal).then((next) => {
      if (!controller.signal.aborted) setDraft(draftFrom(next));
      if (!controller.signal.aborted) setMode((current) => current ?? (next.appId.trim().length > 0 ? "manual" : "qr"));
    }).catch((reason) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => controller.abort();
  }, [refresh]);
  (0, import_react.useEffect)(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now());
      refresh().then((next) => {
        setDraft((current) => current === null ? draftFrom(next) : current);
      }).catch(() => {
      });
    }, 2e3);
    return () => window.clearInterval(timer);
  }, [refresh]);
  (0, import_react.useEffect)(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1e3);
    return () => window.clearInterval(timer);
  }, []);
  const update = (0, import_react.useCallback)((key, value) => {
    setDraft((current) => current === null ? current : { ...current, [key]: value });
    setDirty(true);
    setNotice("");
  }, []);
  const remainingMs = pairing === null ? 0 : pairing.expiresAt - now;
  const remainingText = (0, import_react.useMemo)(() => {
    const total = Math.max(0, Math.floor(remainingMs / 1e3));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  }, [remainingMs]);
  const waitForConnectionAfterSave = async () => {
    for (let attempt = 0; attempt < 15; attempt++) {
      await new Promise((resolve) => window.setTimeout(resolve, attempt === 0 ? 250 : 700));
      try {
        const next = await refresh();
        setDraft(draftFrom(next));
        if (next.connectionState === "connected" || next.connectionState === "failed") {
          setNotice(next.connectionState === "connected" ? "\u2705 \u5DF2\u8FDE\u63A5" : "\u914D\u7F6E\u5DF2\u4FDD\u5B58\uFF0C\u4F46\u98DE\u4E66\u957F\u8FDE\u63A5\u672A\u5EFA\u7ACB\uFF1B\u8BF7\u67E5\u770B\u6700\u65B0\u65E5\u5FD7\u6216\u53D1\u9001 /diag \u6392\u67E5\u3002");
          break;
        }
      } catch {
      }
    }
  };
  const validateSettings = (draft2) => {
    const timeout = Number(draft2.approvalTimeoutSec);
    if (!Number.isFinite(timeout) || timeout < 10 || timeout > 3600) {
      setError("\u5BA1\u6279\u8D85\u65F6\u5FC5\u987B\u5728 10 \u5230 3600 \u79D2\u4E4B\u95F4");
      return null;
    }
    const maxCompleted = Number(draft2.feishuTaskMaxCompleted);
    if (!Number.isInteger(maxCompleted) || maxCompleted < 0 || maxCompleted > 1e3) {
      setError("\u4FDD\u7559\u5DF2\u5B8C\u6210\u4EFB\u52A1\u6570\u5FC5\u987B\u662F 0 \u5230 1000 \u7684\u6574\u6570");
      return null;
    }
    return { timeout, maxCompleted };
  };
  const submitManualConnection = async () => {
    if (draft === null || snapshot === null) return;
    if (draft.appId.trim().length === 0) {
      setError("\u8BF7\u586B\u5199 App ID");
      return;
    }
    if (!/^cli_[0-9a-f]{16}$/.test(draft.appId.trim())) {
      setError("App ID \u683C\u5F0F\u65E0\u6548\uFF1A\u5E94\u4E3A cli_ \u52A0 16 \u4F4D\u5341\u516D\u8FDB\u5236\u5B57\u7B26\uFF08\u4F8B\u5982 cli_0123456789abcdef\uFF09");
      return;
    }
    if (draft.appSecret.trim().length > 0 && !snapshot.credentialsAvailable) {
      setError("\u5F53\u524D\u73AF\u5883\u672A\u63D0\u4F9B DSH credentials \u670D\u52A1\uFF0C\u65E0\u6CD5\u5B89\u5168\u4FDD\u5B58 App Secret\uFF1B\u8BF7\u6539\u7528\u73AF\u5883\u53D8\u91CF\u6216\u5148\u89E3\u51B3 credentials \u670D\u52A1\u3002");
      return;
    }
    const patch = {
      appId: draft.appId.trim(),
      appSecretEnv: draft.appSecretEnv.trim() || "FEISHU_APP_SECRET"
    };
    if (draft.appSecret.trim().length > 0) patch.appSecret = draft.appSecret.trim();
    setBusy(true);
    setError("");
    setNotice("\u6B63\u5728\u4FDD\u5B58\u8FDE\u63A5\u914D\u7F6E\u5E76\u91CD\u65B0\u8FDE\u63A5\u2026");
    try {
      await props.save(patch);
      setDirty(false);
      setDraft((current) => current === null ? current : { ...current, appSecret: "" });
      setNotice("\u2705 \u8FDE\u63A5\u914D\u7F6E\u5DF2\u4FDD\u5B58\uFF0C\u63D2\u4EF6\u6B63\u5728\u91CD\u8F7D\u5E76\u91CD\u65B0\u8FDE\u63A5\u2026");
      await waitForConnectionAfterSave();
    } catch (reason) {
      setNotice("");
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };
  const submit = async () => {
    if (draft === null || snapshot === null) return;
    const checked = validateSettings(draft);
    if (checked === null) return;
    const patch = {
      defaultCwd: draft.defaultCwd,
      allowedWorkspaces: draft.allowedWorkspaces.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
      streaming: draft.streaming,
      approvalMode: draft.approvalMode,
      questionMode: draft.questionMode,
      approvalTimeoutSec: checked.timeout,
      pinConsole: draft.pinConsole,
      autoSendFiles: draft.autoSendFiles,
      syncMutationTasks: draft.syncMutationTasks,
      mutationToolNames: draft.mutationToolNames.split(/[,\r\n]+/).map((name) => name.trim()).filter(Boolean),
      feishuTaskListGuid: draft.feishuTaskListGuid.trim(),
      feishuTaskMaxCompleted: checked.maxCompleted
    };
    setBusy(true);
    setError("");
    setNotice("\u6B63\u5728\u4FDD\u5B58\u8BBE\u7F6E\u2026");
    try {
      await props.save(patch);
      setDirty(false);
      setNotice("\u2705 \u8BBE\u7F6E\u5DF2\u4FDD\u5B58\uFF0C\u63D2\u4EF6\u6B63\u5728\u91CD\u8F7D\u2026");
      await waitForConnectionAfterSave();
    } catch (reason) {
      setNotice("");
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };
  const beginRegistration = async () => {
    setRegistrationBusy(true);
    setError("");
    setNotice("");
    try {
      const info = await props.registrationBegin();
      setRegistration({ info, status: "pending" });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setRegistrationBusy(false);
    }
  };
  const cancelRegistration = async () => {
    try {
      await props.registrationCancel();
    } catch {
    }
    setRegistration(null);
    setNotice("");
  };
  const generate = async () => {
    setPairBusy(true);
    setError("");
    try {
      const next = await props.generatePairing();
      setPairing(next);
      setNow(Date.now());
      setCopied(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPairBusy(false);
    }
  };
  const unbind = async (openId) => {
    setPairBusy(true);
    setError("");
    try {
      const users = await props.unpair(openId);
      setPairedUsers(users);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPairBusy(false);
    }
  };
  const copyCode = async () => {
    if (pairing === null) return;
    try {
      await navigator.clipboard.writeText(`/pair ${pairing.code}`);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  (0, import_react.useEffect)(() => {
    if (registration === null || registration.status !== "pending") return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void props.registrationStatus().then((result) => {
        if (cancelled) return;
        if (result.state === "pending" || result.state === "idle") return;
        if (result.state === "saved") {
          setRegistration((current) => current === null ? current : { ...current, status: "saved", appId: result.appId });
          setNotice(`\u2705 \u5DF2\u7ED1\u5B9A\u98DE\u4E66\u5E94\u7528 ${result.appId}\uFF0C\u6B63\u5728\u91CD\u8F7D\u5E76\u91CD\u65B0\u8FDE\u63A5\u2026`);
          void waitForConnectionAfterSave();
          return;
        }
        setRegistration((current) => current === null ? current : {
          ...current,
          status: result.state,
          ...result.state === "error" ? { message: result.message } : {}
        });
      }).catch(() => {
      });
    }, 2e3);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [registration?.status, props.registrationStatus]);
  if (snapshot === null || draft === null) {
    return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "fb-config", "aria-label": "dsh-feishu-link \u914D\u7F6E", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: STYLE }),
      error.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { role: "alert", className: "fb-error", children: [
        "\u274C ",
        error
      ] }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { role: "status", children: "\u6B63\u5728\u52A0\u8F7D\u98DE\u4E66\u6865\u914D\u7F6E\u2026" })
    ] });
  }
  const status = connectionLabel(snapshot.connectionState);
  const recentWarnings = snapshot.recentLogs ?? [];
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "fb-config", "aria-label": "dsh-feishu-link \u914D\u7F6E", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: STYLE }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "fb-row fb-between", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { className: "fb-title", children: "dsh-feishu-link" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { role: "status", className: "fb-badge", style: { color: status.color }, children: status.text })
    ] }),
    !snapshot.configAvailable ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "fb-warning", children: "\u5F53\u524D profile \u4E0D\u652F\u6301\u5728\u9875\u9762\u4E2D\u4FDD\u5B58\u914D\u7F6E\uFF08\u7F3A\u5C11 configEditor\uFF09\u3002\u53EF\u7F16\u8F91 profile \u7684 cordis.patch.yml \u540E\u91CD\u542F DSH\u3002" }) : null,
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "fb-connect", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "fb-row fb-gap fb-modebar", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { className: "fb-subtitle", children: "\u8FDE\u63A5\u98DE\u4E66" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "fb-tabs", role: "tablist", "aria-label": "\u98DE\u4E66\u8FDE\u63A5\u65B9\u5F0F", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              role: "tab",
              "aria-selected": mode !== "manual",
              className: `fb-tab ${mode !== "manual" ? "fb-tab-active" : ""}`,
              onClick: () => setMode("qr"),
              children: "\u626B\u7801\u7ED1\u5B9A\uFF08\u63A8\u8350\uFF09"
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              role: "tab",
              "aria-selected": mode === "manual",
              className: `fb-tab ${mode === "manual" ? "fb-tab-active" : ""}`,
              onClick: () => setMode("manual"),
              children: "\u624B\u52A8\u914D\u7F6E AppID / AppSecret"
            }
          )
        ] })
      ] }),
      mode !== "manual" ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "fb-qr-panel", children: [
        registration === null ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "fb-hint", children: "\u4F7F\u7528\u98DE\u4E66 App \u626B\u63CF\u4E8C\u7EF4\u7801\uFF0C\u4E00\u952E\u521B\u5EFA\u5E76\u7ED1\u5B9A\u4E13\u5C5E\u673A\u5668\u4EBA\u5E94\u7528\uFF08\u63A8\u8350\uFF09\u3002\u626B\u7801\u540E\u6309\u98DE\u4E66\u9875\u9762\u63D0\u793A\u786E\u8BA4\u5373\u53EF\uFF0C\u51ED\u8BC1\u4F1A\u81EA\u52A8\u4FDD\u5B58\u3002" }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "fb-row fb-gap", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "button",
              {
                type: "button",
                className: "fb-button fb-primary",
                onClick: () => void beginRegistration(),
                disabled: registrationBusy || !snapshot.configAvailable,
                children: registrationBusy ? "\u6B63\u5728\u751F\u6210\u4E8C\u7EF4\u7801\u2026" : "\u751F\u6210\u7ED1\u5B9A\u4E8C\u7EF4\u7801"
              }
            ),
            snapshot.appId ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "fb-hint", children: [
              "\u5F53\u524D\u5DF2\u914D\u7F6E App ID\uFF1A",
              snapshot.appId
            ] }) : null
          ] })
        ] }) : registration.status === "pending" ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "fb-qr-layout", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("img", { className: "fb-qr", src: registration.info.qrDataUrl, alt: "\u98DE\u4E66\u626B\u7801\u7ED1\u5B9A\u4E8C\u7EF4\u7801", width: 240, height: 240 }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "fb-qr-side", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: "\u8BF7\u4F7F\u7528\u98DE\u4E66 App \u626B\u7801\uFF0C\u6216\u5728\u6D4F\u89C8\u5668\u6253\u5F00\u4E0B\u65B9\u94FE\u63A5\uFF0C\u5E76\u6309\u9875\u9762\u63D0\u793A\u786E\u8BA4\u3002" }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "fb-hint", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("a", { href: registration.info.verificationUrl, target: "_blank", rel: "noreferrer", children: registration.info.verificationUrl }) }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "fb-hint", children: [
              "\u5907\u7528\u7801\uFF1A",
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: registration.info.userCode })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "fb-countdown", children: [
              "\u4E8C\u7EF4\u7801\u5269\u4F59 ",
              countdownText(registration.info.expiresAt - now)
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "fb-button", onClick: () => void cancelRegistration(), children: "\u53D6\u6D88" })
          ] })
        ] }) : registration.status === "saved" ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "fb-notice", children: [
          "\u2705 \u5DF2\u7ED1\u5B9A\u98DE\u4E66\u5E94\u7528 ",
          registration.appId,
          "\uFF0C\u6B63\u5728\u4FDD\u5B58\u5E76\u91CD\u65B0\u8FDE\u63A5\u2026"
        ] }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { role: "alert", className: "fb-error", children: registration.status === "denied" ? "\u626B\u7801\u7ED1\u5B9A\u5DF2\u53D6\u6D88\u3002" : registration.status === "expired" ? "\u4E8C\u7EF4\u7801\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u751F\u6210\u3002" : `\u626B\u7801\u7ED1\u5B9A\u5931\u8D25\uFF1A${registration.message ?? "\u672A\u77E5\u9519\u8BEF"}` }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "fb-button fb-primary",
              onClick: () => void beginRegistration(),
              disabled: registrationBusy || !snapshot.configAvailable,
              children: "\u91CD\u65B0\u751F\u6210\u4E8C\u7EF4\u7801"
            }
          )
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "fb-hint", children: "\u626B\u7801\u4F1A\u521B\u5EFA/\u7ED1\u5B9A\u98DE\u4E66\u5E94\u7528\u5E76\u66FF\u6362\u5F53\u524D App ID \u4E0E App Secret\u3002\u5DF2\u6709\u98DE\u4E66\u81EA\u5EFA\u5E94\u7528\u65F6\u8BF7\u6539\u7528\u300C\u624B\u52A8\u914D\u7F6E\u300D\u3002" })
      ] }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "fb-manual", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "fb-grid2", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "fb-field", children: [
            "App ID",
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("input", { className: "fb-input", value: draft.appId, disabled: busy, placeholder: "cli_...", onChange: (event) => update("appId", event.target.value) })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "fb-field", children: [
            "App Secret\uFF08\u5BC6\u6587\uFF09",
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              "input",
              {
                className: "fb-input",
                type: "password",
                autoComplete: "new-password",
                value: draft.appSecret,
                disabled: busy || !snapshot.credentialsAvailable,
                placeholder: snapshot.secretConfigured ? "\u5DF2\u914D\u7F6E\uFF0C\u7559\u7A7A\u8868\u793A\u4FDD\u6301\u4E0D\u53D8" : "\u7C98\u8D34\u98DE\u4E66 App Secret",
                onChange: (event) => update("appSecret", event.target.value)
              }
            )
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "fb-hint", children: [
          snapshot.credentialsAvailable ? snapshot.secretConfigured ? "\u5BC6\u94A5\u5DF2\u4FDD\u5B58\u5728 DSH \u672C\u5730\u51ED\u636E\u5B58\u50A8\uFF0C\u914D\u7F6E\u6587\u4EF6\u53EA\u4FDD\u5B58\u5F15\u7528\u540D\u3002" : "\u4FDD\u5B58\u65F6\u5BC6\u94A5\u4F1A\u5199\u5165 DSH \u672C\u5730\u51ED\u636E\u5B58\u50A8\uFF0C\u4E0D\u4F1A\u5199\u5165 YAML\u3002" : "\u5F53\u524D\u73AF\u5883\u672A\u6302\u8F7D credentials \u670D\u52A1\uFF1A\u8FD9\u91CC\u4EC5\u53EF\u914D\u7F6E\u51ED\u636E\u5F15\u7528\u540D\uFF0C\u8BF7\u6539\u7528\u73AF\u5883\u53D8\u91CF\u63D0\u4F9B App Secret\u3002",
          snapshot.secretSource ? ` \u6765\u6E90\uFF1A${snapshot.secretSource}` : ""
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "fb-field", children: [
          "\u51ED\u636E\u5F15\u7528\u540D\uFF08appSecretEnv\uFF09",
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              className: "fb-input",
              value: draft.appSecretEnv,
              disabled: busy,
              placeholder: "FEISHU_APP_SECRET",
              onChange: (event) => update("appSecretEnv", event.target.value)
            }
          )
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "fb-hint", children: "\u9700\u8981\u5148\u5728\u98DE\u4E66\u5F00\u653E\u5E73\u53F0\u521B\u5EFA\u4F01\u4E1A\u81EA\u5EFA\u5E94\u7528\u5E76\u914D\u7F6E\u6743\u9650\u3001\u4E8B\u4EF6\u4E0E\u56DE\u8C03\uFF0C\u6B65\u9AA4\u89C1\u63D2\u4EF6\u8BE6\u60C5\u9875 README\u300C\u624B\u52A8\u914D\u7F6E\u6A21\u5F0F\u300D\u3002" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "fb-row fb-gap", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "fb-button fb-primary",
              onClick: () => void submitManualConnection(),
              disabled: busy || !snapshot.configAvailable,
              children: busy ? "\u4FDD\u5B58\u4E2D\u2026" : "\u4FDD\u5B58\u5E76\u8FDE\u63A5"
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "fb-hint", children: "\u4FDD\u5B58\u540E\u63D2\u4EF6\u4F1A\u91CD\u8F7D\u5E76\u91CD\u65B0\u8FDE\u63A5\u3002" })
        ] })
      ] })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("hr", { className: "fb-divider" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { className: "fb-subtitle", children: "\u5E38\u7528\u8BBE\u7F6E" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "fb-field", children: [
      "\u9ED8\u8BA4\u5DE5\u4F5C\u76EE\u5F55\uFF08defaultCwd\uFF09",
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "input",
        {
          className: "fb-input",
          value: draft.defaultCwd,
          disabled: busy,
          onChange: (event) => update("defaultCwd", event.target.value)
        }
      )
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "fb-field", children: [
      "\u5DE5\u4F5C\u533A\u767D\u540D\u5355\uFF08allowedWorkspaces\uFF0C\u6BCF\u884C\u4E00\u4E2A\u76EE\u5F55\uFF09",
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "textarea",
        {
          className: "fb-input",
          rows: 3,
          value: draft.allowedWorkspaces,
          disabled: busy,
          onChange: (event) => update("allowedWorkspaces", event.target.value)
        }
      )
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "fb-hint", children: "\u7559\u7A7A\uFF1A\u5141\u8BB8 defaultCwd \u53CA\u6240\u6709\u5DF2\u6CE8\u518C DSH \u9879\u76EE\u76EE\u5F55\uFF1B\u975E\u7A7A\uFF1A\u53EA\u5141\u8BB8 defaultCwd \u4E0E\u5217\u51FA\u7684\u76EE\u5F55\uFF08\u4E25\u683C\u767D\u540D\u5355\uFF09\u3002" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "fb-grid2", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "fb-field", children: [
        "\u5BA1\u6279\u6A21\u5F0F\uFF08approvalMode\uFF09",
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "select",
          {
            className: "fb-input",
            value: draft.approvalMode,
            disabled: busy,
            onChange: (event) => update("approvalMode", event.target.value),
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: "feishu-first", children: "feishu-first\uFF08\u98DE\u4E66\u5BA1\u6279\u5361\u7247\uFF09" }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: "race", children: "race\uFF08\u98DE\u4E66\u4E0E\u684C\u9762\u7AEF\u7ADE\u901F\uFF09" })
            ]
          }
        )
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "fb-field", children: [
        "\u5BA1\u6279\u8D85\u65F6\uFF08\u79D2\uFF09",
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "input",
          {
            className: "fb-input",
            type: "number",
            min: "10",
            max: "3600",
            step: "1",
            value: draft.approvalTimeoutSec,
            disabled: busy,
            onChange: (event) => update("approvalTimeoutSec", event.target.value)
          }
        )
      ] })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "fb-field", children: [
      "\u63D0\u95EE\u6A21\u5F0F\uFF08questionMode\uFF09",
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
        "select",
        {
          className: "fb-input",
          value: draft.questionMode,
          disabled: busy,
          onChange: (event) => update("questionMode", event.target.value),
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: "race", children: "race\uFF08\u98DE\u4E66\u5361\u7247\u4E0E\u684C\u9762\u7AEF\u5F39\u7A97\u540C\u65F6\u51FA\u73B0\uFF0C\u8C01\u5148\u7B54\u8C01\u751F\u6548\uFF09" }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: "feishu-first", children: "feishu-first\uFF08\u53EA\u7531\u98DE\u4E66\u5361\u7247\u56DE\u7B54\uFF09" }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: "desktop", children: "desktop\uFF08\u4E0D\u63A5\u7BA1\uFF0C\u53EA\u7531\u684C\u9762\u7AEF\u56DE\u7B54\uFF09" })
          ]
        }
      )
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "fb-hint", children: "apply \u5230 ask_user_question \u63D0\u95EE\uFF1Arace \u65F6\u98DE\u4E66\u548C Desktop \u90FD\u80FD\u4F5C\u7B54\uFF0C\u5148\u63D0\u4EA4\u7684\u751F\u6548\uFF0C\u53E6\u4E00\u8FB9\u81EA\u52A8\u6536\u5C3E\uFF1Bfeishu-first \u4F1A\u5C4F\u853D Desktop \u7684\u63D0\u95EE\u5F39\u7A97\uFF1Bdesktop \u5219\u4E0D\u5728\u98DE\u4E66\u663E\u793A\u63D0\u95EE\u5361\u7247\u3002" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "fb-check", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "input",
        {
          type: "checkbox",
          checked: draft.streaming,
          disabled: busy,
          onChange: (event) => update("streaming", event.target.checked)
        }
      ),
      "\u542F\u7528\u6D41\u5F0F\u5361\u7247\u66F4\u65B0\uFF08streaming\uFF09"
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "fb-check", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "input",
        {
          type: "checkbox",
          checked: draft.pinConsole,
          disabled: busy,
          onChange: (event) => update("pinConsole", event.target.checked)
        }
      ),
      "\u5728\u5355\u804A\u9876\u90E8 Pin \u5E38\u9A7B DSH \u63A7\u5236\u53F0\u5361\u7247\uFF08pinConsole\uFF09"
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "fb-check", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "input",
        {
          type: "checkbox",
          checked: draft.autoSendFiles,
          disabled: busy,
          onChange: (event) => update("autoSendFiles", event.target.checked)
        }
      ),
      "Agent \u4EA7\u51FA\u6587\u4EF6\u81EA\u52A8\u56DE\u4F20\u98DE\u4E66\uFF08autoSendFiles\uFF1A\u6587\u6863/\u56FE\u7247/\u538B\u7F29\u5305\uFF0C\u6BCF\u8F6E\u6700\u591A 5 \u4E2A\u3001\u5355\u4E2A\u4E0D\u8D85\u8FC7 10MB\uFF09"
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("hr", { className: "fb-divider" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { className: "fb-subtitle", children: "\u98DE\u4E66 Task v2 \u53CC\u5411\u8054\u52A8\uFF08\u53EF\u9009\uFF09" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "fb-check", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "input",
        {
          type: "checkbox",
          checked: draft.syncMutationTasks,
          disabled: busy,
          onChange: (event) => update("syncMutationTasks", event.target.checked)
        }
      ),
      "\u542F\u7528\u98DE\u4E66\u4EFB\u52A1\u540C\u6B65\uFF08syncMutationTasks\uFF09\uFF1A\u4FEE\u6539\u7C7B\u4EFB\u52A1\u81EA\u52A8\u540C\u6B65\u5230\u98DE\u4E66\u4EFB\u52A1\uFF1B\u53D1\u9001\u5230\u4F1A\u8BDD\u7684\u98DE\u4E66\u4EFB\u52A1\u4E5F\u4F1A\u88AB\u63A5\u7BA1\u5904\u7406"
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "fb-grid2", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "fb-field", children: [
        "\u4FEE\u6539\u7C7B\u5DE5\u5177\u540D\uFF08mutationToolNames\uFF0C\u9017\u53F7\u6216\u6362\u884C\u5206\u9694\uFF09",
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "input",
          {
            className: "fb-input",
            value: draft.mutationToolNames,
            disabled: busy,
            onChange: (event) => update("mutationToolNames", event.target.value)
          }
        )
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "fb-field", children: [
        "\u4EFB\u52A1\u6E05\u5355 GUID\uFF08feishuTaskListGuid\uFF0C\u53EF\u7559\u7A7A\uFF09",
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "input",
          {
            className: "fb-input",
            value: draft.feishuTaskListGuid,
            disabled: busy,
            onChange: (event) => update("feishuTaskListGuid", event.target.value)
          }
        )
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "fb-field", children: [
        "\u4FDD\u7559\u6700\u8FD1\u5DF2\u5B8C\u6210\u7684\u98DE\u4E66\u4EFB\u52A1\u6570\uFF08Top N\uFF09",
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "input",
          {
            className: "fb-input",
            type: "number",
            min: "0",
            max: "1000",
            step: "1",
            value: draft.feishuTaskMaxCompleted,
            disabled: busy,
            onChange: (event) => update("feishuTaskMaxCompleted", event.target.value)
          }
        )
      ] })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "fb-hint", children: "\u9700\u8981\u98DE\u4E66\u5E94\u7528\u5177\u5907 task:task:write / task:task:read \u6743\u9650\u3002\u5F00\u542F\u540E\uFF0C\u5411\u4F1A\u8BDD\u53D1\u9001\u98DE\u4E66\u4EFB\u52A1 AppLink \u6216\u4EFB\u52A1\u5361\u7247\u5373\u53EF\u8BA9 DSH \u5904\u7406\uFF1B\u4EFB\u52A1\u5F00\u59CB/\u5B8C\u6210\u4F1A\u56DE\u5199\u8BC4\u8BBA\u4E0E\u72B6\u6001\u3002" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "fb-row fb-gap", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "fb-button fb-primary", onClick: () => void submit(), disabled: busy || !snapshot.configAvailable, children: busy ? "\u4FDD\u5B58\u4E2D\u2026" : "\u4FDD\u5B58\u8BBE\u7F6E" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "button",
        {
          type: "button",
          className: "fb-button",
          onClick: () => {
            setDraft(draftFrom(snapshot));
            setDirty(false);
            setNotice("");
          },
          disabled: busy || !dirty,
          children: "\u653E\u5F03\u4FEE\u6539"
        }
      )
    ] }),
    notice.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { role: "status", className: "fb-notice", children: notice }) : null,
    error.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { role: "alert", className: "fb-error", children: [
      "\u274C ",
      error
    ] }) : null,
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("hr", { className: "fb-divider" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { className: "fb-subtitle", children: "\u914D\u5BF9\u7ED1\u5B9A\uFF08/pair\uFF09" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "fb-hint", children: [
      "\u5728\u98DE\u4E66\u673A\u5668\u4EBA\u79C1\u804A\u53D1\u9001 ",
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: "/pair \u516D\u4F4D\u914D\u5BF9\u7801" }),
      " \u5B8C\u6210\u7ED1\u5B9A\uFF1B5 \u5206\u949F\u6709\u6548\u3001\u6210\u529F\u4E00\u6B21\u5373\u5931\u6548\uFF0C\u8FDE\u7EED\u8F93\u9519 5 \u6B21\u4F5C\u5E9F\u3002"
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "fb-row fb-gap", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "fb-button", onClick: () => void generate(), disabled: pairBusy, children: pairBusy ? "\u751F\u6210\u4E2D\u2026" : pairing ? "\u91CD\u65B0\u751F\u6210\u914D\u5BF9\u7801" : "\u751F\u6210\u914D\u5BF9\u7801" }),
      pairing && remainingMs > 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { className: "fb-code", children: pairing.code }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { role: "timer", className: "fb-countdown", children: [
          "\u5269\u4F59 ",
          remainingText
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "fb-button", onClick: () => void copyCode(), children: copied ? "\u5DF2\u590D\u5236 /pair \u6307\u4EE4" : "\u590D\u5236 /pair \u6307\u4EE4" })
      ] }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "fb-hint", children: pairing ? "\u914D\u5BF9\u7801\u5DF2\u8FC7\u671F" : "\u5F53\u524D\u6CA1\u6709\u6709\u6548\u914D\u5BF9\u7801" })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("h4", { className: "fb-subtitle", children: [
      "\u5DF2\u7ED1\u5B9A\u7684\u98DE\u4E66\u7528\u6237\uFF08",
      pairedUsers.length,
      "\uFF09"
    ] }),
    pairedUsers.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "fb-hint", children: "\u6682\u65E0\u5DF2\u7ED1\u5B9A\u7528\u6237\u3002" }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "fb-users", children: pairedUsers.map((user) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { className: "fb-user", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: user.openId }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("br", {}),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "fb-hint", children: [
          "\u7ED1\u5B9A\u4E8E ",
          formatTime(user.pairedAt)
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "button",
        {
          type: "button",
          className: "fb-button",
          disabled: pairBusy,
          onClick: () => void unbind(user.openId),
          children: "\u89E3\u7ED1"
        }
      )
    ] }, user.openId)) }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("hr", { className: "fb-divider" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { className: "fb-subtitle", children: "\u5065\u5EB7\u4E0E\u8BCA\u65AD" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "fb-hint", children: [
      "\u63D2\u4EF6\u7248\u672C\uFF1A",
      snapshot.pluginVersion ?? "\u672A\u77E5",
      " \xB7 \u672C\u5730\u65E5\u5FD7\uFF1A",
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: snapshot.logFile ?? "\uFF08\u672A\u542F\u7528\uFF09" })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "fb-hint", children: [
      "\u65E5\u5FD7\u53EA\u4FDD\u5B58\u5728\u672C\u673A\u5E76\u5DF2\u8131\u654F\u3002\u5728\u98DE\u4E66\u53D1\u9001 ",
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { children: "/diag" }),
      " \u53EF\u53E6\u5916\u751F\u6210\u5E26\u4F1A\u8BDD\u4E0E\u4EFB\u52A1\u4FE1\u606F\u7684\u8BCA\u65AD JSON\u3002"
    ] }),
    recentWarnings.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "fb-hint", children: "\u6700\u8FD1\u6CA1\u6709\u8B66\u544A\u3002" }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "fb-log-list", children: recentWarnings.map((entry, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { className: "fb-log-item", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "fb-hint", children: formatTime(entry.at) }),
      " ",
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("strong", { children: [
        "[",
        entry.level,
        "]"
      ] }),
      " ",
      entry.message
    ] }, `${entry.at}-${index}`)) })
  ] });
}
var STYLE = `
.fb-config { display: flex; flex-direction: column; gap: 10px; font-size: 13px; color: var(--dsw-alias-label-primary); }
.fb-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.fb-between { justify-content: space-between; }
.fb-gap { gap: 12px; }
.fb-title { margin: 0; font-size: 15px; font-weight: 600; }
.fb-subtitle { margin: 4px 0 0; font-size: 13px; font-weight: 600; }
.fb-field { display: flex; flex-direction: column; gap: 4px; font-weight: 500; }
.fb-input { min-height: 30px; padding: 4px 8px; border: .5px solid var(--dsw-alias-border-l4, #ccc); border-radius: var(--dsw-radius-md, 6px); background: var(--dsw-alias-bg-base, transparent); color: var(--dsw-alias-label-primary, inherit); font: inherit; box-sizing: border-box; width: 100%; }
.fb-grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
.fb-hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
.fb-notice { margin: 0; color: var(--dsw-alias-state-success-primary, #2a9d62); }
.fb-error { margin: 0; color: var(--dsw-alias-state-error-primary, #c0392b); }
.fb-warning { margin: 0; color: var(--dsw-alias-state-warning-primary, #b8860b); }
.fb-button { min-height: 30px; padding: 4px 10px; border: .5px solid var(--dsw-alias-border-l4, #ccc); border-radius: var(--dsw-radius-md, 6px); background: transparent; color: inherit; font: inherit; cursor: pointer; }
.fb-button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.fb-button:disabled { opacity: .55; cursor: default; }
.fb-primary { background: var(--dsw-alias-link, #3370ff); color: #fff; border-color: transparent; }
.fb-check { display: flex; align-items: center; gap: 6px; }
.fb-divider { border: 0; border-top: .5px solid var(--dsw-alias-border-l4, #ccc); margin: 8px 0; }
.fb-code { font-size: 20px; letter-spacing: 3px; font-weight: 700; padding: 2px 10px; border-radius: var(--dsw-radius-md, 6px); background: var(--dsw-alias-bg-layer-3, rgba(127,127,127,.12)); }
.fb-countdown { font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); }
.fb-users { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.fb-user { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 8px; border: .5px solid var(--dsw-alias-border-l4, #ccc); border-radius: var(--dsw-radius-md, 6px); }
.fb-badge { font-weight: 600; }
.fb-connect { display: flex; flex-direction: column; gap: 8px; }
.fb-modebar { justify-content: space-between; margin-top: 4px; }
.fb-tabs { display: flex; gap: 4px; flex-wrap: wrap; }
.fb-tab { min-height: 28px; padding: 4px 10px; border: .5px solid var(--dsw-alias-border-l4, #ccc); border-radius: var(--dsw-radius-md, 6px); background: transparent; color: inherit; font: inherit; cursor: pointer; }
.fb-tab-active { background: var(--dsw-alias-link, #3370ff); color: #fff; border-color: transparent; }
.fb-qr-panel, .fb-manual { display: flex; flex-direction: column; gap: 8px; }
.fb-qr-layout { display: flex; gap: 16px; flex-wrap: wrap; align-items: flex-start; }
.fb-qr { border-radius: var(--dsw-radius-md, 6px); background: #fff; padding: 4px; box-sizing: border-box; }
.fb-qr-side { display: flex; flex-direction: column; gap: 6px; min-width: 220px; flex: 1; }
.fb-qr-side p { margin: 0; overflow-wrap: anywhere; }
.fb-log-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
.fb-log-item { padding: 4px 6px; border-radius: var(--dsw-radius-md, 6px); background: var(--dsw-alias-bg-layer-3, rgba(127,127,127,.12)); overflow-wrap: anywhere; line-height: 1.5; }
`;
return module.exports;}});
//# sourceMappingURL=client.js.map