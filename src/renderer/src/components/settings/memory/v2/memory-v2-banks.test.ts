import { describe, expect, it } from 'vitest'
import type { Bot } from '../../../../../../shared/bot-types'
import { makeBot, makeProvider } from './memory-v2-test-fixtures'
import { buildBankEntries, summarizeProjectBanks } from './memory-v2-banks'

function boundBot(id: string, name: string, bankId: string, providerId = 'acme-mem'): Bot {
  return makeBot({
    id,
    name,
    externalMemory: { on: true, providerId, autoInjectMode: 'auto', botConfig: { bank_id: bankId } }
  })
}

describe('V2 project bank grouping', () => {
  it('groups bots sharing a bank id into one bank and reports matching card counts', () => {
    const provider = makeProvider()
    const bots = [
      boundBot('bot-alpha', 'Alpha', 'bank-alpha'),
      boundBot('bot-epsilon', 'Epsilon', 'bank-shared'),
      boundBot('bot-zeta', 'Zeta', 'bank-shared'),
      boundBot('bot-beta', 'Beta', 'bank-beta'),
      boundBot('bot-gamma', 'Gamma', 'bank-gamma')
    ]
    const readiness = new Map([
      ['bot-alpha', true],
      ['bot-epsilon', true],
      ['bot-zeta', true],
      ['bot-beta', true],
      ['bot-gamma', false]
    ])
    const entries = buildBankEntries(
      bots,
      provider,
      ['bot-alpha', 'bot-epsilon', 'bot-zeta'],
      readiness
    )

    const shared = entries.find((entry) => entry.bankId === 'bank-shared')
    expect(shared?.botIds).toEqual(['bot-epsilon', 'bot-zeta'])
    expect(shared?.shared).toBe(true)
    expect(shared?.existing).toBe(true)
    expect(entries.some((entry) => entry.bankId === 'bank-gamma')).toBe(false)
    expect(entries.find((entry) => entry.bankId === 'bank-beta')?.existing).toBe(false)

    const summary = summarizeProjectBanks(entries)
    expect(summary.linkedBankCount).toBe(2)
    expect(summary.linkedBotIds).toEqual(['bot-alpha', 'bot-epsilon', 'bot-zeta'])
    expect(summary.ownerNames).toEqual(['Alpha', 'Epsilon', 'Zeta'])
    expect(summary.unavailableCount).toBe(0)
  })

  it('keeps same bank ids from different providers in separate entries', () => {
    const providerA = makeProvider()
    const providerB = makeProvider({
      descriptor: { ...providerA.descriptor, id: 'other-mem', name: 'Other Memory' }
    })
    const bots = [
      boundBot('bot-a', 'A', 'shared', 'acme-mem'),
      boundBot('bot-b', 'B', 'shared', 'other-mem')
    ]
    const readiness = new Map([
      ['bot-a', true],
      ['bot-b', true]
    ])
    const entriesA = buildBankEntries(bots, providerA, [], readiness)
    const entriesB = buildBankEntries(bots, providerB, [], readiness)

    expect(entriesA).toHaveLength(1)
    expect(entriesA[0]?.key).toBe('acme-mem\u0000shared')
    expect(entriesA[0]?.botIds).toEqual(['bot-a'])
    expect(entriesB).toHaveLength(1)
    expect(entriesB[0]?.key).toBe('other-mem\u0000shared')
    expect(entriesB[0]?.botIds).toEqual(['bot-b'])
    expect(entriesA[0]?.key).not.toBe(entriesB[0]?.key)
  })

  it('retains unavailable existing links without fabricating bank ids', () => {
    const provider = makeProvider()
    const bots = [
      boundBot('bot-off', 'Off', 'bank-off', 'acme-mem'),
      boundBot('bot-other', 'Other', 'bank-other', 'other-mem')
    ]
    bots[0]!.externalMemory = {
      on: false,
      providerId: 'acme-mem',
      botConfig: { bank_id: 'bank-off' }
    }
    const entries = buildBankEntries(
      bots,
      provider,
      ['bot-off', 'bot-other', 'bot-ghost'],
      new Map([['bot-off', false]])
    )

    expect(entries.some((entry) => JSON.stringify(entry).includes('orca::bot::'))).toBe(false)
    const offEntry = entries.find((entry) => entry.botIds.includes('bot-off'))
    expect(offEntry).toMatchObject({
      bankId: 'bank-off',
      existing: true,
      ready: false,
      unavailableIds: ['bot-off']
    })
    const unresolved = entries.filter((entry) => entry.bankId === null)
    expect(unresolved.map((entry) => entry.key).sort()).toEqual([
      'unresolved:bot-ghost',
      'unresolved:bot-other'
    ])
    for (const entry of unresolved) {
      expect(entry.existing).toBe(true)
      expect(entry.selectable).toBe(false)
    }
    const summary = summarizeProjectBanks(entries)
    expect(summary.linkedBankCount).toBe(1)
    expect(summary.unavailableCount).toBe(3)
    expect(summary.ownerNames).toEqual(['Off', 'Other', 'bot-ghost'])
  })

  it('excludes non-ready banks that are not linked to the project', () => {
    const provider = makeProvider()
    const bots = [boundBot('bot-gamma', 'Gamma', 'bank-gamma')]
    const entries = buildBankEntries(bots, provider, [], new Map([['bot-gamma', false]]))
    expect(entries).toHaveLength(0)
  })
})
