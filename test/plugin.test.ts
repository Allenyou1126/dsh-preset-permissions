import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionStartSource } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { brandString } from '@deepseek-ai/dsh-brand'
import PermissionPresetService from '@deepseek-ai/dsh-permission-presets'
import { bindScopeParent, createScope, scopeTarget, type Scope } from '@deepseek-ai/dsh-scope'
import {
  buildSessionHeader,
  SessionSeq,
  type Session,
  type SessionHeaderMeta,
  type SessionId,
} from '@deepseek-ai/dsh-session'
import type { SessionData } from '@deepseek-ai/dsh-session-data'
import SessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import ApprovalService from '@deepseek-ai/dsh-user-approval'

interface PresetConfig {
  approvalPolicy?: 'ask' | 'never'
  permissionPreset?: string
}

interface PluginModule {
  name?: string
  inject?: string[]
  apply(ctx: Context, config: PresetConfig): void
}

// The same suite runs against source by default and against the built package
// when DSH_PRESET_PERMISSIONS_BUILT=1 is set after `pnpm run build`.
const plugin = await import(new URL(
  process.env.DSH_PRESET_PERMISSIONS_BUILT === '1' ? '../lib/index.js' : '../src/index.ts',
  import.meta.url,
).href) as PluginModule

interface Harness {
  ctx: Context
  agents: Map<SessionId, Agent>
  boundaries: Map<SessionId, { openTurnStartSeq: number | null; lastTurn: number }>
  session(meta?: SessionHeaderMeta): Promise<{ session: Session; data: SessionData }>
  scope(key?: object): Scope
  mount(config: PresetConfig, key?: object): Promise<{ key: object; scope: Scope }>
  live(session: Session, parentKey: object, options?: { rebindable?: boolean }): { agent: Agent; key: object; binding?: ReturnType<typeof bindScopeParent> }
  created(agent: Agent, key: object, source?: SessionStartSource): Promise<void>
  selected(session: Session): void
}

const contexts: Context[] = []
const scopes: Scope[] = []

afterEach(async () => {
  for (const scope of scopes.splice(0).reverse()) await scope.dispose()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

let sessionCounter = 0

async function harness(): Promise<Harness> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SessionStore)
  await ctx.plugin(ApprovalService, { policy: 'ask' })
  const agents = new Map<SessionId, Agent>()
  const boundaries = new Map<SessionId, { openTurnStartSeq: number | null; lastTurn: number }>()
  ctx.provide('shell', { sandboxMode: 'workspace-write' } as never)
  ctx.provide('agents', {
    list: () => [...agents.values()],
    get: (id: SessionId) => agents.get(id),
    turnBoundaryOf: (session: Session) => boundaries.get(session.id) ?? { openTurnStartSeq: null, lastTurn: 0 },
  } as never)
  await ctx.plugin(PermissionPresetService)

  // The real AgentPresetRegistry re-emits this session event; mounting the
  // registry itself would drag in the Loader, so tests mirror that one hop.
  ctx.on('session/event', (session, event) => {
    if (event.type === 'agent-preset/selected') ctx.emit('agent-preset/selected', session.id, event.data.agentPreset)
  })

  const scope = (key: object = {}): Scope => {
    const created = createScope(ctx, key)
    scopes.push(created)
    return created
  }

  const session: Harness['session'] = async (meta) => {
    const id = brandString<SessionId>(`test-session-${++sessionCounter}`)
    const data = await ctx.sessionData.create(buildSessionHeader(id, meta))
    const live = ctx.sessions.prepare(data, { mode: 'create' })
    ctx.effect(function* () {
      yield ctx.sessions.enter(live)
      ctx.sessions.announce(live)
    }, `test-session-${sessionCounter}`)
    return { session: live, data }
  }

  const mount: Harness['mount'] = async (config, key = {}) => {
    const presetScope = scope(key)
    await presetScope.ctx.plugin(plugin, config)
    return { key, scope: presetScope }
  }

  const live: Harness['live'] = (session, parentKey, options = {}) => {
    const key = {}
    const agentScope = options.rebindable === true
      ? scope(key)
      : (() => {
        const created = createScope(ctx, key, { parent: parentKey })
        scopes.push(created)
        return created
      })()
    const binding = options.rebindable === true ? bindScopeParent(key, parentKey) : undefined
    const agent = { id: session.id, session, ctx: agentScope.ctx } as unknown as Agent
    agents.set(session.id, agent)
    return { agent, key, ...binding === undefined ? {} : { binding } }
  }

  const created: Harness['created'] = async (agent, key, source = 'startup') => {
    await ctx.serial(scopeTarget(agent, key), 'agent/created', { agent, source })
  }

  const selected: Harness['selected'] = (session) => {
    session.append('agent-preset/selected', { agentPreset: 'test-preset' })
  }

  return { ctx, agents, boundaries, session, scope, mount, live, created, selected }
}

