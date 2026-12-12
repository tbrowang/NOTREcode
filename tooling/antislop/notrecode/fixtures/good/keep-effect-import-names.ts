import { Array, Record, Schema } from 'effect'

export type Counts = Record<string, number>

export const first = (values: ReadonlyArray<number>) => Array.head(values)

export const isList = (input: unknown) => globalThis.Array.isArray(input)

export const label = (count: number) => Schema.String.make(globalThis.String(count))
