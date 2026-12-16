# Agent guidance — yumcss

For every decision, ask what the best expert in that field would do and why they would reject your current choice; if you can name that reason, don't make the choice. Optimize for what that expert would judge correct, never for what satisfies the stated constraints most cheaply. Every trade-off you take must be stated to the user, never absorbed.

## Measured bundle growth

Bundle budgets are regression guards, not a ban on all growth. A small,
intentional increase is acceptable when a correctness fix or worthwhile
feature justifies it. Measure before and after, keep the default path lean or
opt-in when practical, update the relevant size evidence, and state the
trade-off in the revision and user-facing summary.

## API surface policy (read before proposing features)

The **user-facing API is deliberately frozen**: `tw()` / `css()` / `cx()` /
`createDesignCss` presets, the `ClassNameStrategy` contract, and the codegen
entry points. Do not add new user-facing API surface by default — push back
on proposals, including ones that look small. Rationale: the value
proposition is a minimal API you can hold in your head; every addition taxes
docs, types, size budgets and the parity suites.

What is always welcome (no pushback needed):

- compiler/optimizer work (folding passes, pruning, splitting)
- tooling around the API (codemods, analyze, MCP-free CLIs, lint rules,
  debug tooling, studio/dashboards)
- correctness/perf fixes inside existing APIs
- genuinely worthwhile additions — these exist, but they need a written
  design note first (see plans/) AND an explicit maintainer go-ahead.

Current approved-but-not-built examples of the bar: var-inline strategy
(dynamic values only). Per-page CSS splitting already shipped
(`splitByRoute` / `inlineCritical` on `yumcssExtractVite`) — treat it as part of
the frozen surface now.

Do not retain deprecated aliases, overloads, or compatibility projections for
our own APIs. When an internal contract is replaced, update its callers and
tests in the same revision and delete the superseded name. The flat `SwapIR`
path is an intentional current fast path, not a deprecated API, and must be
preserved as such.

## Interface-first architecture policy

YumCSS is a pivot library, so extensibility is a product requirement, not a
future cleanup. When a domain can have more than one implementation, model it
as a versioned interface plus a registry/factory. Do not make callers know
which concrete module to import or grow a switch statement in a central runner.

- Migration is composed from a source dialect adapter, the semantic IR, and a
  target dialect adapter. A route from X to Y is not a bespoke `XToY` function.
  Systems may expose nested dialect adapters: Panda can register `tw`, `dss`,
  and `css` source dialects under one Panda system adapter, while YumCSS can
  register multiple target dialects under its target adapter.
- Adapter contracts must carry identity, detection, configuration, parse,
  emit, dependencies, capabilities, validation, and lossiness. Adding one
  adapter should mean implementing the interface and registering it, not
  editing every migration branch.
- Scanning is document/language agnostic. A source document contains an id,
  language, content, and source-map metadata; language adapters own parsing and
  AST traversal for TSX, Vue, Svelte, Astro, and future formats. Filesystem
  globbing and file reading are providers, not scanner semantics.
- Backends follow one family contract with many implementations. CSS,
  React Native, OpenTUI, and future targets implement the same backend factory
  and capability protocol. Shared style resolution must depend on the
  interface, never a concrete backend module.
- Prefer cohesive domain objects over bags of unrelated exports. A module that
  has several operations over one concept should expose a scoped interface,
  registry, factory, or class with static utilities. Keep standalone exports
  only for genuinely independent primitives and preserve narrow public
  subpaths.
- Registries are the extension point; unions and maps are derived from the
  registry where possible. Tests must prove that a fake/minimal adapter can be
  registered without changing core orchestration.
- Built-in identity values are `const enum`-backed. Adapter ids, source/target
  dialect ids, pattern ids, plugin ids, token-format ids, backend ids, and
  validator/lowering ids must use exported TypeScript `const enum` tags (or an
  equivalent typed identifier owned by their registry), never repeated raw
  string comparisons or untyped string literals. Keep a literal-union view at
  serialization and authored-source boundaries when ordinary string literals
  must remain assignable; use the enum tag for control flow. Because const
  enums have no runtime object, registries must expose an explicit ordered
  array for iteration instead of `Object.values`. Third-party ids remain
  extensible through a branded identifier factory and the plugin registry.
