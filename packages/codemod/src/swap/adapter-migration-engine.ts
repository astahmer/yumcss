import {
	STYLE_PROGRAM_SCHEMA,
	StyleProgramResidualKindTag,
	SwapResidualKindTag,
	styleProgramFromRules,
	type StyleProgram,
	type StyleProgramResidual,
} from "./semantic-ir.ts";
import { SourcePass } from "../source-pass-utils.ts";
import {
	SOURCE_SCANNER_SERVICE,
	SourceBindings,
	createSourceProjectBindingIndex,
	type SourceBindingIndex,
} from "yumcss/source";
import { NodeKind, walk } from "yumcss/tw/literal";
import { dirnameDocumentPath, joinDocumentPath } from "../path-utils.ts";
import {
	inspectAdapterCapabilities,
	AdapterCapabilityLevelTag,
	type AdapterCapabilityReport,
} from "./capabilities.ts";
import type {
	AdapterDependencies,
	AdapterGeneratedFile,
	AdapterProjectConfig,
	AdapterValidationResult,
} from "./adapter-contract.ts";
import type { StyleLoweringPlan } from "./lowering.ts";
import { MigrationOutput } from "./migration-output.ts";
import { migrationCommentStyleForFile, migrationSkipMarker } from "./migration-diagnostics.ts";
import type {
	AdapterMigrationOptions,
	AdapterMigrationOutcome,
	AdapterMigrationPorts,
	AdapterMigrationResult,
	StyleMigrationImplementation,
} from "./adapter-migration-contract.ts";
import {
	getHostComponentRewriter,
	canonicalSourceHostClosingEdit,
	componentAttrsExpressionForSubject,
	componentTagForSubject,
	isDiscardedExpressionStatement,
	rewriteDynamicCarrier,
	rewriteDynamicExpressionCarrier,
	type HostComponentRewriteRequest,
	type StandaloneHostComponentRewriteRequest,
} from "./host-component-rewriter.ts";
import { DynamicClassHost } from "./adapters/class-target-dynamic.ts";
import { BuiltinHostFramework, type HostFramework } from "./host-adapters.ts";
import { createAdapterMigrationSupport } from "./adapter-migration-support.ts";
import { planProjectModuleRename } from "./project-module-rename.ts";
import {
	StyleHostRepresentationKind,
	StyleMigrationOutcome,
	StyleRepresentationKind,
	CodemodAdapterId,
} from "./identifiers.ts";
import { simplifyYumCSSStaticStyles } from "./static-style-simplifier.ts";
import { StyleProgramAnalysis } from "./style-program-analysis.ts";
import { StyleProgramCore } from "./style-program-core.ts";
import { materializeSourceTokenValues } from "./tokens.ts";
import {
	derivedFileOutcomes,
	hasTargetHostPort,
	hostFrameworkConversion,
	loweringRegistryForRoute,
	normalizeAsyncMigrationResult,
	normalizeSourceCssBinding,
	sourceImportsBinding,
	targetAcceptsSourceFramework,
	targetHostFramework,
	withoutDuplicateSkipMarkers,
} from "./adapter-migration-policy.ts";
import {
	isMigrationResult,
	prepareMigration,
	prepareMigrationAsync,
	type PreparedAdapterMigration,
} from "./adapter-migration-preparation.ts";

