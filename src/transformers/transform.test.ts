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
    vi.spyOn(WasmStateEventTransformation, 'findOne').mockResolvedValue(null)
    vi.spyOn(WasmStateEventTransformation, 'bulkCreate').mockImplementation(
      async (records) => records as any
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('continues a list from the previous call for the same block', async () => {
    const first = await transformParsedStateEvents([
      hookCallerEvent('a'),
      hookCallerEvent('b'),
    ])
    const second = await transformParsedStateEvents(
      [hookCallerEvent('c')],
      first
    )

    expect(second).toMatchObject([
      { name: 'proposalHookCallers', value: ['a', 'b', 'c'] },
    ])
  })
})
