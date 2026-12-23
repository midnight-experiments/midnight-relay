// A midnight-js `PublicDataProvider` that reads UmbraDB in place of the Midnight indexer. It runs in a browser page and
// in Node: it sends HTTP requests with `fetch` and uses no other platform API.

export { MESSAGE_PREFIX, UmbraDBProviderError, UmbraDBRouteError } from "./errors.ts";
export { getAllContractEvents } from "./events.ts";
export { HEIGHT_LIMIT, INDEX_LIMIT, maxIdAt, packPosition, type Position, unpackPosition } from "./positions.ts";
export { type UmbraDBProviderConfig, type UmbraDBPublicDataProvider, umbradbPublicDataProvider } from "./provider.ts";
export type { Fetch } from "./routes.ts";