function eventTypes(session: Session): string[] {
  return session.snapshotEvents().map(event => event.type)
}

describe('preset permission defaults', () => {
  it('pins the host default before creation listeners run', async () => {
    const h = await harness()
    const { session } = await h.session()
    const presetKey = {}
    h.scope(presetKey)
    const { agent, key } = h.live(session, presetKey)
    await h.created(agent, key)

    assert.equal(h.ctx.permissionPresets.current(session), 'workspace-write')
    assert.equal(h.ctx.approval.overrideOf(session), 'ask')
  })

  it('applies a permission preset to a fresh top-level session', async () => {
    const h = await harness()
    const preset = await h.mount({ permissionPreset: 'danger-full-access' })
    const { session } = await h.session()
    const { agent, key } = h.live(session, preset.key)
    await h.created(agent, key)

    assert.equal(h.ctx.permissionPresets.current(session), 'danger-full-access')
    assert.equal(h.ctx.approval.overrideOf(session), 'never')
    assert.deepEqual(eventTypes(session).slice(-3), ['permission/preset', 'sandbox/mode', 'approval/policy'])
  })

  it('applies an explicit approval policy without a permission preset', async () => {
    const h = await harness()
    const preset = await h.mount({ approvalPolicy: 'never' })
    const { session } = await h.session()
    const { agent, key } = h.live(session, preset.key)
    await h.created(agent, key)

    assert.equal(h.ctx.permissionPresets.current(session), 'custom')
    assert.equal(h.ctx.approval.overrideOf(session), 'never')
  })

  it('keeps the host default preset when only a matching approval policy is set', async () => {
    const h = await harness()
    const preset = await h.mount({ approvalPolicy: 'ask' })
    const { session } = await h.session()
    const { agent, key } = h.live(session, preset.key)
    await h.created(agent, key)

    assert.equal(h.ctx.permissionPresets.current(session), 'workspace-write')
    assert.equal(h.ctx.approval.overrideOf(session), 'ask')
  })

  it('keeps the named preset when the approval policy agrees with it', async () => {
    const h = await harness()
    const preset = await h.mount({ permissionPreset: 'danger-full-access', approvalPolicy: 'never' })
    const { session } = await h.session()
    const { agent, key } = h.live(session, preset.key)
    await h.created(agent, key)

    assert.equal(h.ctx.permissionPresets.current(session), 'danger-full-access')
    assert.equal(h.ctx.approval.overrideOf(session), 'never')
    assert.equal(eventTypes(session).filter(type => type === 'approval/policy').length, 2)
  })

  it('lets an explicit approval policy override a conflicting preset approval', async () => {
    const h = await harness()
    const preset = await h.mount({ permissionPreset: 'danger-full-access', approvalPolicy: 'ask' })
    const { session } = await h.session()
    const { agent, key } = h.live(session, preset.key)
    await h.created(agent, key)

    assert.equal(h.ctx.permissionPresets.current(session), 'custom')
    assert.equal(h.ctx.approval.overrideOf(session), 'ask')
    assert.equal(eventTypes(session).filter(type => type === 'approval/policy').length, 3)
  })

  it('isolates one preset from its sibling scopes', async () => {
    const h = await harness()
    const first = await h.mount({ permissionPreset: 'danger-full-access' })
    const second = await h.mount({ approvalPolicy: 'never' })

    const firstSession = (await h.session()).session
    const firstAgent = h.live(firstSession, first.key)
    await h.created(firstAgent.agent, firstAgent.key)

    const secondSession = (await h.session()).session
    const secondAgent = h.live(secondSession, second.key)
    await h.created(secondAgent.agent, secondAgent.key)

    assert.equal(h.ctx.permissionPresets.current(firstSession), 'danger-full-access')
    assert.equal(h.ctx.permissionPresets.current(secondSession), 'custom')
  })
})

