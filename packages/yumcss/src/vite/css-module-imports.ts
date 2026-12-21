import { dirname } from "node:path";
import { NodeKind, VariableDeclarationKindTag } from "../ast-node-kind.ts";
import { toOxcNode } from "../oxc-node.ts";
import { SOURCE_SCANNER_SERVICE } from "../source-scanner.ts";
import { collectImportBindings } from "./cross-module-consts.ts";
import type { CssSourceScanner } from "./css-extraction-contracts.ts";
import { collectCssModuleConstants, type CssLiteralImports } from "./css-literal-scope.ts";
import { NodeModulePathResolver, NodeModuleSourceReader } from "./module-ports.ts";

interface CssModuleExports {
	/** Literal exported values resolvable inside this module. */
	readonly values: Map<string, unknown>;
	/** Named re-exports pointing at another relative module. */
	readonly reexports: Map<string, { readonly source: string; readonly imported: string }>;
	/** `export * from "./source"` targets, searched after explicit exports. */
	readonly stars: readonly string[];
}

// Only self-contained literal initializers cross the module boundary. Never run
// the imported module; re-export barrels are followed by the resolver with a
// cycle guard and every visited file is tracked as a dependency.
const analyzeExportedLiterals = (
	file: string,
	source: string,
	scanner: CssSourceScanner,
): CssModuleExports => {
	const values = new Map<string, unknown>();
	const reexports = new Map<string, { source: string; imported: string }>();
	const stars: string[] = [];
	const { program, errors } = SOURCE_SCANNER_SERVICE.parse({ file, source });
	if (errors.length > 0) return { values, reexports, stars };
	const exports = new Map<string, string>();
	for (const statement of program.body) {
		if (statement.type === NodeKind.ExportAllDeclaration) {
			if (statement.exportKind !== "type") {
				const exportAllSource = statement.source?.value;
				const exported = (statement as { exported?: unknown }).exported;
				if (typeof exportAllSource === "string" && (exported === null || exported === undefined))
					stars.push(exportAllSource);
			}
			continue;
		}
		const named = statement.type === NodeKind.ExportNamedDeclaration;
		if (named && statement.exportKind !== "type") {
			const reexportSource = statement.source?.value;
			if (typeof reexportSource === "string") {
				for (const specifier of statement.specifiers) {
					if (
						specifier.exportKind === "type" ||
						specifier.local.type !== NodeKind.Identifier ||
						specifier.exported.type !== NodeKind.Identifier
					)
						continue;
					reexports.set(specifier.exported.name, {
						source: reexportSource,
						imported: specifier.local.name,
					});
				}
			} else {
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
		}
		const declaration = named ? statement.declaration : statement;
		if (
			declaration?.type !== NodeKind.VariableDeclaration ||
			declaration.kind !== VariableDeclarationKindTag.Const
		)
			continue;
		for (const { id } of declaration.declarations) {
			if (id.type !== NodeKind.Identifier) continue;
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
		const constant = moduleConstants.get(local);
		if (constant !== undefined) values.set(name, constant.value);
	}
	return { values, reexports, stars };
};

export class CssModuleImports {
	private readonly scanner: CssSourceScanner;
	private readonly paths = new NodeModulePathResolver();
	private readonly reader = new NodeModuleSourceReader();
	private readonly cache = new Map<string, { source: string; exports: CssModuleExports }>();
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

	private exportsOf(file: string, dependencies: Map<string, string>): CssModuleExports | undefined {
		const source = dependencies.get(file) ?? this.read(file);
		if (source === undefined) return undefined;
		dependencies.set(file, source);
		const cached = this.cache.get(file);
		if (cached?.source === source) return cached.exports;
		const exports = analyzeExportedLiterals(file, source, this.scanner);
		this.cache.set(file, { source, exports });
		return exports;
	}

	private resolveExport(
		file: string,
		importedName: string,
		dependencies: Map<string, string>,
		seen: Set<string>,
	): unknown {
		if (seen.has(file)) return undefined;
		seen.add(file);
		const exports = this.exportsOf(file, dependencies);
		if (exports === undefined) return undefined;
		if (exports.values.has(importedName)) return exports.values.get(importedName);
		const reexport = exports.reexports.get(importedName);
		if (reexport !== undefined)
			return this.resolveRelative(reexport.source, file, reexport.imported, dependencies, seen);
		for (const source of exports.stars) {
			const value = this.resolveRelative(source, file, importedName, dependencies, seen);
			if (value !== undefined) return value;
		}
		return undefined;
	}

	private resolveRelative(
		source: string,
		importer: string,
		importedName: string,
		dependencies: Map<string, string>,
		seen: Set<string>,
	): unknown {
		if (!source.startsWith(".")) return undefined;
		const file = this.paths.resolve(source, dirname(importer));
		if (file === undefined) return undefined;
		return this.resolveExport(file, importedName, dependencies, seen);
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
					if (file === undefined) return undefined;
					const value = this.resolveExport(file, importedName, dependencies, new Set());
					bindings.set(localName, () => value);
					return value;
				});
			}
			return bindings;
		};
	}
}
