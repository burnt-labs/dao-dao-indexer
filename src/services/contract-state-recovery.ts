import { fromUtf8 } from '@cosmjs/encoding'
import { Op, Sequelize } from 'sequelize'

import { Block, Contract, State, WasmStateEvent } from '@/db'
import { transformParsedStateEvents } from '@/transformers'
import { ParsedWasmStateEvent } from '@/types'
import { getContractInfo } from '@/utils'

import { FetchPageArgs, FetchPageResult } from './contract-state-dump'

export type ContractStateRecovery = {
  count: number
  events: number
  transformations: number
}

type LatestStateEvent = Pick<WasmStateEvent, 'value' | 'valueJson' | 'delete'>

type RecoverContractStateDeps = {
  ensureContract?: (args: {
    address: string
    codeId: number
    blockHeight: string
    blockTimeUnixMs: string
  }) => Promise<void>
  getLatestEvent?: (
    event: ParsedWasmStateEvent
  ) => Promise<LatestStateEvent | null>
  getLatestEvents?: (
    events: ParsedWasmStateEvent[]
  ) => Promise<Map<string, LatestStateEvent>>
  saveEvents?: (
    events: ParsedWasmStateEvent[]
  ) => Promise<{ contract?: Contract }[]>
  transformEvents?: typeof transformParsedStateEvents
  updateState?: (args: {
    blockHeight: string
    blockTimeUnixMs: string
  }) => Promise<void>
}

const bytesToUtf8 = (value: Uint8Array): string => {
  try {
    return fromUtf8(value)
  } catch {
    return Buffer.from(value).toString('base64')
  }
}

// Postgres `jsonb` does not keep object key order (it sorts keys by length,
// then bytes), so `valueJson` read back from the DB must be compared without
// regard to key order.
const sortKeys = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sortKeys)
    : value && typeof value === 'object'
    ? Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [
            key,
            sortKeys((value as Record<string, unknown>)[key]),
          ])
      )
    : value

const isJsonEqual = (a: unknown, b: unknown): boolean =>
  JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b))

const isUnchangedLiveState = (
  recoveredEvent: ParsedWasmStateEvent,
  latestEvent: LatestStateEvent
): boolean =>
  !latestEvent.delete &&
  latestEvent.value === recoveredEvent.value &&
  isJsonEqual(latestEvent.valueJson, recoveredEvent.valueJson)

export const recoverContractState = async ({
  address,
  codeId,
  blockHeight,
  blockTimeUnixMs,
  pageLimit,
  fetchPage,
  ensureContract = defaultEnsureContract,
  getLatestEvent = defaultGetLatestEvent,
  getLatestEvents,
  saveEvents = defaultSaveEvents,
  transformEvents = transformParsedStateEvents,
  updateState = defaultUpdateState,
}: {
  address: string
  codeId: number
  blockHeight: string
  blockTimeUnixMs: string
  pageLimit: number
  fetchPage: (args: FetchPageArgs) => Promise<FetchPageResult>
} & RecoverContractStateDeps): Promise<ContractStateRecovery> => {
  const blockTimestamp = new Date(Number(blockTimeUnixMs))
  const result: ContractStateRecovery = {
    count: 0,
    events: 0,
    transformations: 0,
  }
  let contractEnsured = false
  // Transformations of the last page that saved events. Pages are in key order,
  // so a list built from a range of keys can continue on the next page.
  let previousTransformations: Awaited<ReturnType<typeof transformEvents>> = []
  let nextKey: Uint8Array | undefined

  // Finish each page before fetching the next one, so that memory use depends on
  // the page size and not on how much state the contract has.
  do {
    const page = await fetchPage({ address, pageLimit, nextKey })
    // The server may return fewer entries than requested on any page, so only
    // an empty next key marks the last page.
    nextKey = page.nextKey && page.nextKey.length > 0 ? page.nextKey : undefined

    const events = page.models.map(({ key, value }): ParsedWasmStateEvent => {
      const valueString = bytesToUtf8(value)
      let valueJson = null
      try {
        valueJson = JSON.parse(valueString)
      } catch {
        // Leave non-JSON values as null, matching wasm event parsing.
      }

      return {
        type: 'state' as const,
        codeId,
        contractAddress: address,
        blockHeight,
        blockTimeUnixMs,
        blockTimestamp,
        key: Array.from(key).join(','),
        value: valueString,
        valueJson,
        delete: false,
      }
    })
    if (!events.length) {
      continue
    }
    result.count += events.length

    let latestEvents: Map<string, LatestStateEvent> | undefined
    if (getLatestEvents) {
      latestEvents = await getLatestEvents(events)
    } else if (getLatestEvent === defaultGetLatestEvent) {
      latestEvents = await defaultGetLatestEvents(events)
    }

    const eventsToSave: ParsedWasmStateEvent[] = []
    for (const event of events) {
      const latestEvent = latestEvents
        ? latestEvents.get(stateEventKey(event))
        : await getLatestEvent(event)
      if (!latestEvent || !isUnchangedLiveState(event, latestEvent)) {
        eventsToSave.push(event)
      }
    }

    if (!eventsToSave.length) {
      continue
    }

    if (!contractEnsured) {
      await ensureContract({ address, codeId, blockHeight, blockTimeUnixMs })
      contractEnsured = true
    }

    const savedEvents = await saveEvents(eventsToSave)
    const parsedEvents = eventsToSave.filter((event, index) => {
      const savedEvent = savedEvents[index]
      return savedEvent?.contract !== undefined || event.codeId > 0
    })
    previousTransformations = await transformEvents(
      parsedEvents,
      previousTransformations
    )

    // Per page, so the block of the saved events exists even if a later page
    // fails: a retry runs at a newer block and skips what is already saved.
    await updateState({ blockHeight, blockTimeUnixMs })

    result.events += savedEvents.length
    result.transformations += previousTransformations.length
  } while (nextKey)

  return result
}