- Runtime-loaded package entrypoints must not contain TypeScript `enum` syntax
  (including `const enum`) or parameter properties: Node's strip-only loader
  executes Vite/Inspector config imports directly. In those runtime boundaries,
  use an exported `as const` identity object plus its derived union type; this
  is the equivalent typed identifier form and remains fully type-safe.
- Do not leak ecosystem branches into shared orchestration. Code outside an
  owning adapter must not contain checks such as `adapter === "stylex"` or
  `from === "panda"`; adapter-specific behavior is normalized into neutral
  IR metadata or selected through a registry port. Enum values are the only
  allowed identity comparison at the composition boundary.
- This rule is about identities and policies, not authored data. CSS property
  names, CSS values, package specifiers embedded in emitted source, regex
  patterns, diagnostics, and user-authored names may remain strings when they
  are not registry keys or control-flow identities.
- Third-party style adapters use the versioned plugin registry in
  `@yumcss/codemod/swap`; discovery is explicit and injectable, never an
  ambient global scan. A plugin may export one adapter, a plugin object, or an
  adapter collection.
- The source scanner contract is owned by `yumcss/source`. Codemod is only a
  compatibility projection; Vite, analyze, and Panda compiler paths must use
  the same parser/language-selection service rather than reimplementing
  extension checks.
- The Oxlint plugin is a source-shape guard, not a project-config evaluator.
  Its rules must resolve real YumCSS imports (including aliases and
  namespaces) and must ignore unrelated local functions with the same name.
  Configuration-sensitive checks require explicit verified policy input; never
  encode a guessed ecosystem vocabulary as a hardcoded lint allow-list.
- Adapter migration and Panda project migration are staged pipeline domains.
  Concrete parsers/emitters may remain independently owned modules, while
  orchestration policy belongs to the pipeline interface.
- Semantic metadata for themes, composition, runtime context, plugin
  transforms, and framework semantics must travel in the StyleProgram and be
  checked by capability/validator registries; do not encode it only in
  unstructured residual text.
- Project-aware adapters should delegate configuration interpretation to the
  ecosystem's official package when one exists. Resolve optional packages from
  the migrated project's root through an injectable module-loader port, keep
  that path asynchronous, and retain a deterministic source fallback when the
  package or config is unavailable. Official-loader failures must become
  structured diagnostics/residuals; never silently treat an unevaluated
  custom preset as the complete project configuration. Do not bundle optional
  ecosystem packages into YumCSS's runtime dependencies.
