// Der eigene Treiber. Stand M1: nur B1 (Verbindung aufbauen + trennen). Weitere Szenarien folgen mit den
// Meilensteinen (HANDOVER.md). Verbindung unverschlüsselt wie das .NET-Gegenstück in B1–B7.

import { connect, VERSION } from '../../../src/index.ts';
import { checksumOf } from '../checksum.ts';
import { type Mode, param, type ScenarioId, server } from '../config.ts';
import type { Driver, ScenarioImpl, WireInfo } from './types.ts';

function options() {
  return {
    host: server.host,
    port: server.port,
    database: server.database,
    user: server.user,
    password: server.password,
    charset: server.charset,
  };
}

/**
 * Verbindungsdaten ohne SQL (kommt mit M2): Version über isc_info_firebird_version, Verschlüsselung über
 * fb_info_wire_crypt (Name des Crypt-Plugins, leer = unverschlüsselt). Kompression fordert der Treiber nie an.
 */
async function wire(): Promise<WireInfo> {
  const att = await connect(options());
  try {
    const versions = await att.serverVersions();
    const plugin = (await att.databaseInfo([FB_INFO_WIRE_CRYPT])).get(FB_INFO_WIRE_CRYPT)?.toString('utf8') || null;
    const engine = /V(\d+\.\d+\.\d+)/.exec(versions[0] ?? '')?.[1] ?? null;
    return { encrypted: plugin ? 'TRUE' : 'FALSE', plugin, compressed: 'FALSE', engine };
  } finally {
    await att.detach();
  }
}

/** src/include/firebird/impl/inf_pub.h: fb_info_wire_crypt */
const FB_INFO_WIRE_CRYPT = 140;

export const driver: Driver = {
  name: 'fastfirebird',
  version: VERSION,
  modes: { B1: ['connect'] },
  create(id: ScenarioId, _mode: Mode): ScenarioImpl | { unsupported: string } {
    if (id !== 'B1') return { unsupported: 'folgt mit späteren Meilensteinen (Stand M1)' };
    const n = param('B1', 'connects');
    return {
      setup: wire,
      async run() {
        let ok = 0;
        for (let i = 0; i < n; i++) {
          const att = await connect(options());
          await att.detach();
          ok++;
        }
        return checksumOf(ok);
      },
      async teardown() {},
    };
  },
};
