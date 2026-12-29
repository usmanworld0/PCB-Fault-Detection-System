const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

// Exercise the project's TypeScript with Node's test runner and no extra packages.
function loadTs(relativePath, overrides = {}, cache = new Map()) {
  const filename = path.resolve(__dirname, "..", relativePath);
  if (cache.has(filename)) return cache.get(filename).exports;
  const module = new Module(filename);
  cache.set(filename, module);
  module.filename = filename;
  module.paths = Module._nodeModulePaths(path.dirname(filename));
  const nativeRequire = Module.createRequire(filename);
  module.require = (name) => {
    if (Object.hasOwn(overrides, name)) return overrides[name];
    const target = name.startsWith("@/")
      ? path.resolve(__dirname, "../src", name.slice(2))
      : name.startsWith(".") ? path.resolve(path.dirname(filename), name) : null;
    if (target && fs.existsSync(`${target}.ts`)) {
      return loadTs(path.relative(path.resolve(__dirname, ".."), `${target}.ts`), overrides, cache);
    }
    return nativeRequire(name);
  };
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  });
  module._compile(outputText, filename);
  return module.exports;
}

module.exports = { loadTs };