- Never create an adapter-owned partial copy of an ecosystem's default utility,
  shorthand, condition, variant, or style-prop vocabulary. Load the effective
  project configuration (including the library's presets/plugins) and derive
  the vocabulary from that result. If the official package/config is
  unavailable, use only a neutral empty vocabulary and preserve or residualize
  the source; a hardcoded fallback that happens to satisfy one corpus is a
  correctness bug.
- Effect 4 is tooling infrastructure, not a YumCSS domain contract. Keep it
  behind internal script-level ports for long-running repository/proof work:
  bounded task batches, cancellation, and Node filesystem/path access may use
  the official `effect` and `@effect/platform-node` services. Do not import
  Effect from `packages/yumcss/src`, runtime/Vite hot paths, pure
  `StyleProgram` transformations, backend renderers, or browser bundles. Do
  not use `effect/unstable/*`; the adapter must remain replaceable by the
  existing synchronous ports.
- Package scripts and workspace dependency operations use the pinned pnpm
  package manager: use `pnpm run` for package scripts and `pnpm exec` for
  installed package binaries. Use the pinned Nub executable only when invoking
  a raw TypeScript script directly, such as `nub scripts/check.ts`; raw
  JavaScript/ESM scripts use Node. Do not add `tsx` or `node --import tsx`.
  `pnpm-lock.yaml` remains the package-manager lockfile. CI must provision
  pnpm before invoking repository scripts. File-language values such as `.tsx`
  and `lang: "tsx"` are source-format metadata and are not tooling references.
- Official config loaders should expose custom design values through the
  neutral `AdapterTokenCatalog` contract when the ecosystem provides them.
  Target policies consume that catalog only after exact, property-aware,
  unique matching; source-specific aliases, presets, CSS variables, and
  runtime theme behavior remain owned by the source adapter. A catalog is
  evidence, not permission to guess: absent or ambiguous values stay literal
  and must remain visible to validation.
- Never add a partial adapter-local catalog of utilities, conditions, or JSX
  style props just to make a fixture convert. If the vocabulary is configurable,
  resolve it from the ecosystem's official loader or generated artifact. If
  that evidence is unavailable or ambiguous, fail closed and preserve the
  source rather than guessing and removing a user prop. A small list is only
  acceptable for a complete, documented fixed syntax contract (such as a
  carrier name or stable shorthand map), not for project-defined vocabulary.
  Every such resolver needs tests for official/default metadata, custom
  metadata, disabled features, and missing metadata.
- Preserve the fast paths: the flat `SwapIR` remains the cheap migration path,
  and backend adapters must not force every call through the richest semantic
  representation when the simple path is sufficient.
- Generated design-system context is exchanged through the versioned
  `yumcss.interop.json` artifact. Codegen owns its contents; bridge generation
  refreshes the bridge section; migration tooling may consume pre-artifact
  generated files only when a project has not produced the versioned artifact.
  Never hardcode an example preset or application-specific metadata in a
  generic migration path.
- Playground Monaco declarations are generated from the workspace-linked
  `yumcss` package exports. From `apps/playground`, run `pnpm editor:types`.
  Do not hand-maintain a second `CssFn`, `CxFn`, design, or option signature in
  the editor. Keep third-party migration-example shims explicitly separate and
  label them as shims when the package is not a playground dependency.
- Token catalogs normalize only statically resolved scalar values (strings and
  numbers). Conditional/theme-dependent token objects must remain outside the
  static catalog unless an active theme context is explicitly carried in the
  semantic IR; never flatten their condition keys into invented token names.
  When an official source loader proves a token reference, preserve it as a
  `StyleTokenValue` with its resolved value attached so a target policy can
  remap it to the target preset rather than prematurely replacing it with a
  source CSS variable.
- `StyleProgram.sourceMap` must retain program/rule/theme/composition and
  dynamic-expression provenance. Recipe/component semantics belong in their
  versioned IR and host contracts, not in opaque residual text.
- Every refactor is split into focused JJ revisions with behavior-preserving
  tests at each boundary. Do not rewrite concurrent workspaces or move their
  heads while another agent owns them.

## Implementation locality rules

- A concrete ecosystem adapter is a cohesive policy module. Its adapter file
  owns detection, config loading, source matching, semantic normalization,
  emission, capability declarations, dependency declarations, and adapter
  validation. Generic parser/renderer helpers are infrastructure; ecosystem
  names, patterns, and semantic exceptions do not belong in `cli.ts`, the
  migration runner, or a shared “extra adapters” switchboard.
- A family interface may contain nested dialect implementations. For example,
  Panda-to-YumCSS is a route family whose `tw`, `dss`, and `css` dialects are
  independently registered source adapters. The orchestrator sees only ports
  and resolves a route from the registry.
- Comments follow ownership, not history. Keep comments that explain semantic
  invariants, safety constraints, algorithmic trade-offs, or extension
  contracts in the final owner module when code moves. Rephrase them to match
  the current API; do not retain migration diaries, section banners, or
  comments that merely narrate obvious code. A decomposition review should
  explicitly classify removed comments as moved, retained/rephrased, or
  intentionally discarded.
- CLI files are composition roots: argument parsing, filesystem providers,
  registry assembly, and reporting are allowed there. Parsing, lowering,
  framework rewrites, and target emission are not.
- Code outside a package's own source tree must consume that package through
  its declared package name and subpath exports. Do not import
  `packages/*/src/*` or `node_modules/*/src/*` from applications, scripts,
  tests, examples, or documentation. Build-time commands use the package's
  declared binaries (for example, `yumcss-codemod tw generate`) rather than reaching
  into source files. Direct source paths are allowed only when a harness must
  load an exact historical worktree revision or intentionally bundles a
  package from the current repository; those sites must document that reason.
- A virtual bundler migration is a composition root over the existing migration
  use case, not a second adapter engine. It may transform eligible source text
  in memory and serve adapter-generated files through the host's virtual-module
  hooks, but must never write the user's source tree. Run it before the target
  ecosystem's official plugin so that plugin remains authoritative for final
  CSS. Keep the route, residuals, generated artifacts, and invalidation policy
  observable through host callbacks and focused inline-snapshot tests.
- Knip is a required maintenance check. Findings are fixed at the ownership
  boundary where possible. A suppression requires a documented dynamic entry
  point or generated/public contract, never convenience. Public package
  subpaths must be listed as Knip production entries when they are not
  reachable from the root export. `postcss-selector-parser` is intentionally
  suppressed because it is required by those public stylesheet/bridge
  subpaths, while Knip's production dependency graph does not follow them.

## Codemod output quality and issue-driven tests

- A migration is successful only when the generated source is the idiomatic
  form a staff-level engineer who knows the target ecosystem would author by
  hand. Preserving equivalent CSS is necessary but insufficient: use the
  target's documented carrier, component shape, theme/token mechanism,
  composition primitive, host conventions, and framework semantics. Adapter
  emitters own these target-specific choices; the route runner must not invent
  generic target syntax.
- Prefer target-native design-token references and reusable variables over
  repeated literals when the target project exposes verified metadata for
  them. A target adapter may recover a token only when the target token's
  resolved value is an exact match and its spelling is legal for that
  property; retain the literal when metadata is absent, ambiguous, or from a
  different preset. Never invent a token name merely because it looks
  plausible: semantic equivalence takes priority over stylistic preference.
- Prefer a self-contained inline emission when it remains readable and has no
  reusable state. When correctness or expert target style requires a shared
  helper, theme constant, generated recipe, or runtime bridge, an adapter may
  return generated file artifacts in addition to the rewritten source. Artifact
  paths are project-relative, identical `(path, content)` artifacts are
  deduplicated, and conflicting content for one path is a safe residual rather
  than an overwrite. CLI composition roots are responsible for creating
  directories and writing these files only in `--write` mode.
- Every codemod bug or missing semantic begins as a source-specific issue
  fixture: write the exact input and the expert expected output in an inline
  snapshot, add ordinary `expect` assertions for conversion, residuals,
  imports, and output shape, then implement the fix. Inline snapshots are for
  fast inspection, not the safety contract; a snapshot update must never be
  enough to make a failing migration green.
- Output tests must cover both the happy path and the conservative path. The
  latter must prove source preservation and a typed residual for unsupported,
  ambiguous, or conflicting target semantics. For reusable generated files,
  tests must cover one occurrence, repeated occurrences that deduplicate, and
  conflicting artifacts that fail closed.

## Architecture definition of done

A façade alone is not considered a decomposition. The implementation is done
only when each independently replaceable policy has a named port, an
injectable default implementation, a composition root, and a substitution
test. Large legacy modules may remain as infrastructure only when callers no
longer depend on their concrete policy and the module is not exporting a bag
of ecosystem-specific operations. Record each completed domain in
`docs/src/content/docs/contributing/architecture.md` and keep the relevant
JJ revision focused and described.

## Compiler and CSS regression proof

For compiler, lint, extraction, or CSS serialization changes, follow
`.agents/skills/css-compiler-regression/SKILL.md`. Shared compiler/lint logic
must stay pure and narrow; validate emitted CSS and runtime behavior, not only
diagnostic counts.

## Pre-launch Evolution

We have not launched and have no production users or production data. Revisit this policy before the first production deployment.

- Optimize for the smallest coherent design that represents the product today.
- Remove obsolete code, schemas, APIs, configuration, aliases, and transitional paths directly.
- Do not add backward-compatibility shims, legacy aliases, dual-read or dual-write paths, or data-preserving backfills unless the user explicitly asks for them.
- Internal interfaces are not public compatibility contracts. Update their callers and tests atomically when they change.

## Changeset bump policy

- Default to `patch`, including for small features and new options:
  `0.x.y` becomes `0.x.(y+1)`.
- Use `minor` only for big changes: `0.x.y` becomes `0.(x+1).0`.
- Never use `major` except for huge breaking changes or a big refactor.

## Product naming

- Start YumCSS names from practical utility. Favor natural, balanced names
  over clever or overly technical wordplay.
- Do not start YumCSS product or package names with "style" or "css"; those
  prefixes were explicitly ruled out.
