// Statement-Cache je Verbindung: vorbereitete Anweisungen für query() und openCursor(), LRU nach SQL-Text.
//
// Standardmäßig aus (Größe 0). Eine vorbereitete Anweisung hält in Firebird Existenzsperren auf die benutzten
// Tabellen (Statement.cpp: MET_post_existence). DROP TABLE scheitert deshalb auf derselben Verbindung mit
// "object in use" (dfw.epp, delete_relation: rel_use_count) und wartet auf anderen Verbindungen auf die exklusive
// Sperre (LCK_convert mit der Wartezeit der Transaktion). Vor DDL auf derselben Verbindung leert der Treiber den
// Cache selbst; für DDL über andere Verbindungen gibt es Attachment.clearStatementCache().

interface Cacheable {
  readonly sql: string;
  readonly closed: boolean;
}

export class StatementCache<S extends Cacheable = Cacheable> {
  readonly capacity: number;
  /** Einfügereihenfolge der Map = LRU-Reihenfolge (älteste zuerst). */
  private readonly entries = new Map<string, S>();

  constructor(capacity: number) {
    this.capacity = Math.max(0, Math.floor(capacity));
  }

  get size(): number {
    return this.entries.size;
  }

  /** SQL-Texte in LRU-Reihenfolge (älteste zuerst). */
  keys(): string[] {
    return [...this.entries.keys()];
  }

  /** Anweisung zum SQL-Text entnehmen; sie gehört dem Aufrufer, bis er sie mit put() zurückgibt. */
  take(sql: string): S | undefined {
    const statement = this.entries.get(sql);
    if (statement === undefined) return undefined;
    this.entries.delete(sql);
    return statement.closed ? undefined : statement;
  }

  /**
   * Anweisung zurückgeben. Liefert die Anweisung, die der Aufrufer schließen muss: die verdrängte älteste, die
   * übergebene selbst (Cache aus oder schon eine Anweisung zum selben Text) oder undefined.
   */
  put(statement: S): S | undefined {
    if (statement.closed) return undefined;
    if (this.capacity === 0 || this.entries.has(statement.sql)) return statement;
    this.entries.set(statement.sql, statement);
    if (this.entries.size <= this.capacity) return undefined;
    const [oldest, evicted] = this.entries.entries().next().value as [string, S];
    this.entries.delete(oldest);
    return evicted;
  }

  /** Alle Anweisungen entnehmen (zum Schließen). */
  drain(): S[] {
    const all = [...this.entries.values()];
    this.entries.clear();
    return all;
  }
}