export const defaultUpdateState = async ({
  blockHeight,
  blockTimeUnixMs,
}: {
  blockHeight: string
  blockTimeUnixMs: string
}) => {
  await Block.createMany([{ height: blockHeight, timeUnixMs: blockTimeUnixMs }])
  await State.updateSingleton({
    lastWasmBlockHeightExported: Sequelize.fn(
      'GREATEST',
      Sequelize.col('lastWasmBlockHeightExported'),
      blockHeight
    ),
    latestBlockHeight: Sequelize.fn(
      'GREATEST',
      Sequelize.col('latestBlockHeight'),
      blockHeight
    ),
    latestBlockTimeUnixMs: Sequelize.fn(
      'GREATEST',
      Sequelize.col('latestBlockTimeUnixMs'),
      blockTimeUnixMs
    ),
  })
}

export const defaultEnsureContract = async ({
  address,
  codeId,
  blockHeight,
  blockTimeUnixMs,
}: {
  address: string
  codeId: number
  blockHeight: string
  blockTimeUnixMs: string
}) => {
  await Contract.bulkCreate(
    [
      {
        address,
        codeId,
        instantiatedAtBlockHeight: blockHeight,
        instantiatedAtBlockTimeUnixMs: blockTimeUnixMs,
        instantiatedAtBlockTimestamp: new Date(Number(blockTimeUnixMs)),
      },
    ],
    {
      updateOnDuplicate: ['codeId'],
      conflictAttributes: ['address'],
    }
  )
}

const stateEventKey = ({
  contractAddress,
  key,
}: Pick<ParsedWasmStateEvent, 'contractAddress' | 'key'>) =>
  `${contractAddress}:${key}`

export const defaultGetLatestEvent = async ({
  contractAddress,
  key,
}: ParsedWasmStateEvent): Promise<LatestStateEvent | null> =>
  await WasmStateEvent.findOne({
    where: {
      contractAddress,
      key,
    },
    order: [['blockHeight', 'DESC']],
    attributes: ['value', 'valueJson', 'delete'],
  })

export const defaultGetLatestEvents = async (
  events: ParsedWasmStateEvent[]
): Promise<Map<string, LatestStateEvent>> => {
  const addresses = [...new Set(events.map((event) => event.contractAddress))]
  const keys = [...new Set(events.map((event) => event.key))]
  const latestEvents = await WasmStateEvent.findAll({
    where: {
      contractAddress: { [Op.in]: addresses },
      key: { [Op.in]: keys },
    },
    order: [['blockHeight', 'DESC']],
    attributes: ['contractAddress', 'key', 'value', 'valueJson', 'delete'],
  })

  const latestEventMap = new Map<string, LatestStateEvent>()
  latestEvents.forEach((event) => {
    const key = stateEventKey(event)
    if (!latestEventMap.has(key)) {
      latestEventMap.set(key, event)
    }
  })

  return latestEventMap
}

export const defaultSaveEvents = async (events: ParsedWasmStateEvent[]) => {
  const savedEvents = await WasmStateEvent.bulkCreate(events, {
    updateOnDuplicate: ['value', 'valueJson', 'delete'],
    conflictAttributes: ['contractAddress', 'key', 'blockHeight'],
  })

  const contracts = await Contract.findAll({
    where: {
      address: [...new Set(events.map((event) => event.contractAddress))],
    },
  })
  const contractMap = Object.fromEntries(
    contracts.map((contract) => [contract.address, contract])
  )

  savedEvents.forEach((event) => {
    event.contract = contractMap[event.contractAddress]
  })

  return savedEvents
}

export const getRecoveryContractInfo = getContractInfo
