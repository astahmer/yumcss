import type { CssModuleImports } from "./css-module-imports.ts";
import type { CssPreset } from "./css-extract.ts";
import type { CssSourceService } from "./css-source-service.ts";
import type { CssFileExtraction } from "./css-extraction-contracts.ts";
import { SOURCE_SCANNER_SERVICE, type SourceScannerService } from "../source-scanner.ts";
import { createSourceWorkspace, type SourceWorkspace } from "../source-workspace.ts";

/**
 * The sheet reads only a file's text and time, and the extractor parses it on its own. A workspace caches per scanner,
 * so these empty scans never reach a consumer that reads `scan`.
 */
const SOURCE_TEXT_SCANNER: SourceScannerService = {
	...SOURCE_SCANNER_SERVICE,
	scan: (document) => ({
		document,
		language: SOURCE_SCANNER_SERVICE.languageForFile(document.file),
		excluded: [],
		diagnostics: [],
		isExcluded: () => false,
	}),
};

/** Source discovery and reads for the generated stylesheet, without the language scan. */
export const createCssSourceTextWorkspace = (): SourceWorkspace =>
	createSourceWorkspace({ scanner: SOURCE_TEXT_SCANNER });

interface CssSourceWorkspaceEntry {
	readonly source: string;
	readonly mtimeMs: number;
	readonly sources: ReturnType<CssSourceService["extract"]>;
	readonly varKeys: string[];
	readonly keyframes: CssFileExtraction["keyframes"];
}

export interface CssSourceWorkspace {
	/** Every scanned source file under `root`. */
	files(root: string): string[];
	isScanned(file: string): boolean;
	scan(file: string): CssSourceWorkspaceEntry;
	isFresh(files: string[], cachedFiles: string[]): boolean;
	entries(): ReadonlyMap<string, CssSourceWorkspaceEntry>;
	prune(files: ReadonlySet<string>): void;
	invalidate(file: string): void;
}

export interface CssSourceWorkspaceOptions {
	readonly include: readonly RegExp[];
	readonly exclude: readonly RegExp[];
	readonly matchers: Array<string | RegExp>;
	readonly preset: CssPreset;
	readonly sourceService: CssSourceService;
	readonly sourceWorkspace?: SourceWorkspace;
	readonly imports?: CssModuleImports;
}

class NodeCssSourceWorkspace implements CssSourceWorkspace {
	private readonly cache = new Map<string, CssSourceWorkspaceEntry>();
	private readonly options: CssSourceWorkspaceOptions;
	private readonly sourceWorkspace: SourceWorkspace;

	constructor(options: CssSourceWorkspaceOptions) {
		this.options = options;
		this.sourceWorkspace = options.sourceWorkspace ?? createCssSourceTextWorkspace();
	}

	isScanned(file: string): boolean {
		return (
			this.options.include.some((pattern) => pattern.test(file)) &&
			!this.options.exclude.some((pattern) => pattern.test(file))
		);
	}

	files(root: string): string[] {
		return this.sourceWorkspace
			.files(["**/*"], root, { includeUnsupported: true })
			.filter((path) => this.isScanned(path));
	}

	scan(file: string): CssSourceWorkspaceEntry {
		const document = this.sourceWorkspace.read([file])[0];
		if (document === undefined) throw new Error(`Unable to read CSS source: ${file}`);
		const mtimeMs = document.mtimeMs ?? -1;
		const cached = this.cache.get(file);
		if (
			cached?.mtimeMs === mtimeMs &&
			cached.source === document.source &&
			this.options.imports?.isFresh(file) !== false
		)
			return cached;
		const extracted = this.options.sourceService.extractFile(
			document.source,
			file,
			this.options.matchers,
			this.options.preset,
		);
		const entry = { source: document.source, mtimeMs, ...extracted };
		this.cache.set(file, entry);
		return entry;
	}

	isFresh(files: string[], cachedFiles: string[]): boolean {
		if (files.length !== cachedFiles.length) return false;
		for (let index = 0; index < files.length; index++) {
			const file = files[index]!;
			if (file !== cachedFiles[index] || this.cache.get(file) === undefined) return false;
			const document = this.sourceWorkspace.read([file])[0];
			if (document === undefined) return false;
			const entry = this.cache.get(file)!;
			if (
				entry.mtimeMs !== (document.mtimeMs ?? -1) ||
				entry.source !== document.source ||
				this.options.imports?.isFresh(file) === false
			)
				return false;
		}
		return true;
	}

	entries(): ReadonlyMap<string, CssSourceWorkspaceEntry> {
		return this.cache;
	}

	prune(files: ReadonlySet<string>): void {
		for (const file of this.cache.keys()) if (!files.has(file)) this.invalidate(file);
	}

	invalidate(file: string): void {
		this.cache.delete(file);
		this.sourceWorkspace.invalidate(file);
		this.options.imports?.invalidate(file);
	}
}

export const createCssSourceWorkspace = (options: CssSourceWorkspaceOptions): CssSourceWorkspace =>
	new NodeCssSourceWorkspace(options);
