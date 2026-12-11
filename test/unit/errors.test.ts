import { describe, expect, it } from 'vitest';
import { FirebirdError, gdsCode, isError, type StatusItem, warningsOf } from '../../src/errors.ts';
import { readResponse, readStatusVector, STATUS_OK } from '../../src/wire/ops/response.ts';
import {
  isc_arg_end,
  isc_arg_gds,
  isc_arg_interpreted,
  isc_arg_number,
  isc_arg_sql_state,
  isc_arg_string,
  isc_arg_warning,
  Op,
} from '../../src/wire/protocol.ts';
import { XdrReader } from '../../src/wire/xdr-reader.ts';
import { XdrWriter } from '../../src/wire/xdr-writer.ts';

const code = (symbol: string) => {
  const c = gdsCode(symbol);
  if (c === undefined) throw new Error(symbol);
  return c;
};

/** Statusvektor so kodieren, wie der Server ihn sendet. */
function encode(items: StatusItem[]): Buffer {
  const w = new XdrWriter();
  for (const i of items) {
    w.int32(i.type);
    if (typeof i.value === 'string') w.string(i.value);
    else w.int32(i.value);
  }
  return w.int32(isc_arg_end).toBuffer();
}

describe('readStatusVector', () => {
  it('liefert für Erfolg den geteilten leeren Vektor', () => {
    const r = new XdrReader(encode([{ type: isc_arg_gds, value: 0 }]));
    expect(readStatusVector(r)).toBe(STATUS_OK);
    expect(r.remaining).toBe(0);
  });

  it('liest Codes, Zeichenketten, Zahlen, SQLSTATE und Warnungen', () => {
    const items: StatusItem[] = [
      { type: isc_arg_gds, value: code('io_error') },
      { type: isc_arg_string, value: 'open' },
      { type: isc_arg_string, value: '/data/x.fdb' },
      { type: isc_arg_gds, value: code('io_open_err') },
      { type: isc_arg_number, value: -2 },
      { type: isc_arg_sql_state, value: '08001' },
      { type: isc_arg_warning, value: code('dsql_dialect_warning_expr') },
      { type: isc_arg_string, value: 'expr' },
    ];
    const r = new XdrReader(encode(items));
    expect(readStatusVector(r)).toEqual(items);
  });

  it('liest op_response vollständig', () => {
    const w = new XdrWriter().int32(Op.dummy).int32(Op.response).int32(7).int64(5n).opaque(Buffer.from('ab'));
    const buf = Buffer.concat([w.toBuffer(), encode([{ type: isc_arg_gds, value: 0 }])]);
    const res = readResponse(new XdrReader(buf));
    expect(res).toEqual({ object: 7, blobId: 5n, data: Buffer.from('ab'), status: [] });
  });
});

describe('FirebirdError', () => {
  it('setzt Meldungen wie fb_interpret zusammen', () => {
    const e = new FirebirdError([
      { type: isc_arg_gds, value: code('io_error') },
      { type: isc_arg_string, value: 'open' },
      { type: isc_arg_string, value: '/data/x.fdb' },
      { type: isc_arg_gds, value: code('io_open_err') },
      { type: isc_arg_interpreted, value: 'No such file or directory' },
    ]);
    expect(e.message).toBe(
      'I/O error during "open" operation for file "/data/x.fdb"\nError while trying to open file\nNo such file or directory',
    );
    expect(e.gdscode).toBe(335544344);
    expect(e.symbol).toBe('io_error');
    expect(e.gdscodes).toEqual([code('io_error'), code('io_open_err')]);
    expect(e.args).toEqual(['open', '/data/x.fdb']);
    expect(e.sqlCode).toBe(-902);
  });

  it('nimmt SQLSTATE aus dem Vektor, sonst aus der Tabelle (allgemeine Zustände nachrangig)', () => {
    expect(new FirebirdError([{ type: isc_arg_gds, value: code('login') }]).sqlState).toBe('28000');
    expect(
      new FirebirdError([
        { type: isc_arg_gds, value: code('login') },
        { type: isc_arg_sql_state, value: '08004' },
      ]).sqlState,
    ).toBe('08004');
    // arith_except ist 22000 (allgemein), ein späterer genauerer Zustand gewinnt
    expect(
      new FirebirdError([
        { type: isc_arg_gds, value: code('arith_except') },
        { type: isc_arg_gds, value: code('string_truncation') },
      ]).sqlState,
    ).toBe('22001');
  });

  it('nimmt SQLCODE nach isc_sqlerr', () => {
    const e = new FirebirdError([
      { type: isc_arg_gds, value: code('sqlerr') },
      { type: isc_arg_number, value: -104 },
      { type: isc_arg_gds, value: code('dsql_token_unk_err') },
    ]);
    expect(e.sqlCode).toBe(-104);
  });

  it('meldet unbekannte Codes und trennt Warnungen ab', () => {
    const e = new FirebirdError([
      { type: isc_arg_gds, value: 335599999 },
      { type: isc_arg_warning, value: code('dsql_dialect_warning_expr') },
      { type: isc_arg_string, value: 'x' },
    ]);
    expect(e.message).toBe('unknown ISC error 335599999');
    expect(e.warnings).toHaveLength(1);
    expect(e.sqlState).toBe('HY000');
    expect(e.sqlCode).toBe(-999);
  });

  it('erkennt Erfolg mit Warnungen', () => {
    const status: StatusItem[] = [
      { type: isc_arg_gds, value: 0 },
      { type: isc_arg_warning, value: code('dsql_dialect_warning_expr') },
      { type: isc_arg_string, value: 'x' },
    ];
    expect(isError(status)).toBe(false);
    expect(isError(STATUS_OK as StatusItem[])).toBe(false);
    expect(warningsOf(status)).toHaveLength(1);
    expect(isError([{ type: isc_arg_gds, value: code('login') }])).toBe(true);
  });
});
