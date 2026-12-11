// Benutzername so aufbereiten, wie Server und fbclient ihn für die Anmeldung verwenden
// (src/common/utils.cpp: fb_utils::dpbItemUpper, sqlSymbolChar).
//
// - "Name" (doppelte Anführungszeichen): Anführungszeichen entfernen, "" wird zu ", Schreibweise bleibt.
// - 'Name' (einfache Anführungszeichen): wie oben, danach Großbuchstaben, sofern nur SQL-Symbolzeichen vorkommen.
// - ohne Anführungszeichen: Großbuchstaben, sofern nur SQL-Symbolzeichen vorkommen, sonst unverändert.

/** A-Z, a-z, _, $ und (nicht an erster Stelle) Ziffern; nur ASCII (utils.cpp: sqlSymbolChar). */
function isSymbolChar(c: string, first: boolean): boolean {
  const code = c.charCodeAt(0);
  if (code >= 0x80) return false;
  if (code >= 48 && code <= 57) return !first;
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || c === '_' || c === '$';
}

export class LoginNameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LoginNameError';
  }
}

export function normalizeLogin(name: string): string {
  if (name.length && (name[0] === '"' || name[0] === "'")) {
    const quote = name[0];
    let ascii = true;
    let out = '';
    for (let i = 1; i < name.length; i++) {
      if (name[i] === quote) {
        if (++i >= name.length) return ascii && quote === "'" ? out.toUpperCase() : out;
        if (name[i] !== quote) throw new LoginNameError(`Benutzername: unerwartetes Zeichen nach Anführungszeichen: ${name.slice(i)}`);
      } else if (!isSymbolChar(name[i], i === 1)) {
        ascii = false;
      }
      out += name[i];
    }
    throw new LoginNameError(`Benutzername: schließendes ${quote} fehlt`);
  }
  for (let i = 0; i < name.length; i++) {
    if (!isSymbolChar(name[i], i === 0)) return name;
  }
  return name.toUpperCase();
}
