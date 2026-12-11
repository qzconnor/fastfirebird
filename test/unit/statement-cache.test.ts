// M3: Statement-Cache je Verbindung (LRU nach SQL-Text), ohne Server.

import { describe, expect, it } from 'vitest';
import { StatementCache } from '../../src/api/statement-cache.ts';

const st = (sql: string, closed = false) => ({ sql, closed });

describe('StatementCache', () => {
  it('Größe 0 bewahrt nichts auf', () => {
    const cache = new StatementCache(0);
    const a = st('A');
    expect(cache.put(a)).toBe(a);
    expect(cache.take('A')).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it('take entnimmt: eine Anweisung ist nie zweimal gleichzeitig vergeben', () => {
    const cache = new StatementCache<ReturnType<typeof st>>(4);
    const a = st('A');
    expect(cache.put(a)).toBeUndefined();
    expect(cache.take('A')).toBe(a);
    expect(cache.take('A')).toBeUndefined();
    expect(cache.put(a)).toBeUndefined();
    expect(cache.take('A')).toBe(a);
  });

  it('verdrängt die am längsten unbenutzte Anweisung', () => {
    const cache = new StatementCache<ReturnType<typeof st>>(2);
    const [a, b, c] = [st('A'), st('B'), st('C')];
    cache.put(a);
    cache.put(b);
    // A benutzen: danach ist B die älteste
    cache.put(cache.take('A') as typeof a);
    expect(cache.put(c)).toBe(b);
    expect(cache.keys()).toEqual(['A', 'C']);
  });

  it('eine zweite Anweisung zum selben SQL-Text wird zurückgegeben (zum Schließen)', () => {
    const cache = new StatementCache<ReturnType<typeof st>>(4);
    const [a1, a2] = [st('A'), st('A')];
    cache.put(a1);
    expect(cache.put(a2)).toBe(a2);
    expect(cache.take('A')).toBe(a1);
  });

  it('geschlossene Anweisungen werden weder vergeben noch aufbewahrt', () => {
    const cache = new StatementCache<ReturnType<typeof st>>(4);
    const a = st('A');
    cache.put(a);
    a.closed = true;
    expect(cache.take('A')).toBeUndefined();
    const b = st('B', true);
    expect(cache.put(b)).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it('drain leert den Cache und liefert alle Anweisungen', () => {
    const cache = new StatementCache<ReturnType<typeof st>>(4);
    const [a, b] = [st('A'), st('B')];
    cache.put(a);
    cache.put(b);
    expect(cache.drain()).toEqual([a, b]);
    expect(cache.size).toBe(0);
    expect(cache.take('A')).toBeUndefined();
  });
});
