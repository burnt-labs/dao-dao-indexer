import { describe, expect, it, vi } from 'vitest'

import { recoverContractState } from './contract-state-recovery'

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
      []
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
      []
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
    // The second page can continue from the first page's transformations.
    expect(transformEvents).toHaveBeenNthCalledWith(2, expect.anything(), [
      { name: 't1' },
    ])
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
