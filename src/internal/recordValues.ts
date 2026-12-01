/**
 * Object.keys/Object.values always expose string keys, even when a Record is
 * keyed by a generic string | number | symbol type. Reflect.ownKeys plus the
 * enumerability filter is the enumerable-key equivalent that also keeps real
 * Symbol keys, which Object.values silently drops.
 */
export function recordValues<V>(record: Record<PropertyKey, V>): V[] {
    return Reflect.ownKeys(record)
        .filter((key) => Reflect.getOwnPropertyDescriptor(record, key)?.enumerable === true)
        .map((key) => record[key]);
}
