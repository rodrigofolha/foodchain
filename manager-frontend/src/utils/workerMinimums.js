// The minimum reputation and the minimum number of deliveries an establishment asks of the
// workers of an order (prepareOrder). Both are public with the order, so the dApp offers only a
// few presets, the same for every establishment: a value chosen by one establishment alone would
// tell which establishment accepted the order.
//
// minReputation is the average rating times 10, as GlobalReputation.requireQualified reads it
// (40 = 4.0 stars); minOrders is the number of concluded deliveries.
export const WORKER_MINIMUM_PRESETS = Object.freeze([
  Object.freeze({ key: 'any', label: 'Any worker', minReputation: 0, minOrders: 0 }),
  Object.freeze({ key: 'rated', label: 'Rated 3.5 stars or more, with 5 deliveries or more', minReputation: 35, minOrders: 5 }),
  Object.freeze({ key: 'experienced', label: 'Rated 4.5 stars or more, with 20 deliveries or more', minReputation: 45, minOrders: 20 }),
]);

/** The preset with this key; the first one (no minimum) for any other key. */
export function presetByKey(key) {
  for (var i = 0; i < WORKER_MINIMUM_PRESETS.length; i++) {
    if (WORKER_MINIMUM_PRESETS[i].key === key) return WORKER_MINIMUM_PRESETS[i];
  }
  return WORKER_MINIMUM_PRESETS[0];
}

/** True when the two values are those of a preset. */
export function isPreset(minReputation, minOrders) {
  return WORKER_MINIMUM_PRESETS.some(function (preset) {
    return preset.minReputation === Number(minReputation) && preset.minOrders === Number(minOrders);
  });
}
