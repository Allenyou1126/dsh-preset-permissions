/**
 * Apply an agent preset's approval policy and default permission preset to
 * the sessions it composes.
 *
 * Permission presets and the approval default are process-wide Host state.
 * A preset therefore contributes its defaults through this scoped row: the
 * scope-filtered `agent/created` edge covers sessions created with the preset,
 * and `agent-preset/selected` covers a blank session switched into it. Both
 * write the Session's own durable permission events, never the Host defaults.
 *
 * @module index
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { AUTO_PRESET, CUSTOM_PRESET } from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-permission-presets'
import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-user-approval'

/** Cordis plugin name. */
export const name = 'dsh-preset-permissions'

/** The permission and approval services this row writes through. */
export const inject = ['permissionPresets', 'approval', 'agents']

/** One preset's permission defaults. */
export interface Config {
  /**
   * The approval policy every fresh session of this preset starts with.
   * Omission keeps the permission preset's own approval (or the Host default).
   */
  approvalPolicy?: 'ask' | 'never'
  /**
   * The permission preset every fresh session of this preset starts with.
   * It must name a configured table entry; `auto` is accepted while the Auto
   * review integration is loaded, and `custom` is rejected as derived state.
   */
  permissionPreset?: string
}

/** Runtime schema for this row's config. */
export const Config: z<Config> = z.object({
  approvalPolicy: z.union(['ask', 'never'] as const),
  permissionPreset: z.string().min(1),
})

/**
 * Register this preset scope's creation and blank-switch handlers.
 *
 * @param ctx - preset scope owning the listeners.
 * @param config - validated permission defaults.
 */
export function apply(ctx: Context, config: Config): void {
  const presetKey = scopeOf(ctx)
  if (presetKey === undefined) {
    throw new Error("dsh-preset-permissions: mount this row inside an agent preset's plugins list, not the Host composition")
  }
  const preset = config.permissionPreset
  const approvalPolicy = config.approvalPolicy
  if (preset === undefined && approvalPolicy === undefined) {
    throw new Error('dsh-preset-permissions: set approvalPolicy and/or permissionPreset')
  }
  if (approvalPolicy !== undefined && approvalPolicy !== 'ask' && approvalPolicy !== 'never') {
    throw new TypeError('dsh-preset-permissions: approvalPolicy must be "ask" or "never"')
  }
  if (preset !== undefined) {
    if (preset.trim().length === 0) {
      throw new Error('dsh-preset-permissions: permissionPreset must not be blank')
    }
    if (preset === CUSTOM_PRESET) {
      throw new Error('dsh-preset-permissions: "custom" is derived state and cannot be a preset default')
    }
    // `auto` is registered dynamically by the Auto review integration, whose
    // activation may follow this preset row; validate every other entry now.
    if (preset !== AUTO_PRESET) {
      try {
        ctx.permissionPresets.resolve(preset)
      } catch {
        throw new Error(
          `dsh-preset-permissions: unknown permission preset "${preset}" (available: ${ctx.permissionPresets.names.join(', ')})`,
        )
      }
    }
  }
  // Capture the services once: a queued blank-switch write must not re-enter a
  // context whose fiber may have unloaded in the meantime.
  const permissionPresets = ctx.permissionPresets
  const approval = ctx.approval
  const agents = ctx.agents
  const logger = ctx.logger
  let active = true
  ctx.effect(() => () => { active = false }, 'dsh-preset-permissions.alive')

  const belongsToThisPreset = (agent: Agent): boolean => {
    const key = scopeOf(agent.ctx)
    return key !== undefined && scopeParentOf(key) === presetKey
  }

  const isFreshTopLevel = (agent: Agent): boolean =>
    agent.session.header.origin === undefined && agent.session.inheritedEventCount === 0

  const isBlank = (session: Session): boolean => {
    const boundary = agents.turnBoundaryOf(session)
    return boundary.openTurnStartSeq === null && boundary.lastTurn === 0
  }

  const applyPolicy = (session: Session): void => {
    if (preset !== undefined) permissionPresets.set(session, preset)
    if (approvalPolicy !== undefined) {
      const effective = approval.overrideOf(session) ?? approval.config.policy ?? 'ask'
      if (effective !== approvalPolicy) session.append('approval/policy', { policy: approvalPolicy })
    }
  }

  // The permission service prepends its own creation listener, so this one runs
  // after the Host default is pinned and its writes win. Do not prepend here.
  ctx.on('agent/created', ({ agent, source }) => {
    if (source !== 'startup' || !isFreshTopLevel(agent)) return undefined
    try {
      applyPolicy(agent.session)
    } catch (error: unknown) {
      throw preset === AUTO_PRESET ? autoUnavailable(error) : failure(error)
    }
    return undefined
  })

  // The registry emits this from its own `session/event` listener while the
  // selection append is still publishing, so appending here would be rejected
  // as a re-entrant write. Defer one microtask; the select caller resolves
  // after it, so the policy is durable before the first turn can start.
  ctx.on('agent-preset/selected', (sessionId) => {
    const agent = agents.get(sessionId)
    if (agent === undefined || !belongsToThisPreset(agent)) return
    if (!isFreshTopLevel(agent) || !isBlank(agent.session)) return
    queueMicrotask(() => {
      if (!active) return
      const current = agents.get(sessionId)
      if (current === undefined || current !== agent) return
      if (!belongsToThisPreset(current)) return
      if (!isFreshTopLevel(current) || !isBlank(current.session)) return
      try {
        applyPolicy(current.session)
      } catch (error: unknown) {
        // The select Remote has already returned; a warning is the only
        // remaining report surface. Creation failures still throw loudly.
        const hint = preset === AUTO_PRESET
          ? ' (the Auto review integration is unavailable; enable @deepseek-ai/dsh-experimental-auto-review or remove permissionPreset: auto)'
          : ''
        logger.warn(`dsh-preset-permissions: blank preset switch failed to apply its permission defaults: ${messageOf(error)}${hint}`)
      }
    })
  })
}

/** Turn an unavailable Auto integration into an actionable creation failure. */
function autoUnavailable(cause: unknown): Error {
  return new Error(
    'dsh-preset-permissions: permissionPreset "auto" requires the Auto review integration; '
    + 'enable @deepseek-ai/dsh-experimental-auto-review or remove permissionPreset: auto',
    cause instanceof Error ? { cause } : undefined,
  )
}

/** Prefix one failure with this plugin's name, preserving the original cause. */
function failure(error: unknown): Error {
  const text = messageOf(error)
  const wrapped = new Error(
    text.startsWith('dsh-preset-permissions:') ? text : `dsh-preset-permissions: ${text}`,
    error instanceof Error ? { cause: error } : undefined,
  )
  return wrapped
}

/** Read a human-readable message from an unknown thrown value. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
