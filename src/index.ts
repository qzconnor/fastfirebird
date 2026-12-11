// fastfirebird: Firebird-Client für Node.js über das Wire-Protokoll (ohne fbclient, ohne native Addons).

export { Attachment, type ConnectOptions, type CreateDatabaseOptions, connect, createDatabase, VERSION } from './api/attachment.ts';
export { FirebirdError, gdsCode, ProtocolError, type StatusItem } from './errors.ts';
export { ConnectionError } from './wire/socket.ts';