const generatedCssBindingPattern = /\b(?:css|targetCss\d*|pwCss\d*)\s*=\s*createUnsafeCss\(\)/u;
const runtimeCssBindingPattern = /\b(?:css|targetCss\d*|pwCss\d*)\s*=\s*createRuntimeCss\(/u;
const hasLocalCssBinding = (source: string): boolean => {
	try {
		const document = SOURCE_SCANNER_SERVICE.scan({ file: "migration.tsx", source });
		if (document.program === undefined) return true;
		const bindings = SourceBindings.fromProgram(document.program);
		if (
			bindings.declaredNames.has("css") ||
			bindings.bindings.some((binding) => binding.localName === "css")
		)
			return true;
		let hasTypeBinding = false;
		walk(document.program, (node) => {
			if (
				(node.type === "TSEnumDeclaration" ||
					node.type === "TSInterfaceDeclaration" ||
					node.type === "TSModuleDeclaration" ||
					node.type === "TSTypeAliasDeclaration") &&
				"id" in node
			) {
				const identifier = node.id;
				if (
					identifier !== null &&
					typeof identifier === "object" &&
					"type" in identifier &&
					identifier.type === NodeKind.Identifier &&
					"name" in identifier &&
					identifier.name === "css"
				)
					hasTypeBinding = true;
			}
		});
		return hasTypeBinding;
	} catch {
		return true;
	}
};

const jsxOutputExtension = (file: string, source: string): string | undefined => {
	const extension = file.endsWith(".ts") ? ".tsx" : file.endsWith(".js") ? ".jsx" : undefined;
	if (extension === undefined) return undefined;
	const jsxFile = file.slice(0, file.lastIndexOf(".")) + extension;
	try {
		const parsed = SOURCE_SCANNER_SERVICE.parse({ file: jsxFile, source });
		if (parsed.errors.length > 0) return undefined;
		let containsJsx = false;
		walk(parsed.program, (node) => {
			if (node.type === NodeKind.JSXElement || node.type === NodeKind.JSXFragment)
				containsJsx = true;
		});
		return containsJsx ? extension : undefined;
	} catch {
		return undefined;
	}
};

const sourceProgramMaterializationFailure = (
	source: string,
	options: AdapterMigrationOptions,
	ports: AdapterMigrationPorts,
): AdapterMigrationResult | undefined => {
	if (!ports.sourceScanner.isScriptFile(options.file)) return undefined;
	try {
		const parsed = ports.sourceScanner.parse({ file: options.file, source });
		void parsed.program;
		return undefined;
	} catch (error) {
		const detail = error instanceof Error ? error.message : "unknown parser error";
		return {
			code: source,
			changed: false,
			converted: 0,
			skipped: 1,
			reports: [],
			validations: [],
			dependencies: [],
			generatedFiles: [],
			fileChanges: [],
			residuals: [
				{
					kind: StyleProgramResidualKindTag.Parse,
					text: source,
					hint: `source AST could not be materialized safely: ${detail}`,
				},
			],
			loweringPlans: [],
			outcomes: [
				{
					sourceStart: 0,
					sourceText: source,
					outcome: StyleMigrationOutcome.Residual,
					representation: StyleRepresentationKind.Residual,
					detail: "source AST could not be materialized safely",
				},
			],
		};
	}
};

const sourceModuleOwnership = (
	adapter: import("./adapter-contract.ts").StyleAdapter,
	config: import("./adapter-contract.ts").AdapterProjectConfig,
) =>
	adapter.resolveSourceModuleOwnership?.(config) ?? {
		modules: adapter.sourceModules,
		matchers: adapter.sourceModuleMatchers,
		sideEffectFreeModules: adapter.sourceModulesSideEffectFree,
		sideEffectFreeMatchers: adapter.sourceModuleSideEffectFreeMatchers,
	};

const targetConfigForMigration = (
	targetConfig: AdapterProjectConfig,
	project: AdapterMigrationOptions["project"],
): AdapterProjectConfig =>
	project?.conditionCatalog === undefined
		? targetConfig
		: {
				...targetConfig,
				conditionCatalog: {
					...targetConfig.conditionCatalog,
					...project.conditionCatalog,
				},
			};

const canonicalizeGeneratedCssBinding = (
	emission: { text: string; imports: readonly string[] },
	binding: string,
): { text: string; imports: readonly string[] } => {
	if (binding === "css") return emission;
	const rename = (value: string) =>
		SourcePass.renameIdentifier(value, "migration.tsx", binding, "css");
	return { text: rename(emission.text), imports: emission.imports.map(rename) };
};

async function runAdapterMigrationAsyncInternal(
	source: string,
	options: AdapterMigrationOptions,
	ports: AdapterMigrationPorts,
): Promise<AdapterMigrationResult> {
	const preparation = await prepareMigrationAsync(source, options, ports);
	if (isMigrationResult(preparation)) return preparation;
	const fileMigration = preparation.sourceAdapter.migration?.file;
	if (fileMigration?.runAsync !== undefined) {
		const targetConfig = targetConfigForMigration(preparation.targetConfig, options.project);
		const result = await fileMigration.runAsync({
			source,
			file: options.file,
			root: options.root,
			target: preparation.targetAdapter,
			sourceConfig: preparation.sourceConfig,
			targetConfig,
			readFile: options.readFile,
			listFiles: options.listFiles,
		});
		return normalizeAsyncMigrationResult(source, result);
	}
	return runAdapterMigrationInternal(source, options, ports, preparation);
}

function runAdapterMigrationInternal(
	source: string,
	options: AdapterMigrationOptions,
	ports: AdapterMigrationPorts,
	prepared?: PreparedAdapterMigration,
): AdapterMigrationResult {
	const support = createAdapterMigrationSupport(ports.sourceScanner);
	const preparation = prepared ?? prepareMigration(source, options, ports);
	if (isMigrationResult(preparation)) return preparation;
	const { sourceAdapter, targetAdapter, context, sourceConfig: config } = preparation;
	const targetConfig = targetConfigForMigration(preparation.targetConfig, options.project);
	const readFile = context.readFile;
	const fileMigration = sourceAdapter.migration?.file;
	if (fileMigration !== undefined) {
		const result = fileMigration.run({
			source,
			file: options.file,
			root: options.root,
			target: targetAdapter,
			sourceConfig: config,
			targetConfig,
			readFile,
			listFiles: options.listFiles,
		});
		return {
			...result,
			fileChanges: result.fileChanges ?? [],
			...(result.sourceMaps === undefined ? {} : { sourceMaps: result.sourceMaps }),
			reports: [],
			validations: result.validations ?? [],
			loweringPlans: result.loweringPlans,
			outcomes: result.outcomes ?? derivedFileOutcomes(source, result.loweringPlans),
		};
	}
	const sourceOwnership = sourceModuleOwnership(sourceAdapter, config);
	const targetOwnership = sourceModuleOwnership(targetAdapter, targetConfig);
	const document = ports.sourceScanner.scan({
		file: options.file,
		source,
		root: options.root,
	});
	let bindings: SourceBindingIndex | undefined;
	let resolveBinding:
		| ((localName: string) => SourceBindingIndex["bindings"][number] | undefined)
		| undefined;
	try {
		bindings = SourceBindings.fromDocument(document.document);
		if (readFile !== undefined) {
			const projectBindings = createSourceProjectBindingIndex({
				read: (file) => {
					const sourceText = readFile(file);
					return sourceText === undefined ? undefined : { file, source: sourceText };
				},
				resolve: (importer, specifier) => {
					const resolvedByHost = options.resolveModule?.(importer, specifier);
					if (resolvedByHost !== undefined) return resolvedByHost;
					if (!specifier.startsWith(".")) return undefined;
					const base = joinDocumentPath(dirnameDocumentPath(importer), specifier);
					const candidates = [
						base,
						`${base}.ts`,
						`${base}.tsx`,
						`${base}.js`,
						`${base}.jsx`,
						`${base}/index.ts`,
						`${base}/index.tsx`,
					];
					return candidates.find((candidate) => readFile(candidate) !== undefined);
				},
			});
			resolveBinding = (localName) => projectBindings.resolve(options.file, localName);
		}
	} catch {
		// Snippet-like inputs can be scanned without a complete module AST. The
		// adapter remains conservative and uses its bounded fallback matcher.
	}
	const parsedResult = sourceAdapter.parse(source, {
		file: options.file,
		source,
		root: options.root,
		config,
		targetId: targetAdapter.id,
		readFile,
		sourceModules: sourceOwnership.modules,
		sourceModuleMatchers: sourceOwnership.matchers,
		sourceModuleSemanticMatchers: sourceOwnership.semanticMatchers,
		meta: options.meta,
		document,
		...(bindings === undefined ? {} : { bindings }),
		...(resolveBinding === undefined ? {} : { resolveBinding }),
		semantic: options.semantic,
	});
	// Every frontend crosses the same compiler-core boundary before lowering.
	// This keeps target adapters independent from source-specific object shape
	// and makes the versioned StyleProgram contract observable at the pivot.
	const normalizedMatches: Array<(typeof parsedResult.matches)[number]> = [];
	const parseResiduals: StyleProgramResidual[] = [...parsedResult.residuals];
	for (const match of parsedResult.matches) {
		if (match.program.schema !== STYLE_PROGRAM_SCHEMA) {
			parseResiduals.push({
				kind: StyleProgramResidualKindTag.Parse,
				text: match.sourceText,
				hint: `source adapter emitted ${String(match.program.schema)}; expected ${STYLE_PROGRAM_SCHEMA}`,
			});
			continue;
		}
		normalizedMatches.push({
			...match,
			program: StyleProgramCore.normalize(match.program),
		});
	}
	const parsed = {
		...parsedResult,
		matches: normalizedMatches,
		residuals: parseResiduals,
	};
	const mode = options.mode ?? "safe";
	const loweringRegistry = loweringRegistryForRoute(
		options.loweringRegistry ?? ports.loweringRegistry,
		sourceAdapter,
		targetAdapter,
	);
	const marker = options.skipMarker ?? "yumcss:migrate-skip";
	const renderSkipMarker = (index: number, text: string): string => {
		const rendered = SourcePass.markerText(source, options.file, index, text);
		return `${rendered}\n`;
	};
	const migrationSkipMarkerText = (
		input: Parameters<typeof migrationSkipMarker>[0],
		location: "document" | "embedded-code",
	) => migrationSkipMarker(input, migrationCommentStyleForFile(options.file, location));
	const skipMarkerEdit = (index: number, text: string) => {
		const start = source.lastIndexOf("\n", index - 1) + 1;
		return { start, end: start, text: renderSkipMarker(index, text) };
	};
	const edits: Array<{ start: number; end: number; text: string }> = [];
	const imports = new Set<string>();
	const generatedStatements = new Set<string>();
	const reports: AdapterCapabilityReport[] = [];
	const validations: AdapterValidationResult[] = [];
	const dependencies: AdapterDependencies[] = [targetAdapter.dependencies];
	const generatedFiles = new Map<string, AdapterGeneratedFile>();
	const generatedFileResiduals: StyleProgramResidual[] = [];
	const collectGeneratedFiles = (files: readonly AdapterGeneratedFile[] | undefined): void => {
		for (const file of files ?? []) {
			const path = file.path.replaceAll("\\", "/");
			const segments = path.split("/");
			if (
				path === "" ||
				path.startsWith("/") ||
				/^[A-Za-z]:\//u.test(path) ||
				segments.some((segment) => segment === "..")
			) {
				generatedFileResiduals.push({
					kind: "generated-file",
					text: file.path,
					hint: "generated file paths must be non-empty project-relative paths",
				});
				continue;
			}
			const normalizedPath = segments
				.filter((segment) => segment !== "" && segment !== ".")
				.join("/");
			if (normalizedPath === "") {
				generatedFileResiduals.push({
					kind: "generated-file",
					text: file.path,
					hint: "generated file paths must be non-empty project-relative paths",
				});
				continue;
			}
			const existing = generatedFiles.get(normalizedPath);
			if (existing === undefined) {
				generatedFiles.set(normalizedPath, { ...file, path: normalizedPath });
				continue;
			}
			if (existing.content !== file.content) {
				generatedFileResiduals.push({
					kind: "generated-file",
					text: normalizedPath,
					hint: "multiple target emissions produced conflicting content for one generated file",
				});
			}
		}
	};
	const residuals: StyleProgramResidual[] = [...parsed.residuals];
	const sourceModulesToRemove = new Set<string>();
	const adapterSourceModulesToRemove =
		sourceAdapter.sourceModulesToRemove?.(targetAdapter.id) ?? [];
	const sourceModulesForRemoval = [
		...new Set([...adapterSourceModulesToRemove, ...sourceOwnership.modules]),
	];
	// Host rewrites that collapse a factory-qualified host to its canonical
	// element leave the source factory namespace without references. The runner
	// owns that cleanup because several rewrite batches may demote the same tag.
	const demotedFactoryHosts = new Set<string>();
	const loweringPlans: StyleLoweringPlan[] = [];
	const outcomes: AdapterMigrationOutcome[] = [];
	const convertedBindings = new Set<string>();
	const convertedHostRepresentations = new Set<StyleHostRepresentationKind>();
	const convertedHostFrameworks = new Set<HostFramework>();
	const componentRewrites: HostComponentRewriteRequest[] = [];
	const pendingComponentDeclarationRewrites = new Map<
		number,
		Omit<HostComponentRewriteRequest, "source" | "classExpression">
	>();
	const componentDeclarationRewrites = new Map<number, HostComponentRewriteRequest>();
	const standaloneComponentRewrites: Array<
		StandaloneHostComponentRewriteRequest & { emittedExpression: string }
	> = [];
	const componentRewriteKeys = new Set<string>();
	const dynamicRewrites: Array<{ binding?: string; expression: string; framework: string }> = [];
	const targetHostRewrites: Array<{
		readonly program: StyleProgram;
		readonly emittedExpression: string;
		readonly sourceModules: readonly string[];
		readonly binding?: string;
		readonly framework?: string;
		readonly sourceFramework?: HostFramework;
		readonly representation: StyleHostRepresentationKind;
		readonly representationKind: StyleRepresentationKind;
		readonly residuals: readonly StyleProgramResidual[];
	}> = [];
	const targetComponentRewrites: Array<{
		readonly program: StyleProgram;
		readonly binding: string;
		readonly tag: string;
		readonly framework: string;
		readonly sourceFramework?: HostFramework;
		readonly attrsExpression?: string;
		readonly emittedExpression: string;
		readonly representation: StyleHostRepresentationKind;
	}> = [];
	let skipped = 0;
	let converted = 0;
	let outputExtension: string | undefined;
	let moduleFileOutputExtension: string | undefined;
	let moduleFileRenameChecked = false;
	let moduleFileRenameBlockedReason: string | undefined;
	let moduleFileRenameChanges = new Map<
		string,
		import("./adapter-contract.ts").AdapterFileChange
	>();
	const unpreservedParseResiduals = parsed.residuals.filter(
		(residual) => residual.preserved !== true,
	);
	// A recognized package import is not itself a style construct. Leave files
	// that contain only ordinary host components/config imports unchanged; the
	// adapter's explicit residual patterns own unsupported semantics.
	if (unpreservedParseResiduals.length > 0) {
		skipped++;
		outcomes.push({
			sourceStart: 0,
			sourceText: source,
			outcome: StyleMigrationOutcome.Residual,
			representation: StyleRepresentationKind.Residual,
			detail: "source parser produced an unpreserved residual",
		});
		edits.push({
			start: 0,
			end: 0,
			text: renderSkipMarker(
				0,
				migrationSkipMarkerText(
					{
						marker,
						sourceAdapter: sourceAdapter.id,
						targetAdapter: targetAdapter.id,
						parseResiduals: unpreservedParseResiduals,
					},
					"document",
				),
			),
		});
	}
	for (const [index, match] of support.selectNonOverlappingMatches(parsed.matches).entries()) {
		const sourceHasFunctionDynamic = StyleProgramAnalysis.hasFunctionDynamic(match.program);
		let lowering = loweringRegistry.plan({
			program: match.program,
			target: targetAdapter.capabilities,
			mode,
			hostFramework: targetAdapter.migration?.targetPolicy?.handlesFrameworkSemantics === true,
		});
		let loweringResiduals = lowering.residuals;
		let program = lowering.program;
		const hasFunctionDynamic =
			sourceHasFunctionDynamic || StyleProgramAnalysis.hasFunctionDynamic(program);
		const sourceSubject = program.source?.subject;
		const sourceSubjectAttrs =
			sourceSubject === undefined ? undefined : componentAttrsExpressionForSubject(sourceSubject);
		let sourceSubjectDiscarded = false;
		const targetPolicy = targetAdapter.migration?.targetPolicy;
		let hostRepresentation = targetPolicy?.hostRepresentation;
		const sourceHostFramework = support.frameworkForHost(
			options.file,
			document,
			options.semantic,
			program,
		);
		const hostConversionContext = { file: options.file, source, program };
		if (
			program.source?.framework !== undefined &&
			hostRepresentation === StyleHostRepresentationKind.Component &&
			targetAcceptsSourceFramework(targetPolicy, sourceHostFramework, hostConversionContext)
		) {
			program = { ...program, source: { ...program.source, framework: undefined } };
		}
		let targetHostProjection = false;
		let targetComponentProjection = false;
		let emittedHostRepresentation: StyleHostRepresentationKind | undefined;
		let targetRepresentationKind = lowering.representation;
		let dynamicCarrier: { binding?: string; framework: string } | undefined;
		const bindingBeforeMatch = support.bindingForMatch(bindings, match.start);
		const hasHostContext =
			program.source?.hostOpenTag !== undefined ||
			support.hasHostBindingUse(bindings, bindingBeforeMatch) ||
			support.hasInlineHostUse(bindings, match.start, source) ||
			support.hasComponentBindingUse(bindings, bindingBeforeMatch);
		const moduleFile = targetPolicy?.moduleFile;
		const moduleFileComponentWrapper =
			program.source?.subject !== undefined && targetPolicy?.rewriteComponent !== undefined;
		let moduleFileResiduals: StyleProgramResidual[] = [];
		if (
			moduleFile !== undefined &&
			!moduleFile.acceptedSuffixes.some((suffix) => options.file.endsWith(suffix)) &&
			!moduleFileComponentWrapper
		) {
			if (hasHostContext || !/\.(?:ts|js)$/u.test(options.file)) {
				moduleFileResiduals = [
					{
						kind: StyleProgramResidualKindTag.Capability,
						text: match.sourceText,
						hint: moduleFile.unsupportedFileHint,
					},
				];
			} else {
				if (!moduleFileRenameChecked) {
					moduleFileRenameChecked = true;
					const renamePlan = planProjectModuleRename({
						file: options.file,
						importSpecifierExtension: moduleFile.importSpecifierExtension,
						root: options.root,
						listFiles: options.listFiles,
						readFile,
						resolveModule: options.resolveModule,
					});
					if (renamePlan.status === "ready")
						moduleFileRenameChanges = new Map(
							renamePlan.fileChanges.map((change) => [change.path, change]),
						);
					else moduleFileRenameBlockedReason = renamePlan.reason;
				}
				if (moduleFileRenameBlockedReason === undefined)
					moduleFileOutputExtension = moduleFile.outputExtension;
				else
					moduleFileResiduals = [
						{
							kind: StyleProgramResidualKindTag.Capability,
							text: match.sourceText,
							hint: `${moduleFile.unsupportedFileHint}; ${moduleFileRenameBlockedReason}`,
						},
					];
			}
		}
		const targetPreflightResiduals = [
			...moduleFileResiduals,
			...(targetPolicy?.preflight?.({
				file: options.file,
				source,
				program,
				hasHostContext,
			}) ?? []),
		];
		if (targetPreflightResiduals.length > 0)
			loweringResiduals = [...loweringResiduals, ...targetPreflightResiduals];
		const discardableStaticSubject =
			sourceSubject !== undefined &&
			bindingBeforeMatch === undefined &&
			!StyleProgramAnalysis.hasDynamic(program) &&
			!hasHostContext &&
			isDiscardedExpressionStatement(source, match.start, match.end);
		if (discardableStaticSubject) {
			sourceSubjectDiscarded = true;
			program = {
				...program,
				source: { ...program.source, subject: undefined },
			};
		}
		const hostFramework = targetHostFramework(targetPolicy, sourceHostFramework, {
			...hostConversionContext,
			program,
		});
		const resolvedHostRepresentation = targetPolicy?.resolveHostRepresentation;
		hostRepresentation =
			resolvedHostRepresentation === undefined
				? hostRepresentation
				: resolvedHostRepresentation({
						program,
						hasHostContext,
						...(hostFramework === undefined ? {} : { framework: hostFramework }),
						...(sourceHostFramework === undefined ? {} : { sourceFramework: sourceHostFramework }),
						...(bindingBeforeMatch === undefined ? {} : { binding: bindingBeforeMatch }),
						source,
					});
		if (
			hostRepresentation === StyleHostRepresentationKind.Component &&
			program.source?.subject !== undefined
		)
			emittedHostRepresentation = hostRepresentation;
		const resolvedRepresentation = targetPolicy?.resolveRepresentation?.({
			program,
			representation: lowering.representation,
			targetCapabilities: targetAdapter.capabilities,
			hasHostContext,
			...(hostFramework === undefined ? {} : { framework: hostFramework }),
			...(sourceHostFramework === undefined ? {} : { sourceFramework: sourceHostFramework }),
			...(bindingBeforeMatch === undefined ? {} : { binding: bindingBeforeMatch }),
			...(hostRepresentation === undefined ? {} : { hostRepresentation }),
			source,
		});
		const representationNegotiated = resolvedRepresentation !== undefined;
		if (resolvedRepresentation !== undefined) targetRepresentationKind = resolvedRepresentation;
		const representationCapabilities =
			targetPolicy?.capabilitiesForRepresentation?.({
				program,
				representation: targetRepresentationKind,
			}) ?? [];
		const preservedResidualKinds = new Set(
			representationNegotiated
				? (targetPolicy?.preservesResidualKindsForRepresentation?.({
						program,
						representation: targetRepresentationKind,
					}) ?? [])
				: [],
		);
		const carrierResiduals = loweringResiduals;
		const hasDynamicCarrier = carrierResiduals.some(
			(residual) =>
				residual.kind === StyleProgramResidualKindTag.DynamicCustomProperty ||
				residual.kind === SwapResidualKindTag.Dynamic ||
				residual.kind === StyleProgramResidualKindTag.DynamicValues,
		);
		if (preservedResidualKinds.size > 0)
			program = {
				...program,
				residuals: program.residuals.map((residual) =>
					preservedResidualKinds.has(residual.kind) ? { ...residual, preserved: true } : residual,
				),
			};
		if (preservedResidualKinds.size > 0)
			loweringResiduals = loweringResiduals.filter(
				(residual) => !preservedResidualKinds.has(residual.kind),
			);
		if (!lowering.availableRepresentations.includes(targetRepresentationKind))
			lowering = {
				...lowering,
				availableRepresentations: [...lowering.availableRepresentations, targetRepresentationKind],
			};
		loweringPlans.push(lowering);
		if (
			targetRepresentationKind === StyleRepresentationKind.PortableArtifact &&
			hostRepresentation !== undefined
		)
			emittedHostRepresentation = hostRepresentation;
		if (
			targetRepresentationKind === StyleRepresentationKind.CustomProperty &&
			hostRepresentation !== undefined &&
			hasHostContext
		)
			emittedHostRepresentation = hostRepresentation;
		// Host-aware native emitters may return a plain object (for example a
		// Mantine style prop) instead of a portable artifact or custom-property
		// carrier. The host rewrite still has to replace the source style props;
		// otherwise the object is left in the expression position of the source
		// JSX and can become invalid JavaScript.
		if (
			targetPolicy?.handlesHostRewrites === true &&
			hostRepresentation !== undefined &&
			hasHostContext &&
			program.source?.subject === undefined
		)
			emittedHostRepresentation = hostRepresentation;
		if (
			(targetPolicy?.requiresHostContext === true || targetPolicy?.handlesHostRewrites === true) &&
			resolvedHostRepresentation !== undefined &&
			hostRepresentation === undefined &&
			(targetPolicy.requiresHostContext === true
				? program.source?.subject === undefined
				: hasHostContext || program.source?.subject !== undefined)
		) {
			loweringResiduals = [
				...loweringResiduals,
				{
					kind: "host-framework",
					text: program.source?.subject ?? match.sourceText,
					hint:
						targetPolicy.hostContextRequiredHint ??
						`${targetAdapter.id} has no host representation for ${hostFramework ?? "the detected framework"}`,
				},
			];
		}
		if (
			hasTargetHostPort(targetAdapter) &&
			program.source?.subject === undefined &&
			(hasHostContext || program.source?.hostStyleAttributes !== undefined)
		) {
			if (hostRepresentation !== undefined) emittedHostRepresentation = hostRepresentation;
			const hasDynamic = StyleProgramAnalysis.hasDynamic(program);
			if (hasDynamic) {
				const binding = bindingBeforeMatch;
				const framework = hostFramework;
				const preview =
					binding !== undefined && framework !== undefined
						? rewriteDynamicCarrier(source, binding, framework, options.file)
						: framework !== undefined
							? rewriteDynamicExpressionCarrier(source, match.sourceText, framework, options.file)
							: undefined;
				const dynamicPolicy = sourceAdapter.migration?.prepareDynamic?.({
					source,
					file: options.file,
					targetId: targetAdapter.id,
					program,
					...(binding === undefined ? {} : { binding }),
					...(framework === undefined ? {} : { framework }),
				});
				const hostDynamicHandled =
					program.source?.hostOpenTag !== undefined &&
					program.source.hostStyleAttributes !== undefined &&
					!hasFunctionDynamic;
				const nativeFunctionHandled =
					hasFunctionDynamic &&
					program.source?.hostOpenTag === undefined &&
					targetAdapter.capabilities.capabilities["function-values"] !==
						AdapterCapabilityLevelTag.Unsupported;
				const dynamicHandled =
					hostDynamicHandled ||
					dynamicPolicy?.handled === true ||
					targetPolicy?.handlesDynamicValues === true;
				const dynamicHandledWithTarget = dynamicHandled || nativeFunctionHandled;
				const dynamicStandalone = dynamicPolicy?.standalone === true;
				if (
					(preview === undefined || preview.residuals.length > 0) &&
					!dynamicHandledWithTarget &&
					!dynamicStandalone
				) {
					skipped++;
					outcomes.push({
						sourceStart: match.start,
						sourceText: match.sourceText,
						outcome: StyleMigrationOutcome.Residual,
						representation: targetRepresentationKind,
						detail: "dynamic value has no validated host carrier",
					});
					residuals.push({
						kind: StyleProgramResidualKindTag.DynamicValues,
						text: match.sourceText,
						hint:
							preview?.residuals[0]?.hint ?? "dynamic values need a host-bound class/style carrier",
					});
					edits.push(
						skipMarkerEdit(
							match.start,
							migrationSkipMarkerText(
								{
									marker,
									loweringResiduals: [
										{
											kind: StyleProgramResidualKindTag.DynamicValues,
											text: match.sourceText,
											hint: "dynamic values require a host-bound class/style carrier",
										},
									],
								},
								"embedded-code",
							),
						),
					);
					continue;
				}
				if (dynamicHandledWithTarget || preview?.residuals.length === 0) {
					program = {
						...program,
						residuals: program.residuals.filter(
							(residual) => residual.kind !== SwapResidualKindTag.Dynamic,
						),
					};
				}
				if (framework !== undefined && !dynamicStandalone && !dynamicHandledWithTarget)
					dynamicCarrier = {
						...(binding === undefined ? {} : { binding }),
						framework,
					};
			}
		}
		if (hasTargetHostPort(targetAdapter) && program.source?.subject !== undefined) {
			const hasDynamic = StyleProgramAnalysis.hasDynamic(program);
			const binding = bindingBeforeMatch;
			const tag = componentTagForSubject(program.source.subject);
			const framework = hostFramework;
			const targetComponentRewriter = targetPolicy?.rewriteComponent;
			const targetComponentPreview =
				binding !== undefined &&
				tag !== undefined &&
				framework !== undefined &&
				targetComponentRewriter !== undefined
					? targetComponentRewriter({
							phase: "preflight",
							source,
							code: source,
							file: options.file,
							targetId: targetAdapter.id,
							program,
							binding,
							tag,
							framework,
							sourceFramework: sourceHostFramework,
							...(sourceSubjectAttrs === undefined ? {} : { attrsExpression: sourceSubjectAttrs }),
							emittedExpression: binding,
							representation: hostRepresentation ?? StyleHostRepresentationKind.Component,
						})
					: undefined;
			if (sourceSubjectAttrs !== undefined && targetComponentPreview?.residuals.length) {
				loweringResiduals = [...loweringResiduals, ...targetComponentPreview.residuals];
			}
			const hasTargetComponentUsage = targetComponentPreview?.residuals.length === 0;
			const rewriter =
				binding !== undefined && tag !== undefined && framework !== undefined
					? getHostComponentRewriter(framework)
					: undefined;
			const hasHostUsage =
				hasTargetComponentUsage ||
				(binding !== undefined &&
					tag !== undefined &&
					framework !== undefined &&
					rewriter !== undefined &&
					rewriter.rewrite({
						source,
						file: options.file,
						binding,
						tag,
						framework,
						classExpression: binding,
					}).changed);
			if (
				!hasHostUsage &&
				program.source?.subject !== undefined &&
				targetPolicy?.standaloneHostRepresentation !== undefined &&
				targetAdapter.capabilities.capabilities.components !== AdapterCapabilityLevelTag.Unsupported
			) {
				// A target may preserve an unused styled subject as its own component
				// factory even when its host-bound representation is a class. Select the
				// standalone contract before deciding whether a class wrapper is needed.
				hostRepresentation = targetPolicy.standaloneHostRepresentation;
			}
			if (
				hostRepresentation === StyleHostRepresentationKind.Class &&
				targetComponentPreview !== undefined &&
				targetComponentPreview.residuals.length > 0
			) {
				const componentResiduals = targetComponentPreview.residuals;
				const detail = componentResiduals
					.map((residual) => residual.hint ?? residual.kind)
					.join("; ");
				skipped++;
				residuals.push(...componentResiduals);
				outcomes.push({
					sourceStart: match.start,
					sourceText: match.sourceText,
					outcome: StyleMigrationOutcome.Residual,
					representation: targetRepresentationKind,
					detail,
				});
				edits.push(
					skipMarkerEdit(
						match.start,
						migrationSkipMarkerText(
							{
								marker,
								sourceAdapter: sourceAdapter.id,
								targetAdapter: targetAdapter.id,
								loweringResiduals: componentResiduals,
							},
							"embedded-code",
						),
					),
				);
				continue;
			}
			const standaloneExport =
				binding === undefined &&
				tag !== undefined &&
				framework !== undefined &&
				getHostComponentRewriter(framework)?.rewriteStandalone !== undefined &&
				support.isStandaloneDefaultExport(source, match.start);
			const frameworkWrapper =
				hasFunctionDynamic &&
				binding !== undefined &&
				tag !== undefined &&
				(framework === BuiltinHostFramework.Solid ||
					framework === BuiltinHostFramework.Vue ||
					framework === BuiltinHostFramework.React ||
					framework === BuiltinHostFramework.Preact) &&
				((targetAdapter.migration?.targetPolicy?.standaloneHostRepresentation ??
					hostRepresentation) === StyleHostRepresentationKind.Class ||
					hasHostUsage);
			const standaloneRepresentation =
				targetAdapter.migration?.targetPolicy?.standaloneHostRepresentation ?? hostRepresentation;
			if (standaloneExport || frameworkWrapper) {
				emittedHostRepresentation = standaloneExport
					? standaloneRepresentation
					: hostRepresentation;
				targetHostProjection = emittedHostRepresentation === StyleHostRepresentationKind.Class;
				if (targetHostProjection)
					program = { ...program, source: { ...program.source, subject: undefined } };
				if (frameworkWrapper)
					loweringResiduals = loweringResiduals.filter(
						(residual) =>
							residual.kind !== SwapResidualKindTag.Dynamic &&
							residual.kind !== SwapResidualKindTag.FunctionDynamic &&
							residual.kind !== StyleProgramResidualKindTag.DynamicCustomProperty,
					);
				if (frameworkWrapper)
					program = {
						...program,
						residuals: program.residuals.filter(
							(residual) =>
								residual.kind !== SwapResidualKindTag.Dynamic &&
								residual.kind !== SwapResidualKindTag.FunctionDynamic &&
								residual.kind !== StyleProgramResidualKindTag.DynamicCustomProperty,
						),
					};
				if (
					frameworkWrapper &&
					binding !== undefined &&
					tag !== undefined &&
					framework !== undefined &&
					hostRepresentation === StyleHostRepresentationKind.Class
				) {
					pendingComponentDeclarationRewrites.set(index, {
						binding,
						tag,
						framework,
						file: options.file,
						...(sourceSubjectAttrs === undefined ? {} : { attrsExpression: sourceSubjectAttrs }),
						...(DynamicClassHost.styleExpression(carrierResiduals, "props") === undefined
							? {}
							: {
									styleExpression: DynamicClassHost.styleExpression(carrierResiduals, "props"),
								}),
					});
				}
			}
			const residualsCanUseHostLowering = program.residuals.every(
				(residual) =>
					residual.kind === SwapResidualKindTag.Dynamic ||
					(residual.kind === SwapResidualKindTag.FunctionDynamic && hasFunctionDynamic),
			);
			const dynamicClassSubjectProjection =
				(hasDynamic || hasDynamicCarrier) &&
				!hasFunctionDynamic &&
				program.source?.subject !== undefined &&
				binding !== undefined &&
				tag !== undefined &&
				framework !== undefined &&
				hostRepresentation === StyleHostRepresentationKind.Class &&
				targetRepresentationKind === StyleRepresentationKind.CustomProperty &&
				DynamicClassHost.styleExpression(carrierResiduals) !== undefined &&
				getHostComponentRewriter(framework)?.rewriteDeclaration !== undefined;
			if (dynamicClassSubjectProjection) {
				// A scalar dynamic value can still be static CSS: the target class
				// contains var(--yumcss-dynamic-*), while the generated wrapper
				// binds that variable from the original lexical expression. Keep the
				// component value a component; never assign a class string to Card.
				emittedHostRepresentation = hostRepresentation;
				targetHostProjection = true;
				program = {
					...program,
					source: {
						...program.source,
						subject: undefined,
						...(targetPolicy?.handlesFrameworkSemantics === true ? { framework: undefined } : {}),
					},
				};
				pendingComponentDeclarationRewrites.set(index, {
					binding,
					tag,
					framework,
					file: options.file,
					...(sourceSubjectAttrs === undefined ? {} : { attrsExpression: sourceSubjectAttrs }),
					styleExpression: DynamicClassHost.styleExpression(carrierResiduals),
				});
			}
			if (
				hasTargetComponentUsage &&
				(!hasDynamic || targetPolicy?.handlesDynamicComponentValues === true) &&
				!hasDynamicCarrier &&
				!hasFunctionDynamic &&
				residualsCanUseHostLowering
			) {
				emittedHostRepresentation = hostRepresentation;
				targetComponentProjection = true;
				program = {
					...program,
					source: {
						...program.source,
						subject: undefined,
						...(targetPolicy?.handlesFrameworkSemantics === true ? { framework: undefined } : {}),
					},
				};
			} else if (
				targetComponentPreview?.residuals.length !== undefined &&
				targetComponentPreview.residuals.length > 0
			) {
				// A target-owned component contract may reject a source behavior that
				// the generic intrinsic rewrite cannot preserve. Keep both the styled
				// declaration and its JSX uses intact when that preview rejects it.
			} else if (
				standaloneExport ||
				hostRepresentation === StyleHostRepresentationKind.Component ||
				binding === undefined ||
				tag === undefined ||
				framework === undefined ||
				rewriter === undefined
			) {
				// Leave the subject in the program so the target capability contract
				// blocks unsafe class-string conversion.
			} else {
				const preview = rewriter.rewrite({
					source,
					file: options.file,
					binding,
					tag,
					framework,
					classExpression: binding,
				});
				const rewriteKey = `${binding}:${tag}:${framework}`;
				if (
					!dynamicClassSubjectProjection &&
					preview.residuals.length === 0 &&
					residualsCanUseHostLowering &&
					!hasFunctionDynamic
				) {
					program = {
						...program,
						residuals: hasDynamic
							? program.residuals.filter(
									(residual) =>
										residual.kind !== SwapResidualKindTag.Dynamic &&
										residual.kind !== SwapResidualKindTag.FunctionDynamic,
								)
							: program.residuals,
						source: {
							...program.source,
							subject: undefined,
							...(targetAdapter.migration?.targetPolicy?.handlesFrameworkSemantics === true
								? { framework: undefined }
								: {}),
						},
					};
					if (!componentRewriteKeys.has(rewriteKey)) {
						emittedHostRepresentation = hostRepresentation;
						targetHostProjection = hostRepresentation === StyleHostRepresentationKind.Class;
						componentRewriteKeys.add(rewriteKey);
						componentRewrites.push({
							binding,
							tag,
							framework,
							file: options.file,
							classExpression: hasDynamic ? `${binding}.class` : binding,
							...(hasDynamic ? { styleExpression: `${binding}.style` } : {}),
							source,
						});
					}
				} else if (
					preview.residuals.length > 0 &&
					getHostComponentRewriter(framework)?.rewriteDeclaration !== undefined &&
					program.source?.subject !== undefined
				) {
					// A styled subject with no local JSX use still has component
					// semantics. Lower the style to the target's class carrier and
					// schedule the shared host declaration rewrite; assigning a class
					// expression directly to `Card` would silently change its public
					// value from a component to a string.
					emittedHostRepresentation = hostRepresentation;
					targetHostProjection = hostRepresentation === StyleHostRepresentationKind.Class;
					program = {
						...program,
						source: {
							...program.source,
							subject: undefined,
							...(targetPolicy?.handlesFrameworkSemantics === true ? { framework: undefined } : {}),
						},
					};
					pendingComponentDeclarationRewrites.set(index, {
						binding,
						tag,
						framework,
						file: options.file,
						...(sourceSubjectAttrs === undefined ? {} : { attrsExpression: sourceSubjectAttrs }),
						...(DynamicClassHost.styleExpression(loweringResiduals, "props") === undefined
							? {}
							: {
									styleExpression: DynamicClassHost.styleExpression(loweringResiduals, "props"),
								}),
					});
				}
			}
		}
		const report = inspectAdapterCapabilities(targetAdapter.capabilities, program, mode);
		const resolvedCapabilities = new Set([
			...(lowering.resolvedCapabilities ?? []),
			...representationCapabilities,
		]);
		if (targetComponentProjection) {
			resolvedCapabilities.add("components");
			if (targetPolicy?.handlesFrameworkSemantics === true)
				resolvedCapabilities.add("framework-semantics");
		}
		const effectiveReport =
			resolvedCapabilities.size === 0
				? report
				: {
						...report,
						blockers: report.blockers.filter(
							(issue) => !resolvedCapabilities.has(issue.capability),
						),
						convertible: report.blockers.every(
							(issue) => resolvedCapabilities.has(issue.capability) === true,
						),
					};
		reports.push(effectiveReport);
		const unpreservedSemanticResiduals = [...program.residuals, ...loweringResiduals].filter(
			(residual) => residual.preserved !== true,
		);
		if (!effectiveReport.convertible || unpreservedSemanticResiduals.length > 0) {
			skipped++;
			outcomes.push({
				sourceStart: match.start,
				sourceText: match.sourceText,
				outcome: StyleMigrationOutcome.Residual,
				representation: targetRepresentationKind,
				detail:
					effectiveReport.blockers.length > 0
						? "target capability has no validated representation"
						: "semantic residual remains after lowering",
			});
			residuals.push(
				...program.residuals,
				...(effectiveReport.blockers.length === 0
					? []
					: [
							{
								kind: StyleProgramResidualKindTag.Capability,
								text: match.sourceText,
								hint: effectiveReport.blockers
									.map((issue) => `${issue.capability}: ${issue.detail}`)
									.join("; "),
							},
						]),
				...loweringResiduals,
			);
			edits.push(
				skipMarkerEdit(
					match.start,
					migrationSkipMarkerText(
						{
							marker,
							sourceAdapter: sourceAdapter.id,
							targetAdapter: targetAdapter.id,
							parseResiduals: program.residuals,
							loweringResiduals,
							blockers: effectiveReport.blockers,
							availableRepresentations: lowering.availableRepresentations,
						},
						"embedded-code",
					),
				),
			);
			continue;
		}
		residuals.push(...loweringResiduals);
		const emitContext = {
			file: options.file,
			sourceText: source,
			config: targetConfig,
			sourceConfig: config,
			mode,
			capability: effectiveReport,
			loweringResiduals: carrierResiduals,
			index,
			document,
			sourceModules: sourceOwnership.modules,
			sourceModuleMatchers: sourceOwnership.matchers,
			meta: options.meta,
			project: options.project,
			tokenReferenceFormat: options.tokenReferenceFormat,
			host: {
				...(bindingBeforeMatch === undefined ? {} : { binding: bindingBeforeMatch }),
				...(hostFramework === undefined ? {} : { framework: hostFramework }),
				...(sourceSubjectDiscarded ? {} : sourceSubject ? { subject: sourceSubject } : {}),
				...(emittedHostRepresentation === undefined
					? {}
					: { representation: emittedHostRepresentation }),
				...(targetRepresentationKind === lowering.representation
					? {}
					: { representationKind: targetRepresentationKind }),
			},
		};
		const emissionProgram =
			targetAdapter.tokenPolicy?.preserve(program, emitContext) ??
			materializeSourceTokenValues(program);
		const emitted = targetAdapter.emit(emissionProgram, emitContext);
		if (emitted.text.trim() === "") {
			const emptyEmission = {
				kind: "emission-empty",
				text: match.sourceText,
				hint: "target adapter produced no representable output",
			} as const;
			skipped++;
			outcomes.push({
				sourceStart: match.start,
				sourceText: match.sourceText,
				outcome: StyleMigrationOutcome.Residual,
				representation: targetRepresentationKind,
				detail: emptyEmission.hint,
			});
			residuals.push(emptyEmission, ...emitted.residuals);
			edits.push(
				skipMarkerEdit(
					match.start,
					migrationSkipMarkerText(
						{
							marker,
							sourceAdapter: sourceAdapter.id,
							targetAdapter: targetAdapter.id,
							loweringResiduals: [emptyEmission, ...emitted.residuals],
							availableRepresentations: lowering.availableRepresentations,
						},
						"embedded-code",
					),
				),
			);
			continue;
		}
		// Preserve target-owned residuals in the public report as well as in
		// validation. A failed validation is an aggregate consequence; it must
		// not hide the precise semantic reason emitted by the target adapter.
		residuals.push(...emitted.residuals);
		residuals.push(...(emitted.preservedResiduals ?? []));
		const emittedForValidation = MigrationOutput.validationSource(emitted.text, program);
		// A portable artifact emission already carries its semantic program from
		// the registry. Reparsing the TS carrier through the target parser would
		// only fabricate parse residuals for valid emitted source.
		const semanticArtifactEmission =
			emitted.semantic !== undefined &&
			(targetRepresentationKind === StyleRepresentationKind.PortableArtifact ||
				(emitted.generatedFiles?.length ?? 0) > 0);
		const reparsed = semanticArtifactEmission
			? undefined
			: targetAdapter.parse(emittedForValidation, {
					file: options.file,
					source: emittedForValidation,
					root: options.root,
					config: targetConfig,
					targetId: targetAdapter.id,
					readFile,
					sourceModules: targetOwnership.modules,
					sourceModuleMatchers: targetOwnership.matchers,
					sourceModuleSemanticMatchers: targetOwnership.semanticMatchers,
					meta: options.meta,
					document,
					semantic: options.semantic,
				});
		const targetProgram = semanticArtifactEmission
			? emitted.semantic
			: (emitted.semantic ??
				(reparsed!.matches.length === 0
					? program
					: styleProgramFromRules(
							reparsed!.matches.flatMap((candidate) => candidate.program.rules),
							{
								source: program.source,
								residuals: reparsed!.residuals,
								canonicalization: program.canonicalization,
							},
						)));
		const validation = targetAdapter.validate(emitted.semantic ?? program, targetProgram, [
			...emitted.residuals,
			...(reparsed === undefined
				? []
				: reparsed.residuals.filter((residual) => !preservedResidualKinds.has(residual.kind))),
		]);
		validations.push(validation);
		if (!validation.valid) {
			skipped++;
			outcomes.push({
				sourceStart: match.start,
				sourceText: match.sourceText,
				outcome: StyleMigrationOutcome.Residual,
				representation: targetRepresentationKind,
				detail: validation.differences.join("; "),
			});
			residuals.push({
				kind: "validation",
				text: emitted.text,
				hint: validation.differences.join("; "),
			});
			edits.push(
				skipMarkerEdit(
					match.start,
					migrationSkipMarkerText(
						{
							marker,
							sourceAdapter: sourceAdapter.id,
							targetAdapter: targetAdapter.id,
							loweringResiduals: [
								...emitted.residuals,
								{
									kind: "validation",
									text: emitted.text,
									hint: validation.differences.join("; "),
								},
							],
						},
						"embedded-code",
					),
				),
			);
			continue;
		}
		if (
			targetComponentProjection &&
			program.source?.subject === undefined &&
			bindingBeforeMatch !== undefined &&
			program.source?.framework === undefined &&
			sourceSubject !== undefined
		) {
			const tag = componentTagForSubject(sourceSubject);
			const framework = hostFramework;
			if (tag !== undefined && framework !== undefined && hostRepresentation !== undefined)
				targetComponentRewrites.push({
					program,
					binding: bindingBeforeMatch,
					framework,
					sourceFramework: sourceHostFramework,
					...(sourceSubjectAttrs === undefined ? {} : { attrsExpression: sourceSubjectAttrs }),
					tag,
					emittedExpression: emitted.text,
					representation: hostRepresentation,
				});
		}
		if (
			targetAdapter.migration?.targetPolicy?.rewriteHost !== undefined &&
			!targetComponentProjection &&
			!targetHostProjection &&
			hasHostContext &&
			emittedHostRepresentation !== undefined &&
			program.source?.subject === undefined &&
			(program.source?.hostOpenTag === undefined ||
				targetAdapter.migration.targetPolicy.handlesSourceHostAttributes === true)
		) {
			targetHostRewrites.push({
				program,
				emittedExpression: emitted.text,
				sourceModules: sourceOwnership.modules,
				representation: emittedHostRepresentation,
				representationKind: targetRepresentationKind,
				residuals: carrierResiduals,
				...(bindingBeforeMatch === undefined ? {} : { binding: bindingBeforeMatch }),
				...(hostFramework === undefined ? {} : { framework: hostFramework }),
				...(sourceHostFramework === undefined ? {} : { sourceFramework: sourceHostFramework }),
			});
		}
		collectGeneratedFiles(emitted.generatedFiles);
		for (const statement of emitted.imports ?? []) imports.add(statement);
		for (const statement of emitted.generatedStatements ?? []) generatedStatements.add(statement);
		if (emitted.dependencies !== undefined) dependencies.push(emitted.dependencies);
		residuals.push(...emitted.residuals);
		const declarationRewrite = pendingComponentDeclarationRewrites.get(index);
		if (declarationRewrite !== undefined) {
			const classExpression = support.classExpressionFromEmission(emitted.text);
			if (classExpression === undefined) {
				residuals.push({
					kind: "host-framework",
					text: declarationRewrite.binding,
					hint: "converted styled subject declaration has no extractable class expression",
				});
			} else {
				componentDeclarationRewrites.set(index, {
					...declarationRewrite,
					source,
					classExpression,
					...(emitted.componentExpression === true ? { componentExpression: true } : {}),
				});
			}
		}
		if (
			hasTargetHostPort(targetAdapter) &&
			program.source?.subject === undefined &&
			program.source?.framework !== undefined &&
			support.tagForStandalone(source, match.start) !== undefined &&
			support.isStandaloneDefaultExport(source, match.start)
		) {
			const tag = support.tagForStandalone(source, match.start);
			const rewriter =
				tag === undefined ? undefined : getHostComponentRewriter(program.source.framework);
			if (tag !== undefined && rewriter?.rewriteStandalone !== undefined) {
				standaloneComponentRewrites.push({
					source,
					tag,
					framework: program.source.framework,
					classExpression: emitted.text,
					emittedExpression: emitted.text,
				});
			}
		}
		if (dynamicCarrier !== undefined) {
			dynamicRewrites.push({
				...dynamicCarrier,
				expression: emitted.text,
			});
		}
		const emittedBinding = bindingBeforeMatch;
		if (emittedBinding !== undefined) convertedBindings.add(emittedBinding);
		if (hostRepresentation !== undefined) convertedHostRepresentations.add(hostRepresentation);
		if (hostFramework !== undefined) convertedHostFrameworks.add(hostFramework);
		const deferSourceHostReplacement =
			targetAdapter.migration?.targetPolicy?.handlesSourceHostAttributes === true &&
			targetAdapter.migration.targetPolicy.rewriteHost !== undefined &&
			program.source?.hostOpenTag === match.sourceText &&
			(program.source.hostStyleAttributes?.length ?? 0) > 0;
		if (!deferSourceHostReplacement)
			edits.push({
				start: match.start,
				end: match.end,
				text: support.hostClassExpression(source, match.start, match.end, emitted.text),
			});
		const closingEdit = canonicalSourceHostClosingEdit(source, options.file, program);
		if (closingEdit !== undefined) edits.push(closingEdit);
		converted++;
		const successfulRepresentation = targetRepresentationKind;
		const emissionDetail = emitted.emissionDecisions
			?.map((decision) => `${decision.property}: ${decision.representation} (${decision.reason})`)
			.join("; ");
		outcomes.push({
			sourceStart: match.start,
			sourceText: match.sourceText,
			outcome:
				successfulRepresentation === StyleRepresentationKind.PortableArtifact
					? StyleMigrationOutcome.PortableArtifact
					: StyleProgramAnalysis.hasDynamic(program) ||
						  hasDynamicCarrier ||
						  dynamicCarrier !== undefined
						? StyleMigrationOutcome.HostRuntime
						: successfulRepresentation === StyleRepresentationKind.Static
							? StyleMigrationOutcome.Static
							: StyleMigrationOutcome.TargetNative,
			representation: successfulRepresentation,
			...(emissionDetail === undefined || emissionDetail === "" ? {} : { detail: emissionDetail }),
		});
	}
	const appliedEdits = withoutDuplicateSkipMarkers(source, edits, marker);
	const appliedSkipMarkerEdits = appliedEdits.filter(
		(edit) => edit.start === edit.end && edit.text.includes(marker),
	);
	const edited = SourcePass.applyEdits(source, appliedEdits);
	let runtimeEdited = edited;
	let needsCx = false;
	for (const request of targetHostRewrites) {
		const rewrite = targetAdapter.migration?.targetPolicy?.rewriteHost?.({
			source,
			code: runtimeEdited,
			file: options.file,
			targetId: targetAdapter.id,
			...request,
		});
		if (rewrite === undefined) continue;
		runtimeEdited = rewrite.code;
		for (const statement of rewrite.imports ?? []) imports.add(statement);
		for (const module of rewrite.removeSourceModules ?? []) sourceModulesToRemove.add(module);
		for (const tag of rewrite.demotedFactoryHosts ?? []) {
			// The host rewrite reports the qualified tag it demoted; only the
			// factory namespace is an import specifier candidate.
			demotedFactoryHosts.add(tag.split(".")[0] ?? tag);
		}
		residuals.push(...rewrite.residuals);
	}
	for (const request of targetComponentRewrites) {
		const rewrite = targetAdapter.migration?.targetPolicy?.rewriteComponent?.({
			phase: "rewrite",
			source,
			code: runtimeEdited,
			file: options.file,
			targetId: targetAdapter.id,
			...request,
		});
		if (rewrite === undefined) continue;
		runtimeEdited = rewrite.code;
		for (const statement of rewrite.imports ?? []) imports.add(statement);
		residuals.push(...rewrite.residuals);
	}
	for (const request of dynamicRewrites) {
		const rewritten =
			request.binding === undefined
				? rewriteDynamicExpressionCarrier(
						runtimeEdited,
						request.expression,
						request.framework,
						options.file,
					)
				: rewriteDynamicCarrier(runtimeEdited, request.binding, request.framework, options.file);
		if (rewritten.residuals.length > 0) {
			residuals.push(...rewritten.residuals);
			continue;
		}
		runtimeEdited = rewritten.code;
		needsCx ||= rewritten.needsCx;
	}
	for (const request of componentRewrites) {
		const rewriter = getHostComponentRewriter(request.framework);
		if (rewriter === undefined) continue;
		const rewritten = rewriter.rewrite({ ...request, source: runtimeEdited });
		if (rewritten.residuals.length > 0) {
			residuals.push(...rewritten.residuals);
			continue;
		}
		runtimeEdited = rewritten.code;
		needsCx ||= rewritten.needsCx;
		for (const statement of rewritten.imports ?? []) imports.add(statement);
	}
	for (const request of componentDeclarationRewrites.values()) {
		const rewriter = getHostComponentRewriter(request.framework);
		if (rewriter?.rewriteDeclaration === undefined) continue;
		const rewritten = rewriter.rewriteDeclaration({
			...request,
			source: runtimeEdited,
		});
		if (rewritten.residuals.length > 0) {
			residuals.push(...rewritten.residuals);
			continue;
		}
		runtimeEdited = rewritten.code;
		needsCx ||= rewritten.needsCx;
		for (const statement of rewritten.imports ?? []) imports.add(statement);
	}
	for (const request of standaloneComponentRewrites) {
		const rewriter = getHostComponentRewriter(request.framework);
		if (rewriter?.rewriteStandalone === undefined) continue;
		const rewritten = rewriter.rewriteStandalone({
			source: runtimeEdited,
			file: options.file,
			tag: request.tag,
			framework: request.framework,
			classExpression: request.emittedExpression,
		});
		if (rewritten.residuals.length > 0) {
			residuals.push(...rewritten.residuals);
			continue;
		}
		runtimeEdited = rewritten.code;
		needsCx ||= rewritten.needsCx;
		for (const statement of rewritten.imports ?? []) imports.add(statement);
	}
	if (needsCx) {
		runtimeEdited = support.ensureGeneratedStatement(
			runtimeEdited,
			'import { createCx } from "yumcss/cx";',
			options.file,
		);
		runtimeEdited = support.ensureGeneratedStatement(
			runtimeEdited,
			"const cx = createCx();",
			options.file,
		);
	}
	const rewrite = sourceAdapter.migration?.rewrite?.({
		source,
		code: runtimeEdited,
		file: options.file,
		targetId: targetAdapter.id,
		...(convertedHostRepresentations.size === 1
			? { targetHostRepresentation: [...convertedHostRepresentations][0] }
			: {}),
		...(convertedHostFrameworks.size === 1
			? { targetHostFramework: [...convertedHostFrameworks][0] }
			: {}),
		...(targetAdapter.migration?.targetPolicy?.projectNamedStyleUse === undefined
			? {}
			: { projectNamedStyleUse: targetAdapter.migration.targetPolicy.projectNamedStyleUse }),
		sourceConfig: config,
		...(options.project === undefined ? {} : { project: options.project }),
		convertedBindings,
		complete: skipped === 0 && residuals.length === 0,
	});
	if (rewrite !== undefined) {
		runtimeEdited = rewrite.code;
		for (const statement of rewrite.imports ?? []) imports.add(statement);
		residuals.push(...rewrite.residuals);
		if (rewrite.preserveSource === true) {
			const blockedResiduals =
				residuals.length > 0
					? residuals
					: [
							{
								kind: "host-framework",
								text: source,
								hint: "adapter finalization could not preserve the whole source document",
							},
						];
			runtimeEdited =
				renderSkipMarker(
					0,
					migrationSkipMarkerText(
						{
							marker,
							sourceAdapter: sourceAdapter.id,
							targetAdapter: targetAdapter.id,
							loweringResiduals: blockedResiduals,
						},
						"document",
					),
				) + source;
			converted = 0;
			skipped = Math.max(1, skipped);
			outputExtension = undefined;
			moduleFileOutputExtension = undefined;
			moduleFileRenameChanges.clear();
			imports.clear();
			generatedStatements.clear();
			generatedFiles.clear();
			sourceModulesToRemove.clear();
			demotedFactoryHosts.clear();
			convertedBindings.clear();
			convertedHostRepresentations.clear();
			convertedHostFrameworks.clear();
			dependencies.length = 0;
			validations.length = 0;
			loweringPlans.length = 0;
			outcomes.length = 0;
			outcomes.push({
				sourceStart: 0,
				sourceText: source,
				outcome: StyleMigrationOutcome.Residual,
				representation: StyleRepresentationKind.Residual,
				detail: "target host projection preserved the original document",
			});
			needsCx = false;
		}
		for (const handled of rewrite.preserveSource === true ? [] : (rewrite.handledResiduals ?? [])) {
			converted++;
			for (let index = residuals.length - 1; index >= 0; index--) {
				const residual = residuals[index];
				if (
					residual?.kind === handled.kind &&
					residual.text === handled.text &&
					residual.hint === handled.hint
				)
					residuals.splice(index, 1);
			}
			for (let index = outcomes.length - 1; index >= 0; index--) {
				const outcome = outcomes[index];
				if (
					outcome?.outcome === StyleMigrationOutcome.Residual &&
					outcome.sourceText === handled.text
				) {
					outcomes.splice(index, 1);
					skipped = Math.max(0, skipped - 1);
				}
			}
		}
	}
	const documentProgram = parsed.matches[0]?.program;
	const documentSourceFramework =
		documentProgram === undefined
			? undefined
			: support.frameworkForHost(options.file, document, options.semantic, documentProgram);
	const documentConversion = hostFrameworkConversion(
		targetAdapter.migration?.targetPolicy,
		documentSourceFramework,
		documentProgram === undefined
			? { file: options.file, source, program: styleProgramFromRules([]) }
			: { file: options.file, source, program: documentProgram },
	);
	if (
		documentConversion?.rewriteDocument !== undefined &&
		documentSourceFramework !== undefined &&
		documentProgram !== undefined &&
		converted > 0 &&
		skipped === 0 &&
		residuals.length === 0
	) {
		const targetFramework = documentConversion.to;
		const documentRewrite = documentConversion.rewriteDocument({
			source,
			code: runtimeEdited,
			file: options.file,
			targetId: targetAdapter.id,
			sourceFramework: documentSourceFramework,
			targetFramework,
			convertedBindings,
		});
		if (documentRewrite.residuals.length > 0) {
			residuals.push(...documentRewrite.residuals);
			runtimeEdited =
				renderSkipMarker(
					0,
					migrationSkipMarkerText(
						{
							marker,
							sourceAdapter: sourceAdapter.id,
							targetAdapter: targetAdapter.id,
							loweringResiduals: documentRewrite.residuals,
						},
						"document",
					),
				) + source;
			converted = 0;
			skipped = 1;
			imports.clear();
		} else {
			runtimeEdited = documentRewrite.code;
			outputExtension = documentRewrite.outputExtension;
			for (const statement of documentRewrite.imports ?? []) imports.add(statement);
		}
	}
	// A generated artifact is part of the same atomic migration as its source
	// module. Invalid paths or conflicting contents therefore preserve the
	// original module instead of producing a partially migrated project.
	if (generatedFileResiduals.length > 0) {
		residuals.push(...generatedFileResiduals);
		runtimeEdited =
			renderSkipMarker(
				0,
				migrationSkipMarkerText(
					{
						marker,
						sourceAdapter: sourceAdapter.id,
						targetAdapter: targetAdapter.id,
						loweringResiduals: generatedFileResiduals,
					},
					"document",
				),
			) + source;
		converted = 0;
		skipped = Math.max(1, skipped);
		imports.clear();
		generatedFiles.clear();
		outputExtension = undefined;
	}
	if (converted > 0 && outputExtension === undefined)
		outputExtension = jsxOutputExtension(
			options.file,
			[runtimeEdited, ...generatedStatements].join("\n"),
		);
	// Prune only source bindings that are no longer referenced. This is safe even
	// when another match remains residual: used Chakra/Panda bindings stay in the
	// file, while dead layout imports do not keep the old runtime surface alive.
	let code = runtimeEdited;
	// A module the source adapter removes for this target goes entirely once the
	// migration is complete: its import-time effect served only the source styles.
	const completelyRemovedSourceModules =
		converted > 0 && skipped === 0 && residuals.length === 0
			? [...adapterSourceModulesToRemove, ...sourceModulesToRemove]
			: [];
	const isCompletelyRemovedSourceModule = (moduleSpecifier: string): boolean =>
		completelyRemovedSourceModules.some(
			(removed) => moduleSpecifier === removed || moduleSpecifier.startsWith(`${removed}/`),
		);
	if (converted > 0) {
		code = MigrationOutput.removeSourceImports(code, {
			modules: [...sourceModulesForRemoval, ...sourceModulesToRemove],
			moduleMatchers: sourceOwnership.matchers,
			reservedBindings: support.generatedBindings(imports),
			sideEffectFreeModules: sourceOwnership.sideEffectFreeModules,
			sideEffectFreeMatchers: [
				...(sourceOwnership.sideEffectFreeMatchers ?? []),
				isCompletelyRemovedSourceModule,
			],
			file: support.fileWithExtension(options.file, outputExtension),
		});
	}
	if (converted > 0 && skipped === 0 && residuals.length === 0) {
		code = MigrationOutput.removeNamedImportSpecifiers(
			code,
			[...sourceModulesForRemoval, ...sourceModulesToRemove],
			["css", "createCss", "createUnsafeCss", "createRuntimeCss"],
		);
		if (
			imports.has('import { createUnsafeCss } from "yumcss/unsafe/css";') ||
			imports.has('import { createRuntimeCss } from "yumcss/css/runtime";')
		)
			code = MigrationOutput.removeNamedImportSpecifiers(code, sourceModulesForRemoval, ["css"]);
		// A demoted factory-qualified host no longer references its factory
		// namespace; its import would make the emitted module import an API the
		// target dialect never calls.
		code = MigrationOutput.removeUnreferencedImportSpecifiers(code, [...demotedFactoryHosts]);
	}
	const targetUsesYumCSSCss =
		imports.has('import { createUnsafeCss } from "yumcss/unsafe/css";') ||
		imports.has('import { createRuntimeCss } from "yumcss/css/runtime";');
	const sourceCssSurvives =
		converted > 0 &&
		targetUsesYumCSSCss &&
		!sourceImportsBinding(code, "css", targetOwnership.modules, targetOwnership.matchers) &&
		sourceImportsBinding(code, "css", sourceOwnership.modules, sourceOwnership.matchers);
	const originalUsesGeneratedCssAlias = /\b(?:targetCss|pwCss)\d*\b/u.test(source);
	const hasOtherCssBinding =
		sourceImportsBinding(code, "css", [], [() => true]) || hasLocalCssBinding(code);
	if (converted > 0 && skipped === 0 && residuals.length === 0) {
		const generatedTargetBinding =
			/\b(?:const|let|var)\s+(targetCss\d*|pwCss\d*)\s*=\s*createUnsafeCss\(|\bcss\s+as\s+(targetCss\d*|pwCss\d*)\b/u.exec(
				[code, ...imports, ...generatedStatements].join("\n"),
			);
		const binding = generatedTargetBinding?.[1] ?? generatedTargetBinding?.[2];
		if (
			binding !== undefined &&
			!sourceCssSurvives &&
			!hasOtherCssBinding &&
			!originalUsesGeneratedCssAlias
		) {
			const canonical = canonicalizeGeneratedCssBinding(
				{ text: code, imports: [...imports] },
				binding,
			);
			code = canonical.text;
			imports.clear();
			for (const statement of canonical.imports) imports.add(statement);
			const canonicalStatements = canonicalizeGeneratedCssBinding(
				{ text: "", imports: [...generatedStatements] },
				binding,
			);
			generatedStatements.clear();
			for (const statement of canonicalStatements.imports) generatedStatements.add(statement);
		}
	}
	if (imports.has('import { createRuntimeCss } from "yumcss/css/runtime";')) {
		const runtimeUsesSameBinding = [...imports].some((statement) =>
			runtimeCssBindingPattern.test(statement),
		);
		if (runtimeUsesSameBinding) {
			imports.delete('import { createUnsafeCss } from "yumcss/unsafe/css";');
			for (const statement of imports)
				if (generatedCssBindingPattern.test(statement)) imports.delete(statement);
		}
		// Keep the extracted `css` lane when the runtime carrier has its own
		// binding. Remove only a legacy same-name initializer after a complete
		// migration, where retaining it would redeclare that local.
		if (converted > 0 && skipped === 0 && residuals.length === 0 && runtimeUsesSameBinding)
			code = MigrationOutput.removeGeneratedStatements(code, ["const css = createUnsafeCss();"]);
	}
	if (converted > 0 && skipped === 0 && residuals.length === 0 && !targetUsesYumCSSCss)
		code = MigrationOutput.removeGeneratedStatements(code, ["const css = createUnsafeCss();"]);
	const outputFile = support.fileWithExtension(options.file, outputExtension);
	for (const statement of generatedStatements)
		code = support.ensureGeneratedStatement(code, statement, outputFile);
	for (const statement of MigrationOutput.consolidateImports(imports))
		code = support.ensureGeneratedStatement(code, statement, outputFile);
	if (sourceCssSurvives) {
		code = normalizeSourceCssBinding(code, sourceOwnership.modules, sourceOwnership.matchers);
		const generatedTargetBinding =
			/\b(?:const|let|var)\s+(targetCss\d*|pwCss\d*)\s*=\s*createUnsafeCss\(|\bcss\s+as\s+(targetCss\d*|pwCss\d*)\b/u.exec(
				code,
			);
		const binding = generatedTargetBinding?.[1] ?? generatedTargetBinding?.[2];
		if (
			binding !== undefined &&
			!sourceImportsBinding(code, "css", [], [() => true]) &&
			!hasLocalCssBinding(code) &&
			!originalUsesGeneratedCssAlias
		)
			code = canonicalizeGeneratedCssBinding({ text: code, imports: [] }, binding).text;
	} else {
		const generatedTargetBinding =
			/\b(?:const|let|var)\s+(targetCss\d*|pwCss\d*)\s*=\s*createUnsafeCss\(|\bcss\s+as\s+(targetCss\d*|pwCss\d*)\b/u.exec(
				code,
			);
		const binding = generatedTargetBinding?.[1] ?? generatedTargetBinding?.[2];
		if (
			binding !== undefined &&
			!sourceImportsBinding(code, "css", [], [() => true]) &&
			!hasLocalCssBinding(code) &&
			!originalUsesGeneratedCssAlias
		)
			code = canonicalizeGeneratedCssBinding({ text: code, imports: [] }, binding).text;
		code = code.replace(
			/(?<![$_\p{ID_Continue}\u200c\u200d])css\s+as\s+css(?![$_\p{ID_Continue}\u200c\u200d])/gu,
			"css",
		);
	}
	if (targetAdapter.id === CodemodAdapterId.YumCSS)
		code = simplifyYumCSSStaticStyles(code, outputFile, {
			hoistStaticStyles: options.hoistStaticStyles,
		}).code;
	if (converted > 0 && skipped === 0 && residuals.length === 0)
		for (const edit of appliedSkipMarkerEdits) code = code.replace(edit.text, "");
	if (moduleFileOutputExtension !== undefined) {
		if (converted > 0 && skipped === 0 && residuals.length === 0)
			outputExtension = moduleFileOutputExtension;
		else moduleFileRenameChanges.clear();
	}
	if (converted > 0) {
		const explicitlyRemovedSourceModules = new Set([
			...adapterSourceModulesToRemove,
			...sourceModulesToRemove,
		]);
		const targetOwnsSourceModule = (moduleSpecifier: string): boolean =>
			targetOwnership.modules.includes(moduleSpecifier) ||
			(targetOwnership.matchers ?? []).some((matcher) => matcher(moduleSpecifier));
		const finalSourceModules = [
			...adapterSourceModulesToRemove,
			...sourceOwnership.modules.filter(
				(moduleSpecifier) => !targetOwnsSourceModule(moduleSpecifier),
			),
			...sourceModulesToRemove,
		];
		const finalSourceMatchers = (sourceOwnership.matchers ?? []).map(
			(matcher) => (moduleSpecifier: string) =>
				matcher(moduleSpecifier) &&
				(!targetOwnsSourceModule(moduleSpecifier) ||
					explicitlyRemovedSourceModules.has(moduleSpecifier)),
		);
		// A generated import from a source module (a theme hook the target keeps
		// reading) is cleaned up like any source import: by its references.
		const importsFromSourceModule = (statement: string): boolean => {
			const moduleSpecifier = /\bfrom\s+["']([^"']+)["']/u.exec(statement)?.[1];
			return (
				moduleSpecifier !== undefined &&
				(finalSourceModules.includes(moduleSpecifier) ||
					finalSourceMatchers.some((matcher) => matcher(moduleSpecifier)))
			);
		};
		code = MigrationOutput.removeSourceImports(code, {
			modules: finalSourceModules,
			moduleMatchers: finalSourceMatchers,
			reservedBindings: support.generatedBindings(
				new Set([...imports].filter((statement) => !importsFromSourceModule(statement))),
			),
			sideEffectFreeModules: sourceOwnership.sideEffectFreeModules?.filter(
				(moduleSpecifier) =>
					!targetOwnsSourceModule(moduleSpecifier) ||
					explicitlyRemovedSourceModules.has(moduleSpecifier),
			),
			sideEffectFreeMatchers: [
				...(sourceOwnership.sideEffectFreeMatchers ?? []).map(
					(matcher) => (moduleSpecifier: string) =>
						matcher(moduleSpecifier) &&
						(!targetOwnsSourceModule(moduleSpecifier) ||
							explicitlyRemovedSourceModules.has(moduleSpecifier)),
				),
				isCompletelyRemovedSourceModule,
			],
			file: outputFile,
		});
	}
	code = MigrationOutput.removeRedundantSideEffectImports(code, outputFile);
	return {
		code,
		...(outputExtension === undefined ? {} : { outputExtension }),
		changed: code !== source,
		converted,
		skipped,
		reports,
		validations,
		dependencies,
		residuals,
		generatedFiles: [...generatedFiles.values()],
		fileChanges: [...moduleFileRenameChanges.values()],
		loweringPlans,
		outcomes,
	};
}

export function createAdapterMigrationEngine(
	ports: AdapterMigrationPorts,
): StyleMigrationImplementation {
	return {
		run: (source, options) => {
			const parseFailure = sourceProgramMaterializationFailure(source, options, ports);
			if (parseFailure !== undefined) return parseFailure;
			return runAdapterMigrationInternal(
				source,
				{
					...options,
					adapterRegistry: options.adapterRegistry ?? ports.adapterRegistry,
				},
				ports,
			);
		},
		runAsync: async (source, options) => {
			const parseFailure = sourceProgramMaterializationFailure(source, options, ports);
			if (parseFailure !== undefined) return parseFailure;
			return runAdapterMigrationAsyncInternal(source, options, ports);
		},
	};
}
