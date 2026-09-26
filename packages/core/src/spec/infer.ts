import type { Datum, FieldType } from '../types';
import {
  inferFieldType as inferFieldTypeCanonical,
  inferFieldTypes as inferFieldTypesCanonical,
  inferValueType as inferValueTypeCanonical,
} from '../util/infer';

/** Infer the channel type of a single value. */
export function inferValueType(value: unknown): FieldType | undefined {
  return inferValueTypeCanonical(value);
}

/**
 * Infer the type of a field across a dataset by sampling non-null values.
 * Falls back to 'nominal' when ambiguous.
 */
export function inferFieldType(data: Datum[], field: string, sample = 50): FieldType {
  return inferFieldTypeCanonical(data, field, sample);
}

/** Infer types for every field present in the first rows of the dataset. */
export function inferFieldTypes(data: Datum[]): Record<string, FieldType> {
  return inferFieldTypesCanonical(data);
}
