"use strict";

const impl = require("./impl/index.min.cjs");
const { createLegacyGlob } = require("./legacy");

module.exports = createLegacyGlob(impl);
