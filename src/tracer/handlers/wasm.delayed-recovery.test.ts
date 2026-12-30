import { toBech32 } from '@cosmjs/encoding'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Block, Contract } from '@/db'
import {
  ContractStateRecoveryQueue,
  WasmCodeTrackersQueue,
} from '@/queues/queues'
import { Config, WasmExportData } from '@/types'
import { AutoCosmWasmClient } from '@/utils'

import { scheduleDelayedContractStateRecoveries, wasm } from './wasm'

const integrationTests =
  process.env.INTEGRATION_TESTS === 'true' ||
  process.env.INTEGRATION_TESTS === '1'

describe('scheduleDelayedContractStateRecoveries', () => {
  it('schedules delayed recovery for each newly detected contract', async () => {
    const addDelayed = vi.fn().mockResolvedValue(undefined)

    await scheduleDelayedContractStateRecoveries(
      [
        { address: 'juno1contract', blockHeight: '123' },
        { address: 'juno1other', blockHeight: '124' },
      ],
      addDelayed
    )

    expect(addDelayed).toHaveBeenCalledTimes(2)
    expect(addDelayed).toHaveBeenNthCalledWith(1, {
      address: 'juno1contract',
      detectedBlockHeight: '123',
    })
    expect(addDelayed).toHaveBeenNthCalledWith(2, {
      address: 'juno1other',
      detectedBlockHeight: '124',
    })
  })
})

describe('wasm handler contract state recovery', () => {
  const HEIGHT = '500'

  const addressAt = (index: number) => {
    const bytes = new Uint8Array(32)
    new DataView(bytes.buffer).setUint32(0, index)
    return toBech32('juno', bytes)
  }

  const contractEvent = (address: string): WasmExportData => ({
    type: 'contract',
    data: {
      address,
      codeId: 2,
      admin: 'juno1admin',
      creator: 'juno1creator',
      label: 'label',
      blockHeight: HEIGHT,
      blockTimeUnixMs: '500000',
    },
  })

  const known = Array.from({ length: 3331 }, (_, index) => addressAt(index))
  const added = addressAt(known.length)
  // An upgrade rewrites every known contract while a new one is instantiated.
  const upgradeBatch = [...known, added].map(contractEvent)

  const makeHandler = () =>
    wasm({
      chainId: 'test-1',
      config: { bech32Prefix: 'juno' } as Config,
      sendWebhooks: false,
      autoCosmWasmClient: {
        chainId: 'test-1',
      } as unknown as AutoCosmWasmClient,
    })

  const existingContract = (address: string, firstSeenAt: string | null) =>
    ({ address, instantiatedAtBlockHeight: firstSeenAt } as Contract)

  const spyOnQueues = () => {
    vi.spyOn(WasmCodeTrackersQueue, 'add').mockResolvedValue(undefined as any)
    return vi
      .spyOn(ContractStateRecoveryQueue, 'addDelayed')
      .mockResolvedValue(undefined as any)
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('with a mocked database', () => {
    const spyOnDb = () => ({
      findAll: vi.spyOn(Contract, 'findAll'),
      bulkCreate: vi.spyOn(Contract, 'bulkCreate').mockResolvedValue([]),
    })

    beforeEach(() => {
      vi.spyOn(Block, 'createMany').mockResolvedValue([] as any)
    })

    it('queues only the new contract in a batch with 3,331 known contracts', async () => {
      const addDelayed = spyOnQueues()
      const { findAll, bulkCreate } = spyOnDb()
      findAll.mockResolvedValue(
        known.map((address) => existingContract(address, '100'))
      )

      await (
        await makeHandler()
      ).process!(upgradeBatch)

      expect(addDelayed).toHaveBeenCalledTimes(1)
      expect(addDelayed).toHaveBeenCalledWith({
        address: added,
        detectedBlockHeight: HEIGHT,
      })
      // The lookup runs before the save, and every contract is still saved.
      expect(findAll.mock.invocationCallOrder[0]).toBeLessThan(
        bulkCreate.mock.invocationCallOrder[0]
      )
      expect(bulkCreate.mock.calls[0][0]).toHaveLength(upgradeBatch.length)
    })

    it('treats a contract first saved in the same block as new', async () => {
      const addDelayed = spyOnQueues()
      const { findAll } = spyOnDb()
      findAll.mockResolvedValue([
        existingContract(known[0], '100'),
        existingContract(known[1], null),
        existingContract(added, HEIGHT),
      ])

      await (
        await makeHandler()
      ).process!([known[0], known[1], added].map(contractEvent))

      expect(addDelayed.mock.calls.map(([{ address }]) => address)).toEqual([
        added,
      ])
    })

    it('fails the export without saving or queueing if the lookup fails, then succeeds on retry', async () => {
      const addDelayed = spyOnQueues()
      const { findAll, bulkCreate } = spyOnDb()
      findAll.mockRejectedValueOnce(new Error('database down'))
      const handler = await makeHandler()

      await expect(handler.process!([contractEvent(added)])).rejects.toThrow(
        'database down'
      )
      expect(addDelayed).not.toHaveBeenCalled()
      expect(bulkCreate).not.toHaveBeenCalled()

      findAll.mockResolvedValue([])
      await handler.process!([contractEvent(added)])

      expect(addDelayed).toHaveBeenCalledTimes(1)
      expect(bulkCreate).toHaveBeenCalledTimes(1)
    })
  })

  describe.runIf(integrationTests)('with a real database', () => {
    it('queues only the new contract and updates the known ones', async () => {
      await Contract.bulkCreate(
        known.map((address) => ({
          address,
          codeId: 1,
          admin: 'juno1oldadmin',
          label: 'old label',
          instantiatedAtBlockHeight: '100',
        }))
      )
      const addDelayed = spyOnQueues()

      await (
        await makeHandler()
      ).process!(upgradeBatch)

      expect(addDelayed.mock.calls).toEqual([
        [{ address: added, detectedBlockHeight: HEIGHT }],
      ])
      expect(
        await Contract.count({
          where: { codeId: 2, admin: 'juno1admin', label: 'label' },
        })
      ).toBe(upgradeBatch.length)
    })
  })
})
