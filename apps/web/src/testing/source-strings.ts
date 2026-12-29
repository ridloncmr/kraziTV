import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/**
 * Every piece of text written in one source file, named by its path under
 * `src/`, leaving out comments and imported paths. Reading the source finds a
 * forbidden word in a sentence no test happens to show.
 */
export function sourceStrings(srcPath: string): string[] {
  const path = join(import.meta.dirname, "..", srcPath);
  const strings: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node) ||
      ts.isJsxText(node)
    )
      strings.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(
    ts.createSourceFile(
      path,
      readFileSync(path, "utf8"),
      ts.ScriptTarget.Latest,
    ),
  );
  return strings;
}
