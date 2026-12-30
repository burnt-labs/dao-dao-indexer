import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  Contract,
  State,
  WasmCodeKey,
  WasmStateEvent,
  WasmStateEventTransformation,
} from '@/db'
import { dbKeyForKeys } from '@/utils'

import {
  defaultGetLatestEvents,
  recoverContractState,
} from './contract-state-recovery'
import { WasmCodeService } from './wasm-codes'

const integrationTests =
  process.env.INTEGRATION_TESTS === 'true' ||
  process.env.INTEGRATION_TESTS === '1'

const makeFetchPage = (value: string, key = [1]) =>
  vi.fn().mockResolvedValueOnce({
    models: [{ key: Uint8Array.from(key), value: Buffer.from(value) }],
    nextKey: undefined,
  })

describe('recoverContractState', () => {
  it('converts live state pages into wasm state events and transforms them', async () => {
    const fetchPage = vi.fn().mockResolvedValueOnce({
      models: [
        {
          key: Uint8Array.from([1, 2]),
          value: Buffer.from(JSON.stringify({ count: 1 })),
        },
      ],
      nextKey: undefined,
    })
    const saveEvents = vi.fn(async (events) => events)
    const transformEvents = vi.fn(async () => [{ id: 1 }])

    const result = await recoverContractState({
      address: 'juno1contract',
      codeId: 7,
      blockHeight: '123',
      blockTimeUnixMs: '456000',
      pageLimit: 1000,
      fetchPage,
      getLatestEvent: vi.fn().mockResolvedValue(null),
      ensureContract: vi.fn(),
      saveEvents,
      transformEvents: transformEvents as any,
      updateState: vi.fn(),
    })

    expect(saveEvents).toHaveBeenCalledWith([
      {
        type: 'state',
        codeId: 7,
        contractAddress: 'juno1contract',
        blockHeight: '123',
        blockTimeUnixMs: '456000',
        blockTimestamp: new Date(456000),
        key: '1,2',
        value: '{"count":1}',
        valueJson: { count: 1 },
        delete: false,
      },
    ])
    expect(transformEvents).toHaveBeenCalledWith(
      [
        {
          type: 'state',
          codeId: 7,
          contractAddress: 'juno1contract',
          blockHeight: '123',
          blockTimeUnixMs: '456000',
          blockTimestamp: new Date(456000),
          key: '1,2',
          value: '{"count":1}',
          valueJson: { count: 1 },
          delete: false,
        },
      ],
      { continueBlock: true }
    )
    expect(result).toEqual({
      count: 1,
      events: 1,
      transformations: 1,
    })
  })

  it('preserves invalid UTF-8 raw values as base64', async () => {
    const fetchPage = vi.fn().mockResolvedValueOnce({
      models: [{ key: Uint8Array.from([1]), value: Uint8Array.from([0xff]) }],
      nextKey: undefined,
    })
    const saveEvents = vi.fn(async (events) => events)

    await recoverContractState({
      address: 'juno1contract',
      codeId: 7,
      blockHeight: '123',
      blockTimeUnixMs: '456000',
      pageLimit: 1000,
      fetchPage,
      getLatestEvent: vi.fn().mockResolvedValue(null),
      ensureContract: vi.fn(),
      saveEvents,
      transformEvents: vi.fn(async () => []) as any,
      updateState: vi.fn(),
    })

    expect(saveEvents).toHaveBeenCalledWith([
      expect.objectContaining({
        key: '1',
        value: '/w==',
        valueJson: null,
      }),
    ])
  })

  it('saves recovered key with no prior event', async () => {
    const saveEvents = vi.fn(async (events) => events)
    const transformEvents = vi.fn(async () => [])

    const result = await recoverContractState({
      address: 'juno1contract',
      codeId: 7,
      blockHeight: '123',
      blockTimeUnixMs: '456000',
      pageLimit: 1000,
      fetchPage: makeFetchPage('new'),
      getLatestEvent: vi.fn().mockResolvedValue(null),
      ensureContract: vi.fn(),
      saveEvents,
      transformEvents: transformEvents as any,
      updateState: vi.fn(),
    })

    expect(saveEvents).toHaveBeenCalledWith([
      expect.objectContaining({ key: '1', value: 'new' }),
    ])
    expect(transformEvents).toHaveBeenCalledWith(
      [expect.objectContaining({ key: '1', value: 'new' })],
      { continueBlock: true }
    )
    expect(result).toMatchObject({ count: 1, events: 1 })
  })

  it('skips recovered key whose latest event has the same value and is not deleted', async () => {
    const saveEvents = vi.fn(async (events) => events)
    const transformEvents = vi.fn(async () => [])

    const result = await recoverContractState({
      address: 'juno1contract',
      codeId: 7,
      blockHeight: '123',
      blockTimeUnixMs: '456000',
      pageLimit: 1000,
      fetchPage: makeFetchPage('{"count":1}'),
      getLatestEvent: vi.fn().mockResolvedValue({
        value: '{"count":1}',
        valueJson: { count: 1 },
        delete: false,
      }),
      ensureContract: vi.fn(),
      saveEvents,
      transformEvents: transformEvents as any,
      updateState: vi.fn(),
    })

    expect(saveEvents).not.toHaveBeenCalled()
    expect(transformEvents).not.toHaveBeenCalled()
    expect(result).toEqual({ count: 1, events: 0, transformations: 0 })
  })

  it('skips recovered key whose stored valueJson has jsonb key order', async () => {
    const saveEvents = vi.fn(async (events) => events)

    const result = await recoverContractState({
      address: 'xion1account',
      codeId: 1,
      blockHeight: '123',
      blockTimeUnixMs: '456000',
      pageLimit: 1000,
      fetchPage: makeFetchPage('{"contract":"account","version":"0.1.0"}'),
      getLatestEvent: vi.fn().mockResolvedValue({
        value: '{"contract":"account","version":"0.1.0"}',
        // jsonb returns shorter keys first.
        valueJson: { version: '0.1.0', contract: 'account' },
        delete: false,
      }),
      ensureContract: vi.fn(),
      saveEvents,
      transformEvents: vi.fn(async () => []) as any,
      updateState: vi.fn(),
    })

    expect(saveEvents).not.toHaveBeenCalled()
    expect(result).toEqual({ count: 1, events: 0, transformations: 0 })
  })

  it('saves recovered key whose latest event has a different value', async () => {
    const saveEvents = vi.fn(async (events) => events)
    const transformEvents = vi.fn(async () => [])

    await recoverContractState({
      address: 'juno1contract',
      codeId: 7,
      blockHeight: '123',
      blockTimeUnixMs: '456000',
      pageLimit: 1000,
      fetchPage: makeFetchPage('new'),
      getLatestEvent: vi.fn().mockResolvedValue({
        value: 'old',
        valueJson: null,
        delete: false,
      }),
      ensureContract: vi.fn(),
      saveEvents,
      transformEvents: transformEvents as any,
      updateState: vi.fn(),
    })

    expect(saveEvents).toHaveBeenCalledWith([
      expect.objectContaining({ key: '1', value: 'new' }),
    ])
    expect(transformEvents).toHaveBeenCalled()
  })

  it('saves recovered key whose latest event is a delete', async () => {
    const saveEvents = vi.fn(async (events) => events)

    await recoverContractState({
      address: 'juno1contract',
      codeId: 7,
      blockHeight: '123',
      blockTimeUnixMs: '456000',
      pageLimit: 1000,
      fetchPage: makeFetchPage('new'),
      getLatestEvent: vi.fn().mockResolvedValue({
        value: '',
        valueJson: null,
        delete: true,
      }),
      ensureContract: vi.fn(),
      saveEvents,
      transformEvents: vi.fn(async () => []) as any,
      updateState: vi.fn(),
    })

    expect(saveEvents).toHaveBeenCalledWith([
      expect.objectContaining({ key: '1', value: 'new' }),
    ])
  })

  it('saves and transforms each page before fetching the next one', async () => {
    const steps: string[] = []
    const fetchPage = vi
      .fn()
      .mockImplementationOnce(async () => {
        steps.push('fetch 1')
        return {
          models: [{ key: Uint8Array.from([1]), value: Buffer.from('a') }],
          nextKey: Uint8Array.from([9]),
        }
      })
      .mockImplementationOnce(async () => {
        steps.push('fetch 2')
        return {
          models: [{ key: Uint8Array.from([2]), value: Buffer.from('b') }],
          nextKey: new Uint8Array(),
        }
      })
    const saveEvents = vi.fn(async (events) => {
      steps.push(`save ${events.map(({ key }: any) => key)}`)
      return events
    })
    const transformEvents = vi.fn(async (events) => {
      steps.push(`transform ${events.map(({ key }: any) => key)}`)
      return [{ name: `t${events[0].key}` }]
    })
    const ensureContract = vi.fn()

    const result = await recoverContractState({
      address: 'juno1contract',
      codeId: 7,
      blockHeight: '123',
      blockTimeUnixMs: '456000',
      pageLimit: 1000,
      fetchPage,
      getLatestEvent: vi.fn().mockResolvedValue(null),
      ensureContract,
      saveEvents,
      transformEvents: transformEvents as any,
      updateState: vi.fn(),
    })

    expect(steps).toEqual([
      'fetch 1',
      'save 1',
      'transform 1',
      'fetch 2',
      'save 2',
      'transform 2',
    ])
    expect(fetchPage).toHaveBeenNthCalledWith(2, {
      address: 'juno1contract',
      pageLimit: 1000,
      nextKey: Uint8Array.from([9]),
    })
    expect(saveEvents).toHaveBeenNthCalledWith(1, [
      expect.objectContaining({ key: '1', value: 'a' }),
    ])
    expect(saveEvents).toHaveBeenNthCalledWith(2, [
      expect.objectContaining({ key: '2', value: 'b' }),
    ])
    expect(ensureContract).toHaveBeenCalledTimes(1)
    expect(transformEvents).toHaveBeenNthCalledWith(2, expect.anything(), {
      continueBlock: true,
    })
    expect(result).toEqual({ count: 2, events: 2, transformations: 2 })
  })

  it('never holds more than one page of a large contract', async () => {
    const pageSize = 100
    const pages = 200
    let page = 0
    const saveEvents = vi.fn(async (events) => events)

    const result = await recoverContractState({
      address: 'juno1contract',
      codeId: 7,
      blockHeight: '123',
      blockTimeUnixMs: '456000',
      pageLimit: pageSize,
      fetchPage: async () => {
        page++
        return {
          models: Array.from({ length: pageSize }, (_, i) => ({
            key: Uint8Array.from([page, i]),
            value: Buffer.from('1'),
          })),
          nextKey: page < pages ? Uint8Array.from([page]) : undefined,
        }
      },
      getLatestEvent: vi.fn().mockResolvedValue(null),
      ensureContract: vi.fn(),
      saveEvents,
      transformEvents: vi.fn(async () => []) as any,
      updateState: vi.fn(),
    })

    expect(saveEvents).toHaveBeenCalledTimes(pages)
    expect(
      Math.max(...saveEvents.mock.calls.map(([events]) => events.length))
    ).toBe(pageSize)
    expect(result.count).toBe(pageSize * pages)
  })

  it('keeps fetching when the server returns smaller pages than requested', async () => {
    const page = (first: number, length: number, nextKey?: number[]) => ({
      models: Array.from({ length }, (_, i) => ({
        key: Uint8Array.from([first, i]),
        value: Buffer.from('1'),
      })),
      nextKey: nextKey && Uint8Array.from(nextKey),
    })
    // 1,000 requested, at most 100 returned, one page empty.
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce(page(1, 100, [2]))
      .mockResolvedValueOnce(page(2, 0, [3]))
      .mockResolvedValueOnce(page(3, 100, [4]))
      .mockResolvedValueOnce(page(4, 37))

    const result = await recoverContractState({
      address: 'juno1contract',
      codeId: 7,
      blockHeight: '123',
      blockTimeUnixMs: '456000',
      pageLimit: 1000,
      fetchPage,
      getLatestEvent: vi.fn().mockResolvedValue(null),
      ensureContract: vi.fn(),
      saveEvents: vi.fn(async (events) => events),
      transformEvents: vi.fn(async () => []) as any,
      updateState: vi.fn(),
    })

    expect(fetchPage).toHaveBeenCalledTimes(4)
    expect(result.count).toBe(237)
  })
})