describe('sessions that keep their own policy', () => {
  it('does not override a resumed session', async () => {
    const h = await harness()
    const preset = await h.mount({ permissionPreset: 'danger-full-access' })
    const { session } = await h.session()
    const { agent, key } = h.live(session, preset.key)
    await h.created(agent, key, 'resume')

    assert.equal(h.ctx.permissionPresets.current(session), 'workspace-write')
    assert.equal(h.ctx.approval.overrideOf(session), 'ask')
  })

  it('does not override a subagent session', async () => {
    const h = await harness()
    const preset = await h.mount({ permissionPreset: 'danger-full-access' })
    const { session } = await h.session({ origin: 'subagent' })
    const { agent, key } = h.live(session, preset.key)
    await h.created(agent, key)

    assert.equal(h.ctx.permissionPresets.current(session), 'workspace-write')
    assert.equal(h.ctx.approval.overrideOf(session), 'ask')
  })

  it('does not override a side-conversation session', async () => {
    const h = await harness()
    const preset = await h.mount({ permissionPreset: 'danger-full-access' })
    const { session } = await h.session({ origin: 'side' })
    const { agent, key } = h.live(session, preset.key)
    await h.created(agent, key)

    assert.equal(h.ctx.permissionPresets.current(session), 'workspace-write')
    assert.equal(h.ctx.approval.overrideOf(session), 'ask')
  })

  it('does not override a forked session', async () => {
    const h = await harness()
    const preset = await h.mount({ permissionPreset: 'danger-full-access' })
    const source = await h.session()
    source.session.append('permission/preset', { preset: 'workspace-write' })
    const childData = await source.data.fork(brandString<SessionId>(`fork-${++sessionCounter}`), {
      at: SessionSeq(0),
    })
    const child = h.ctx.sessions.prepare(childData, { mode: 'create' })
    h.ctx.effect(function* () {
      yield h.ctx.sessions.enter(child)
      h.ctx.sessions.announce(child)
    }, 'test-fork')
    const { agent, key } = h.live(child, preset.key)
    await h.created(agent, key)

    assert.equal(h.ctx.permissionPresets.current(child), 'workspace-write')
    assert.equal(h.ctx.approval.overrideOf(child), 'ask')
  })
})

describe('auto review as a preset default', () => {
  it('activates before the integration registers auto', async () => {
    const h = await harness()
    const preset = await h.mount({ permissionPreset: 'auto' })
    assert.notEqual(preset, undefined)
  })

  it('applies auto once the integration is live', async () => {
    const h = await harness()
    const preset = await h.mount({ permissionPreset: 'auto' })
    const { session } = await h.session()
    const { agent, key } = h.live(session, preset.key)
    const stop = h.ctx.permissionPresets.registerAuto(() => {})
    let current: string
    let approval: string | undefined
    try {
      await h.created(agent, key)
      current = h.ctx.permissionPresets.current(session)
      approval = h.ctx.approval.overrideOf(session)
    } finally {
      await stop()
    }

    assert.equal(current!, 'auto')
    assert.equal(approval, 'ask')
  })

  it('keeps the auto identity under an explicit never approval', async () => {
    const h = await harness()
    const preset = await h.mount({ permissionPreset: 'auto', approvalPolicy: 'never' })
    const { session } = await h.session()
    const { agent, key } = h.live(session, preset.key)
    const stop = h.ctx.permissionPresets.registerAuto(() => {})
    let current: string
    let approval: string | undefined
    try {
      await h.created(agent, key)
      current = h.ctx.permissionPresets.current(session)
      approval = h.ctx.approval.overrideOf(session)
    } finally {
      await stop()
    }

    assert.equal(current!, 'auto')
    assert.equal(approval, 'never')
  })

  it('fails creation when auto is configured without a live integration', async () => {
    const h = await harness()
    const preset = await h.mount({ permissionPreset: 'auto' })
    const { session } = await h.session()
    const { agent, key } = h.live(session, preset.key)

    await assert.rejects(async () => { await h.created(agent, key) }, /experimental-auto-review/)
  })
})

