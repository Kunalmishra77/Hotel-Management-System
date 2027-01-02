// Script-only: the "server-only" guard package resolves to an empty file outside Next.
const { registerHooks } = require("node:module");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const empty = pathToFileURL(path.join(__dirname, "lib", "next-cache-stub.cjs")).href;
registerHooks({ resolve(s, c, n) { return s === "server-only" ? { url: empty, shortCircuit: true, format: "commonjs" } : n(s, c); } });
