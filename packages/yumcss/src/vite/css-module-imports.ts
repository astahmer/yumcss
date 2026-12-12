import { dirname } from "node:path";
import { NodeKind, VariableDeclarationKindTag } from "../ast-node-kind.ts";
import { toOxcNode } from "../oxc-node.ts";
import { SOURCE_SCANNER_SERVICE } from "../source-scanner.ts";
import { evalLiteral } from "../tw/literal.ts";
import { collectImportBindings } from "./cross-module-consts.ts";
import type { CssSourceScanner } from "./css-extraction-contracts.ts";
import { collectCssModuleConstants, type CssLiteralImports } from "./css-literal-scope.ts";
import { NodeModulePathResolver, NodeModuleSourceReader } from "./module-ports.ts";

// Only self-contained literal initializers cross the module boundary. Never run
// the imported module or recursively chase aliases through a cyclic graph.
const exportedLiterals = (file: string, source: string, scanner: CssSourceScanner) => {
	const { program, errors } = SOURCE_SCANNER_SERVICE.parse({ file, source });
	const values = new Map<string, unknown>();
	if (errors.length > 0) return values;
	const locals = new Map<string, unknown>();
	const exports = new Map<string, string>();
	for (const statement of program.body) {
		const named = statement.type === NodeKind.ExportNamedDeclaration;
		if (named && !statement.source && statement.exportKind !== "type") {
			for (const specifier of statement.specifiers) {
				if (
					specifier.exportKind === "type" ||
					specifier.local.type !== NodeKind.Identifier ||
					specifier.exported.type !== NodeKind.Identifier
				)
					continue;
				exports.set(specifier.exported.name, specifier.local.name);
			}
		}
		const declaration = named ? statement.declaration : statement;
		if (
			declaration?.type !== NodeKind.VariableDeclaration ||
			declaration.kind !== VariableDeclarationKindTag.Const
		)
			continue;
		for (const { id, init } of declaration.declarations) {
			if (id.type !== NodeKind.Identifier || !init) continue;
			const value = evalLiteral(init);
			if (value === undefined) continue;
			locals.set(id.name, value);
			if (named) exports.set(id.name, id.name);
		}
	}
	const root = toOxcNode(program);
	const { moduleConstants } = collectCssModuleConstants(
		root,
		() => undefined,
		scanner.findImports(source, file),
	);
	for (const [name, local] of exports) {
		if (locals.has(local) && moduleConstants.has(local)) values.set(name, locals.get(local));
	}
	return values;
};

export class CssModuleImports {
	private readonly scanner: CssSourceScanner;
	private readonly paths = new NodeModulePathResolver();
	private readonly reader = new NodeModuleSourceReader();
	private readonly cache = new Map<string, { source: string; values: Map<string, unknown> }>();
	private readonly dependencies = new Map<string, Map<string, string>>();

	constructor(scanner: CssSourceScanner) {
		this.scanner = scanner;
	}

	private read(file: string) {
		try {
			return this.reader.read(file);
		} catch {
			return undefined;
		}
	}

	isFresh(id: string) {
		for (const [file, source] of this.dependencies.get(id) ?? []) {
			if (this.read(file) !== source) return false;
		}
		return true;
	}

	invalidate(id: string) {
		this.dependencies.delete(id);
		this.cache.delete(id);
	}

	// Transform can run before or after extraction. Only the sheet scan owns
	// the dependency snapshot used to decide whether cached CSS is still fresh.
	bindings(track: boolean): CssLiteralImports {
		return (id, program) => {
			const dependencies = new Map<string, string>();
			if (track) this.dependencies.set(id, dependencies);
			const bindings = new Map<string, () => unknown>();
			for (const { source, localName, importedName } of collectImportBindings(program)) {
				if (!source.startsWith(".")) continue;
				bindings.set(localName, () => {
					const file = this.paths.resolve(source, dirname(id));
					if (!file) return undefined;
					const text = dependencies.get(file) ?? this.read(file);
					if (text === undefined) return undefined;
					dependencies.set(file, text);
					let entry = this.cache.get(file);
					if (entry?.source !== text) {
						entry = { source: text, values: exportedLiterals(file, text, this.scanner) };
						this.cache.set(file, entry);
					}
					const value = entry.values.get(importedName);
					bindings.set(localName, () => value);
					return value;
				});
			}
			return bindings;
		};
	}
}
