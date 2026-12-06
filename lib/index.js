// src/index.ts
import z from "@deepseek-ai/schemastery";
import { AUTO_PRESET, CUSTOM_PRESET } from "@deepseek-ai/dsh-permission-presets";
import { scopeOf, scopeParentOf } from "@deepseek-ai/dsh-scope";
var name = "dsh-preset-permissions";
var inject = ["permissionPresets", "approval", "agents"];
var Config = z.object({
  approvalPolicy: z.union(["ask", "never"]),
  permissionPreset: z.string().min(1)
});
function apply(ctx, config) {
  const presetKey = scopeOf(ctx);
  if (presetKey === void 0) {
    throw new Error("dsh-preset-permissions: mount this row inside an agent preset's plugins list, not the Host composition");
  }
  const preset = config.permissionPreset;
  const approvalPolicy = config.approvalPolicy;
  if (preset === void 0 && approvalPolicy === void 0) {
    throw new Error("dsh-preset-permissions: set approvalPolicy and/or permissionPreset");
  }
  if (approvalPolicy !== void 0 && approvalPolicy !== "ask" && approvalPolicy !== "never") {
    throw new TypeError('dsh-preset-permissions: approvalPolicy must be "ask" or "never"');
  }
  if (preset !== void 0) {
    if (preset.trim().length === 0) {
      throw new Error("dsh-preset-permissions: permissionPreset must not be blank");
    }
    if (preset === CUSTOM_PRESET) {
      throw new Error('dsh-preset-permissions: "custom" is derived state and cannot be a preset default');
    }
    if (preset !== AUTO_PRESET) {
      try {
        ctx.permissionPresets.resolve(preset);
      } catch {
        throw new Error(
          `dsh-preset-permissions: unknown permission preset "${preset}" (available: ${ctx.permissionPresets.names.join(", ")})`
        );
      }
    }
  }
  const permissionPresets = ctx.permissionPresets;
  const approval = ctx.approval;
  const agents = ctx.agents;
  const logger = ctx.logger;
  let active = true;
  ctx.effect(() => () => {
    active = false;
  }, "dsh-preset-permissions.alive");
  const belongsToThisPreset = (agent) => {
    const key = scopeOf(agent.ctx);
    return key !== void 0 && scopeParentOf(key) === presetKey;
  };
  const isFreshTopLevel = (agent) => agent.session.header.origin === void 0 && agent.session.inheritedEventCount === 0;
  const isBlank = (session) => {
    const boundary = agents.turnBoundaryOf(session);
    return boundary.openTurnStartSeq === null && boundary.lastTurn === 0;
  };
  const applyPolicy = (session) => {
    if (preset !== void 0) permissionPresets.set(session, preset);
    if (approvalPolicy !== void 0) {
      const effective = approval.overrideOf(session) ?? approval.config.policy ?? "ask";
      if (effective !== approvalPolicy) session.append("approval/policy", { policy: approvalPolicy });
    }
  };
  ctx.on("agent/created", ({ agent, source }) => {
    if (source !== "startup" || !isFreshTopLevel(agent)) return void 0;
    try {
      applyPolicy(agent.session);
    } catch (error) {
      throw preset === AUTO_PRESET ? autoUnavailable(error) : failure(error);
    }
    return void 0;
  });
  ctx.on("agent-preset/selected", (sessionId) => {
    const agent = agents.get(sessionId);
    if (agent === void 0 || !belongsToThisPreset(agent)) return;
    if (!isFreshTopLevel(agent) || !isBlank(agent.session)) return;
    queueMicrotask(() => {
      if (!active) return;
      const current = agents.get(sessionId);
      if (current === void 0 || current !== agent) return;
      if (!belongsToThisPreset(current)) return;
      if (!isFreshTopLevel(current) || !isBlank(current.session)) return;
      try {
        applyPolicy(current.session);
      } catch (error) {
        const hint = preset === AUTO_PRESET ? " (the Auto review integration is unavailable; enable @deepseek-ai/dsh-experimental-auto-review or remove permissionPreset: auto)" : "";
        logger.warn(`dsh-preset-permissions: blank preset switch failed to apply its permission defaults: ${messageOf(error)}${hint}`);
      }
    });
  });
}
function autoUnavailable(cause) {
  return new Error(
    'dsh-preset-permissions: permissionPreset "auto" requires the Auto review integration; enable @deepseek-ai/dsh-experimental-auto-review or remove permissionPreset: auto',
    cause instanceof Error ? { cause } : void 0
  );
}
function failure(error) {
  const text = messageOf(error);
  const wrapped = new Error(
    text.startsWith("dsh-preset-permissions:") ? text : `dsh-preset-permissions: ${text}`,
    error instanceof Error ? { cause: error } : void 0
  );
  return wrapped;
}
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}
export {
  Config,
  apply,
  inject,
  name
};
//# sourceMappingURL=index.js.map
