/**
 * Object.keys/Object.values always expose string keys, even when a Record is
 * keyed by a generic string | number | symbol type. Reflect.ownKeys plus the
 * enumerability filter is the enumerable-key equivalent that also keeps real
 * Symbol keys, which Object.values silently drops.
 */
export function recordKeys(record: object): PropertyKey[] {
    return Reflect.ownKeys(record).filter((key) => Reflect.getOwnPropertyDescriptor(record, key)?.enumerable === true);
}

export function recordValues<V>(record: Record<PropertyKey, V>): V[] {
    return recordKeys(record).map((key) => record[key]);
}

/** Set an enumerable own property even when the key is "__proto__" (a plain assignment would mutate the prototype). */
export function setRecordValue<V>(record: Record<PropertyKey, V>, key: PropertyKey, value: V): void {
    Reflect.defineProperty(record, key, {value, enumerable: true, configurable: true, writable: true});
}
