import { describe, expect, it } from "vitest";
import { scopeSelector, scopeSelectorList, scopeStyles } from "./scopeStyles";

const options = { scope: "page" };

describe("scoping a built-in page's stylesheet (VIEW-74.2)", () => {
  it("makes the page's element its root, and everything else a descendant of it", () => {
    expect(scopeSelector(":root", options)).toBe(".page");
    expect(scopeSelector(':root[data-theme="dark"]', options)).toBe('.page[data-theme="dark"]');
    expect(scopeSelector(':root:not([data-theme="light"]) .card', options)).toBe('.page:not([data-theme="light"]) .card');
    expect(scopeSelector("body", options)).toBe(".page");
    expect(scopeSelector(".toolbar > a", options)).toBe(".page .toolbar > a");
    expect(scopeSelector("*", options)).toBe(".page *");
    // A class that only starts like a root's is an ordinary one.
    expect(scopeSelector(".bodywork", options)).toBe(".page .bodywork");
  });

  it("keeps what belongs on the element that scrolls on it, while the page is there", () => {
    expect(scopeSelector("html", options)).toBe("html:has(.page)");
  });

  it("scopes a rule about the page's own state, kept on an element inside it, as a descendant", () => {
    expect(scopeSelector("[data-bar-hidden] .toolbar", options)).toBe(".page [data-bar-hidden] .toolbar");
  });

  it("scopes each of a list, but not a comma inside brackets", () => {
    expect(scopeSelectorList("a, :is(b, c)", options)).toBe(".page a, .page :is(b, c)");
  });

  it("rewrites only the stylesheets it is told to, and no keyframe's steps", () => {
    const plugin = scopeStyles({ ...options, applies: (file) => file.startsWith("/reviewer/") });
    const rules = (file: string) => {
      const list = [{ selector: "a" }, { selector: "from", parent: { type: "atrule", name: "keyframes" } }];
      plugin.Once({ source: { input: { file } }, walkRules: (visit) => list.forEach(visit) });
      return list.map((rule) => rule.selector);
    };
    expect(rules("/reviewer/ui/styles.css")).toEqual([".page a", "from"]);
    expect(rules("/roadmap/styles.css")).toEqual(["a", "from"]);
  });
});
