// We read the imports of a compiled file here.
import { builtinModules } from 'node:module'
import path from 'node:path'

import ts from 'typescript'

const builtins = new Set(builtinModules)

export interface ImportEntry {
  specifier: string
  /** The file a relative import points at. */
  target: string | null
  /** The npm package a bare import names. */
  dependency: string | null
  isDynamic: boolean
  literalStart: number
  literalEnd: number
  /** Where the whole `import()` call starts and ends. Only a dynamic import has one. */
  call: { start: number; end: number } | null
}

export interface ParsedModule {
  file: string
  text: string
  imports: ImportEntry[]
  /** True for a file that held only types, which compiles to a bare `export {}`. */
  isEmpty: boolean
}

/** Returns the npm package that an import specifier names, or null for a Node.js built-in. */
const getDependencyName = (specifier: string) => {
  if (specifier.startsWith('node:') || builtins.has(specifier)) {
    return null
  }

  const segments = specifier.split('/')

  return specifier.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0]
}

/** Finds every import in a compiled file. `file` is its path from the repository root. */
export const parseModule = (file: string, text: string): ParsedModule => {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
  const imports: ImportEntry[] = []

  const addImport = (literal: ts.StringLiteralLike, dynamicCall?: ts.CallExpression) => {
    const specifier = literal.text
    const isRelative = specifier.startsWith('.')

    imports.push({
      specifier,
      target: isRelative ? path.posix.join(path.posix.dirname(file), specifier) : null,
      dependency: isRelative ? null : getDependencyName(specifier),
      isDynamic: dynamicCall !== undefined,
      literalStart: literal.getStart(source),
      literalEnd: literal.end,
      call: dynamicCall ? { start: dynamicCall.getStart(source), end: dynamicCall.end } : null,
    })
  }

  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      addImport(node.moduleSpecifier)
    }

    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [argument] = node.arguments
      if (node.arguments.length === 1 && ts.isStringLiteralLike(argument)) {
        addImport(argument, node)
      }
    }

    ts.forEachChild(node, visit)
  }
  visit(source)

  const isEmpty = source.statements.every(
    (statement) => ts.isExportDeclaration(statement) && !statement.moduleSpecifier,
  )

  return { file, text, imports, isEmpty }
}
