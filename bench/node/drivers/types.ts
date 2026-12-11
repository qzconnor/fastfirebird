import type { Checksum } from '../checksum.ts';
import type { Mode, ScenarioId } from '../config.ts';

export interface WireInfo {
  encrypted: string | null;
  plugin: string | null;
  compressed: string | null;
  engine: string | null;
}

/** Ein Szenario eines Treibers. Nur `run` wird gemessen. */
export interface ScenarioImpl {
  setup(): Promise<WireInfo>;
  /** Vor jeder Iteration, nicht gemessen (z. B. Tabelle neu anlegen). */
  before?(): Promise<void>;
  /** Gemessene Arbeit. Liefert die Prüfsumme, sofern sie in der Messung entsteht. */
  run(): Promise<Checksum | undefined>;
  /** Nach jeder Iteration, nicht gemessen (z. B. Prüfabfrage auf dem Server). */
  after?(): Promise<Checksum | undefined>;
  teardown(): Promise<void>;
  /** Hinweis für die Ergebnistabelle (z. B. abweichende Konfiguration). */
  note?: string;
}

export interface Unsupported {
  unsupported: string;
}

export interface Driver {
  name: string;
  version: string;
  /** Unterstützte Modi je Szenario. */
  modes: Partial<Record<ScenarioId, Mode[]>>;
  /** Grund, warum der Treiber auf diesem Host nicht läuft (z. B. natives Addon nicht gebaut). */
  unavailable?(): string | undefined;
  create(id: ScenarioId, mode: Mode): ScenarioImpl | Unsupported;
}

export const WIRE_SQL =
  "SELECT RDB$GET_CONTEXT('SYSTEM','WIRE_ENCRYPTED') AS ENCRYPTED, RDB$GET_CONTEXT('SYSTEM','WIRE_CRYPT_PLUGIN') AS PLUGIN, RDB$GET_CONTEXT('SYSTEM','WIRE_COMPRESSED') AS COMPRESSED, RDB$GET_CONTEXT('SYSTEM','ENGINE_VERSION') AS ENGINE FROM RDB$DATABASE";