describe('blank preset switches', () => {
  it('applies the new preset defaults after the selection commit', async () => {
    const h = await harness()
    const sourceKey = {}
    h.scope(sourceKey)
    const target = await h.mount({ permissionPreset: 'danger-full-access', approvalPolicy: 'never' })
    const { session } = await h.session()
    const { agent, key, binding } = h.live(session, sourceKey, { rebindable: true })
    await h.created(agent, key)
    binding!.rebind(target.key)
    h.selected(session)
    await Promise.resolve()

    assert.equal(h.ctx.permissionPresets.current(session), 'danger-full-access')
    assert.equal(h.ctx.approval.overrideOf(session), 'never')
  })

  it('drops a pending switch when the session moves to another preset first', async () => {
    const h = await harness()
    const sourceKey = {}
    h.scope(sourceKey)
    const target = await h.mount({ permissionPreset: 'danger-full-access' })
    const otherKey = {}
    h.scope(otherKey)
    const { session } = await h.session()
    const { agent, key, binding } = h.live(session, sourceKey, { rebindable: true })
    await h.created(agent, key)
    binding!.rebind(target.key)
    h.selected(session)
    binding!.rebind(otherKey)
    await Promise.resolve()

    assert.equal(h.ctx.permissionPresets.current(session), 'workspace-write')
    assert.equal(h.ctx.approval.overrideOf(session), 'ask')
  })

  it('does not apply to a session whose first turn already started', async () => {
    const h = await harness()
    const sourceKey = {}
    h.scope(sourceKey)
    const target = await h.mount({ permissionPreset: 'danger-full-access' })
    const { session } = await h.session()
    const { agent, key, binding } = h.live(session, sourceKey, { rebindable: true })
    await h.created(agent, key)
    binding!.rebind(target.key)
    h.boundaries.set(session.id, { openTurnStartSeq: null, lastTurn: 1 })
    h.selected(session)
    await Promise.resolve()

    assert.equal(h.ctx.permissionPresets.current(session), 'workspace-write')
    assert.equal(h.ctx.approval.overrideOf(session), 'ask')
  })

  it('does not apply to a subagent session', async () => {
    const h = await harness()
    const sourceKey = {}
    h.scope(sourceKey)
    const target = await h.mount({ permissionPreset: 'danger-full-access' })
    const { session } = await h.session({ origin: 'subagent' })
    const { agent, key, binding } = h.live(session, sourceKey, { rebindable: true })
    await h.created(agent, key)
    binding!.rebind(target.key)
    h.selected(session)
    await Promise.resolve()

    assert.equal(h.ctx.permissionPresets.current(session), 'workspace-write')
    assert.equal(h.ctx.approval.overrideOf(session), 'ask')
  })

})

describe('configuration validation', () => {
  it('rejects an empty config', async () => {
    const h = await harness()
    await assert.rejects(async () => { await h.mount({}) }, /set approvalPolicy and\/or permissionPreset/)
  })

  it('rejects an unknown permission preset', async () => {
    const h = await harness()
    await assert.rejects(async () => { await h.mount({ permissionPreset: 'does-not-exist' }) }, /unknown permission preset/)
  })

  it('rejects custom as derived state', async () => {
    const h = await harness()
    await assert.rejects(async () => { await h.mount({ permissionPreset: 'custom' }) }, /derived state/)
  })

  it('rejects a blank permission preset', async () => {
    const h = await harness()
    await assert.rejects(async () => { await h.mount({ permissionPreset: '   ' }) }, /must not be blank/)
  })

  it('rejects mounting in the host composition', async () => {
    const h = await harness()
    await assert.rejects(
      async () => { await h.ctx.plugin(plugin, { approvalPolicy: 'never' }) },
      /inside an agent preset/,
    )
  })

  it('rejects a Host mount before validating its empty config', async () => {
    const h = await harness()
    await assert.rejects(
      async () => { await h.ctx.plugin(plugin, {}) },
      /inside an agent preset/,
    )
  })
})
