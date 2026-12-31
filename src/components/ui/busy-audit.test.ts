import { globSync, readFileSync } from "node:fs";

import ts from "typescript";
import { expect, it } from "vitest";

/** Every `<Button>` whose label turns into "…ing…" while it works, without `busy` to show the spinner. */
function withoutBusy(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText() === "Button") {
      const working = node.children.some(
        (child) =>
          ts.isJsxExpression(child) &&
          child.expression &&
          ts.isConditionalExpression(child.expression) &&
          ts.isStringLiteral(child.expression.whenTrue) &&
          /ing\b.*…/.test(child.expression.whenTrue.text),
      );
      const busy = node.openingElement.attributes.properties.some((attribute) => ts.isJsxAttribute(attribute) && attribute.name.getText() === "busy");
      if (working && !busy) found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

it("shows a spinner on every button that says it's working (#86)", () => {
  const files = globSync("src/**/*.tsx").filter((file) => !file.includes(".test."));
  expect(files.length).toBeGreaterThan(50);
  expect(files.flatMap(withoutBusy)).toEqual([]);
});