describe.runIf(integrationTests)('recoverContractState (database)', () => {
  const CODE_ID = 9

  // `proposalHookCallers` collects the keys of the `phc` map into one list.
  const page = (caller: string, nextKey?: number[]) => ({
    models: [
      {
        key: Uint8Array.from(
          dbKeyForKeys('phc', caller).split(',').map(Number)
        ),
        value: Buffer.from('{}'),
      },
    ],
    nextKey: nextKey && Uint8Array.from(nextKey),
  })

  const recover = (fetchPage: any) =>
    recoverContractState({
      address: 'juno1delegation',
      codeId: CODE_ID,
      blockHeight: '123',
      blockTimeUnixMs: '456000',
      pageLimit: 1000,
      fetchPage,
    })

  const savedLists = async () =>
    (
      await WasmStateEventTransformation.findAll({
        where: { name: 'proposalHookCallers' },
      })
    ).map(({ blockHeight, value }) => ({ blockHeight, value }))

  beforeEach(async () => {
    await State.createSingletonIfMissing()
    await WasmCodeKey.createFromKeyAndIds('dao-vote-delegation', CODE_ID)
    await WasmCodeService.instance.reloadWasmCodeIdsFromDB()
  })

  it('builds one list from keys on several pages', async () => {
    await recover(
      vi
        .fn()
        .mockResolvedValueOnce(page('a', [1]))
        .mockResolvedValueOnce(page('b', [2]))
        .mockResolvedValueOnce(page('c'))
    )

    expect(await savedLists()).toEqual([
      { blockHeight: '123', value: ['a', 'b', 'c'] },
    ])
  })

  it('keeps the saved part of a list when a retry runs in the same block', async () => {
    await expect(
      recover(
        vi
          .fn()
          .mockResolvedValueOnce(page('a', [1]))
          .mockRejectedValueOnce(new Error('rpc down'))
      )
    ).rejects.toThrow('rpc down')

    await recover(
      vi
        .fn()
        .mockResolvedValueOnce(page('a', [1]))
        .mockResolvedValueOnce(page('b'))
    )

    expect(await savedLists()).toEqual([
      { blockHeight: '123', value: ['a', 'b'] },
    ])
  })

  describe('with stored history', () => {
    const address = 'juno1history'
    const VERSIONS = 50

    // `value` of the newest event per key; every key has older versions.
    const store = async (newest: Record<string, string | null>) => {
      await Contract.create({ address, codeId: CODE_ID })
      await WasmStateEvent.bulkCreate(
        Object.entries(newest).flatMap(([key, value]) =>
          Array.from({ length: VERSIONS }, (_, index) => {
            const last = index === VERSIONS - 1
            const stored = last ? value : 'live'
            return {
              contractAddress: address,
              key,
              blockHeight: index + 1,
              blockTimeUnixMs: index + 1,
              blockTimestamp: new Date(index + 1),
              value: stored ?? '',
              valueJson: null,
              delete: stored === null,
            }
          })
        )
      )
    }

    // 1: unchanged, 2: deleted last, 3: changed last, 10: sorts between 1 and 2.
    const newest = { '1': 'live', '2': null, '3': 'other', '10': 'live' }

    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('loads only the newest event of each key, deletes included', async () => {
      await store(newest)
      const findAll = vi.spyOn(WasmStateEvent, 'findAll')

      const latest = await defaultGetLatestEvents(
        ['1', '2', '3', '10', '99'].map(
          (key) => ({ contractAddress: address, key } as any)
        )
      )

      expect(
        Object.fromEntries(
          [...latest].map(([key, event]) => [
            key,
            { value: event.value, delete: event.delete },
          ])
        )
      ).toEqual({
        [`${address}:1`]: { value: 'live', delete: false },
        [`${address}:2`]: { value: '', delete: true },
        [`${address}:3`]: { value: 'other', delete: false },
        [`${address}:10`]: { value: 'live', delete: false },
      })
      expect(await findAll.mock.results[0].value).toHaveLength(4)
    })

    it('saves only keys whose newest event is a delete or another value', async () => {
      await store(newest)

      const result = await recoverContractState({
        address,
        codeId: CODE_ID,
        blockHeight: '123',
        blockTimeUnixMs: '456000',
        pageLimit: 1000,
        fetchPage: async () => ({
          models: [1, 2, 3, 10].map((key) => ({
            key: Uint8Array.from([key]),
            value: Buffer.from('live'),
          })),
        }),
      })

      expect(result).toMatchObject({ count: 4, events: 2 })
      const saved = await WasmStateEvent.findAll({
        where: { contractAddress: address, blockHeight: '123' },
      })
      expect(saved.map(({ key }) => key).sort()).toEqual(['2', '3'])
    })
  })
})
