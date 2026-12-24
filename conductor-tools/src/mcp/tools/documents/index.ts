import type { Config } from '../../config.js'
import * as read from './read.js'
import * as scaffold from './scaffold.js'
import * as write from './write.js'
import * as edit from './edit.js'
import * as del from './delete.js'
import * as rename from './rename.js'
import * as versions from './versions.js'

type Handler = (params: Record<string, unknown>, config: Config) => Promise<Record<string, unknown>>

/** Document tool definitions, in the order they are listed to MCP clients. Add a tool by adding its module here. */
export const DOCUMENT_TOOLS = [read.definition, scaffold.definition, write.definition, edit.definition, del.definition, rename.definition, versions.listDefinition, versions.readDefinition, versions.compareDefinition, versions.restoreDefinition, versions.nameDefinition]

export const DOCUMENT_HANDLERS: Record<string, Handler> = {
  [read.definition.name]: read.handler,
  [scaffold.definition.name]: scaffold.handler,
  [write.definition.name]: write.handler,
  [edit.definition.name]: edit.handler,
  [del.definition.name]: del.handler,
  [rename.definition.name]: rename.handler,
  [versions.listDefinition.name]: versions.listHandler,
  [versions.readDefinition.name]: versions.readHandler,
  [versions.compareDefinition.name]: versions.compareHandler,
  [versions.restoreDefinition.name]: versions.restoreHandler,
  [versions.nameDefinition.name]: versions.nameHandler,
}

/** The handler for a document tool name, or undefined. Own keys only, so `constructor`/`toString` are not tools. */
export function findDocumentHandler(name: string): Handler | undefined {
  return Object.prototype.hasOwnProperty.call(DOCUMENT_HANDLERS, name) ? DOCUMENT_HANDLERS[name] : undefined
}
