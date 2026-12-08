import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const impl = require("./impl/index.min.cjs");
const { createLegacyGlob } = require("./legacy.js");
const legacy = createLegacyGlob(impl);

// Named exports match official glob 14 so ESM callers such as
// @rollup/plugin-commonjs (`import { glob } from "glob"; glob.sync(...)`)
// keep working. The function is the legacy adapter, so `.sync` is present.
export const glob = legacy.glob;
export const sync = legacy.sync;
export const globSync = legacy.globSync;
export const hasMagic = legacy.hasMagic;
export const Glob = legacy.Glob;
export const Ignore = legacy.Ignore;
export const escape = legacy.escape;
export const unescape = legacy.unescape;
export const stream = legacy.stream;
export const streamSync = legacy.streamSync;
export const iterate = legacy.iterate;
export const iterateSync = legacy.iterateSync;
export const globStream = legacy.globStream;
export const globStreamSync = legacy.globStreamSync;
export const globIterate = legacy.globIterate;
export const globIterateSync = legacy.globIterateSync;
export default legacy;
