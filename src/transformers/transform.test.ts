import { Op } from 'sequelize'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { State, WasmStateEventTransformation } from '@/db'
import { WasmCodeService } from '@/services/wasm-codes'
import { ParsedWasmStateEvent } from '@/types'
import { dbKeyForKeys } from '@/utils'

import { transformParsedStateEvents } from './transform'

const CODE_ID = 9

// `proposalHookCallers` collects the keys of the `phc` map into one list.
const hookCallerEvent = (caller: string): ParsedWasmStateEvent => ({
  type: 'state',
  codeId: CODE_ID,
  contractAddress: 'juno1delegation',
  blockHeight: '123',
  blockTimeUnixMs: '456000',
  blockTimestamp: new Date(456000),
  key: dbKeyForKeys('phc', caller),
  value: '{}',
  valueJson: {},
  delete: false,
})

describe('transformParsedStateEvents', () => {
  beforeEach(() => {
    vi.spyOn(State, 'getSingleton').mockResolvedValue(null)
    vi.spyOn(
      WasmCodeService.instance,
      'findWasmCodeIdsByKeys'
    ).mockImplementation((...keys) =>
      keys.includes('dao-vote-delegation') ? [CODE_ID] : []
    )
    vi.spyOn(WasmStateEventTransformation, 'bulkCreate').mockImplementation(
      async (records) => records as any
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['continues a list saved for the same block', true, ['a', 'b']],
    ['starts from earlier blocks by default', false, ['b']],
  ])('%s', async (_, continueBlock, expected) => {
    // The stored list is from the event's own block.
    vi.spyOn(WasmStateEventTransformation, 'findOne').mockImplementation(
      async (options: any) =>
        Op.lte in options.where.blockHeight ? ({ value: ['a'] } as any) : null
    )

    expect(
      await transformParsedStateEvents([hookCallerEvent('b')], {
        continueBlock,
      })
    ).toMatchObject([{ name: 'proposalHookCallers', value: expected }])
  })
})
