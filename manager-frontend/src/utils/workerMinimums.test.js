import { WORKER_MINIMUM_PRESETS, presetByKey, isPreset } from './workerMinimums';

describe('the worker minimums', () => {
  it('are a few presets, fixed in the dApp, the first without any minimum', () => {
    expect(WORKER_MINIMUM_PRESETS.map((p) => [p.key, p.minReputation, p.minOrders])).toEqual([
      ['any', 0, 0], ['rated', 35, 5], ['experienced', 45, 20],
    ]);
    expect(Object.isFrozen(WORKER_MINIMUM_PRESETS)).toBe(true);
    expect(Object.isFrozen(WORKER_MINIMUM_PRESETS[1])).toBe(true);
  });

  it('give the preset of a key, and no minimum for any other key', () => {
    expect(presetByKey('rated')).toMatchObject({ minReputation: 35, minOrders: 5 });
    expect(presetByKey('mine')).toMatchObject({ minReputation: 0, minOrders: 0 });
    expect(presetByKey(undefined).key).toBe('any');
  });

  it('tell a preset from a value of its own', () => {
    expect(isPreset(45, 20)).toBe(true);
    expect(isPreset('35', '5')).toBe(true);
    expect(isPreset(40, 10)).toBe(false);
  });
});
