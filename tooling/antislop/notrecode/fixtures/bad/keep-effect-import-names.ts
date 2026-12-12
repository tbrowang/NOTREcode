import { Array as Arr, Schema } from 'effect'
import * as Arr2 from 'effect/Array'

export const first = (values: ReadonlyArray<number>) => Arr.head(values)

export const isEmpty = Arr2.isEmpty([])

export const isList = (input: unknown) => Array.isArray(input)

export const label = (count: number) => Schema.String.make(String(count))
