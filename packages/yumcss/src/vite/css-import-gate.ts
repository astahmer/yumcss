/**
 * Decides from the text alone whether a module can import a CSS carrier.
 *
 * Parsing a file and turning its tree into objects costs far more than reading
 * its text, and most modules of an application never import `css`. The answer
 * may be a false "yes" (a comment that quotes the import), never a false "no":
 * a skipped file ships no styles.
 */
import { REACT_STRICT_DOM_SOURCE } from "./css-react-strict-dom.ts";

/**
 * An import source spelled with an escape (`"./c\x73s"`) does not show its name
 * in the text. The comment branch covers `from /* note *\/ "./c\x73s"`.
 */
const ESCAPED_IMPORT_SOURCE = /\b(?:from|import)\s*(?:\/[*/]|"[^"\n]*\\|'[^'\n]*\\)/u;

const escapeRegExp = (value: string): string => value.replace(/[\\^$.*+?()[\]{}|/]/gu, "\\$&");

/** The quoted specifiers `cssSourceMatches` accepts for one name: `"css"`, `"./css"`, `"./css.generated.ts"`. */
const specifierPattern = (matcher: string): RegExp =>
	new RegExp(`["'/]${escapeRegExp(matcher)}(?:\\.generated)?(?:\\.[jt]sx?)?["']`, "u");

export const createCssImportGate = (
	matchers: readonly (string | RegExp)[],
): ((code: string) => boolean) => {
	const names: { readonly text: string; readonly specifier: RegExp }[] = [];
	for (const matcher of matchers) {
		// A pattern may accept any source, so only the parsed imports can answer.
		if (typeof matcher !== "string" || matcher === "") return () => true;
		names.push({ text: matcher, specifier: specifierPattern(matcher) });
	}
	return (code) =>
		names.some(({ text, specifier }) => code.includes(text) && specifier.test(code)) ||
		code.includes(REACT_STRICT_DOM_SOURCE) ||
		(code.includes("\\") && ESCAPED_IMPORT_SOURCE.test(code));
};
