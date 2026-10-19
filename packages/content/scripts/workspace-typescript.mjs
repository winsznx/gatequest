import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/**
 * Lets plain `node` import the workspace packages. They export TypeScript source and import their
 * own files without extensions (moduleResolution "bundler" in tsconfig.base.json). Node's built-in
 * type stripping is not enough: @gatequest/tapeout uses constructor parameter properties, which
 * need a transform, so .ts files go through the workspace's own TypeScript compiler.
 */
export function registerWorkspaceTypeScript() {
  registerHooks({ resolve, load });
}

function resolve(specifier, context, nextResolve) {
  try {
    return nextResolve(specifier, context);
  } catch (error) {
    if (!isExtensionlessSibling(specifier, context, error)) throw error;
    return nextResolve(`${specifier}.ts`, context);
  }
}

function load(url, context, nextLoad) {
  if (!url.startsWith("file:") || !url.endsWith(".ts")) {
    return nextLoad(url, context);
  }
  const fileName = fileURLToPath(url);
  const { outputText } = ts.transpileModule(readFileSync(fileName, "utf8"), {
    fileName,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  });
  return { format: "module", source: outputText, shortCircuit: true };
}

function isExtensionlessSibling(specifier, context, error) {
  return (
    error?.code === "ERR_MODULE_NOT_FOUND" &&
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    context.parentURL?.endsWith(".ts") === true
  );
}
