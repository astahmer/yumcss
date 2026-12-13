import { createHashFn } from "../css/hash.ts";
import { assign, flattenStyle, type FlatStyles } from "../lib/utils.ts";
import { isSafeCssValue } from "../css/value-normalization.ts";
import { cssPropertyFromKey } from "../css/style-key.ts";
import type { StyleObject } from "../types/typings.ts";
import {
	STYLE_BACKEND_SCHEMA,
	type BackendCapabilityContract,
	type BackendDeclarationIssue,
	type StyleBackend,
} from "./types.ts";
import type { StyleBackendFactory } from "./registry.ts";
import { StyleBackendId } from "./types.ts";

/** A target style object: camelCase props, target-native values. */
export type TargetStyle = Record<string, unknown>;

/**
 * Conditions a target expresses natively as a nested state object (canvas
 * `hover: {...}`) instead of through a resolver. The engine only routes a
 * declaration to `key(...)`; the policy owns validation (see object-states.ts),
 * so targets without states pay nothing for it. A state name must not also
 * have a resolver; the target that owns the policy enforces that.
 */
export interface ObjectStatePolicy {
	/** The condition names it owns, without `_`. */
	readonly names: readonly string[];
	/** The target key for a declaration under these conditions (names without `_`), if any. */
	key(conditions: readonly string[]): string | undefined;
	/** Refusals for a declaration under these conditions, given its converted output. */
	diagnose(
		prop: string,
		value: string,
		conditions: readonly string[],
		converted: TargetStyle,
	): BackendDeclarationIssue[];
}

export interface ObjectBackendOptions {
	readonly name: string;
	readonly capabilities?: BackendCapabilityContract;
	readonly conditions?: Record<string, () => boolean>;
	readonly states?: ObjectStatePolicy;
	readonly unsupportedProperties?: ReadonlySet<string>;
	readonly unsupportedPropertyLabel?: string;
	readonly convert?: (prop: string, value: string) => Record<string, unknown>;
	/**
	 * Writes one converted declaration (or, in `merge`, one whole style) into
	 * `target`. Default: `resolve` assigns, `merge` deep-merges every plain
	 * object (React Native, OpenTUI). A target whose values include objects
	 * that are one value (a gradient, a tagged length) owns it: merging two
	 * gradients key by key is no gradient.
	 */
	readonly combine?: (target: TargetStyle, converted: TargetStyle) => void;
	/** Normalizes the resolved style (and each state object) once, after every declaration is in. */
	readonly finish?: (style: TargetStyle) => TargetStyle;
}

const OBJECT_BACKEND_CAPABILITIES: BackendCapabilityContract = {
	schema: "yumcss.style-backend-capabilities/1",
	artifact: "style-object",
	unsupported: "throw",
	features: {
		declarations: "exact",
		conditions: "partial",
		"dynamic-values": "unsupported",
		"runtime-conditions": "exact",
		"unit-conversion": "partial",
		serialization: "partial",
		"stable-identity": "exact",
		ssr: "unsupported",
	},
};

export type ObjectBackend = StyleBackend<TargetStyle> & {
	resolve(style: StyleObject): TargetStyle;
	merge(...styles: Array<TargetStyle>): TargetStyle;
};

type StyleValueSnapshot = { readonly signature: string; readonly value: unknown };

const snapshotStyleValue = (
	value: unknown,
	active: WeakSet<object>,
): StyleValueSnapshot | undefined => {
	if (value === null) return { signature: "null", value: null };
	if (typeof value === "string") return { signature: JSON.stringify(["string", value]), value };
	if (typeof value === "boolean") return { signature: JSON.stringify(["boolean", value]), value };
	if (typeof value === "number") {
		if (!Number.isFinite(value)) return undefined;
		return { signature: JSON.stringify(["number", value]), value };
	}
	if (typeof value !== "object" || active.has(value)) return undefined;
	active.add(value);
	if (Array.isArray(value)) {
		const snapshots: unknown[] = [];
		const signatures: string[] = [];
		for (const item of value) {
			const snapshot = snapshotStyleValue(item, active);
			if (snapshot === undefined) return undefined;
			snapshots.push(snapshot.value);
			signatures.push(snapshot.signature);
		}
		active.delete(value);
		return {
			signature: JSON.stringify(["array", signatures]),
			value: Object.freeze(snapshots),
		};
	}
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) return undefined;
	const copy: Record<string, unknown> = {};
	const signatures: Array<readonly [string, string]> = [];
	const entries = Object.entries(value).toSorted(([left], [right]) => left.localeCompare(right));
	for (const [key, item] of entries) {
		const snapshot = snapshotStyleValue(item, active);
		if (snapshot === undefined) return undefined;
		Object.defineProperty(copy, key, {
			value: snapshot.value,
			enumerable: true,
			writable: true,
			configurable: true,
		});
		signatures.push([key, snapshot.signature]);
	}
	active.delete(value);
	return {
		signature: JSON.stringify(["object", signatures]),
		value: Object.freeze(copy),
	};
};

export function createObjectBackend(options: ObjectBackendOptions): ObjectBackend {
	const convert = options.convert ?? ((prop: string, value: string) => ({ [prop]: value }));
	const resolvers = options.conditions ?? {};
	const states = options.states;
	const stateNames = new Set(states?.names);
	const conditionPaths = Object.fromEntries(
		[...Object.keys(resolvers), ...stateNames].map((name) => [name, "&"]),
	);
	const splitKey = (key: string): { conditions: string[]; prop: string } => {
		const parts = key.split("__");
		const prop = cssPropertyFromKey(key, conditionPaths);
		const propertyIndex = parts.lastIndexOf(prop);
		return { conditions: parts.filter((_part, index) => index !== propertyIndex), prop };
	};
	const names = (conditions: readonly string[]) =>
		conditions.map((condition) => condition.replace(/^_/, ""));
	const { combine, finish } = options;
	const put = combine ?? Object.assign;
	const registry = new Map<string, Map<string, TargetStyle>>();
	const hashFn = createHashFn(false);

	const diagnose = (key: string, value: string): BackendDeclarationIssue[] => {
		const { conditions, prop } = splitKey(key);
		const conditionIssues = conditions.flatMap((condition) => {
			const name = condition.replace(/^_/, "");
			return (Object.hasOwn(resolvers, name) && typeof resolvers[name] === "function") ||
				stateNames.has(name)
				? []
				: [
						{
							property: splitKey(key).prop,
							value,
							lossiness: "unsupported" as const,
							message: `yumcss/${options.name}: condition "_${name}" is not supported by this target`,
						},
					];
		});
		const propertyIssues = options.unsupportedProperties?.has(prop)
			? [
					{
						property: prop,
						value,
						lossiness: "unsupported" as const,
						message: `yumcss/${options.name}: property "${prop}" has no ${options.unsupportedPropertyLabel ?? options.name} representation`,
					},
				]
			: [];
		if (conditionIssues.length > 0 || propertyIssues.length > 0)
			return [...conditionIssues, ...propertyIssues];
		try {
			const converted = convert(prop, value);
			return states?.diagnose(prop, value, names(conditions), converted) ?? [];
		} catch (error) {
			return [
				{
					property: prop,
					value,
					lossiness: "unsupported",
					message: error instanceof Error ? error.message : String(error),
				},
			];
		}
	};

	const check = (key: string, value: string): void => {
		const issues = diagnose(key, value);
		if (issues.length > 0) throw new Error(issues[0]!.message);
	};

	const register = (style: TargetStyle): TargetStyle => {
		try {
			const entries: Array<readonly [string, StyleValueSnapshot]> = [];
			for (const [prop, value] of Object.entries(style)) {
				const snapshot = snapshotStyleValue(value, new WeakSet<object>());
				if (snapshot === undefined) return style;
				entries.push([prop, snapshot]);
			}
			const signature = JSON.stringify(
				entries
					.toSorted(([left], [right]) => left.localeCompare(right))
					.map(([prop, snapshot]) => [prop, snapshot.signature]),
			);
			if (signature === undefined) return style;
			const hash = hashFn(signature, String(entries.length));
			const bucket = registry.get(hash);
			const registered = bucket?.get(signature);
			if (registered !== undefined) return registered;
			const snapshot: TargetStyle = {};
			for (const [prop, value] of entries) {
				Object.defineProperty(snapshot, prop, {
					value: value.value,
					enumerable: true,
					writable: true,
					configurable: true,
				});
			}
			Object.freeze(snapshot);
			const stylesBySignature = bucket ?? new Map<string, TargetStyle>();
			stylesBySignature.set(signature, snapshot);
			if (bucket === undefined) registry.set(hash, stylesBySignature);
			return snapshot;
		} catch {
			return style;
		}
	};

	const declare = (key: string, value: string): TargetStyle => {
		check(key, value);
		const { conditions, prop } = splitKey(key);
		const converted = convert(prop, String(value));
		const slot = states?.key(names(conditions));
		const style = slot === undefined ? converted : { [slot]: converted };
		return finish?.(style) ?? style;
	};

	const resolve = (style: StyleObject): TargetStyle => {
		const flat = flattenStyle(assign(style)) as FlatStyles;
		const out: TargetStyle = {};
		for (const [key, raw] of Object.entries(flat)) {
			if (!isSafeCssValue(raw)) continue;
			const { conditions, prop } = splitKey(key);
			let applicable = true;
			const slot = states?.key(names(conditions));
			if (slot !== undefined) check(key, String(raw));
			for (const condition of conditions) {
				const name = condition.replace(/^_/, "");
				if (stateNames.has(name)) continue;
				const applies = Object.hasOwn(resolvers, name) ? resolvers[name] : undefined;
				if (typeof applies !== "function") {
					check(key, String(raw));
					continue;
				}
				if (!applies()) applicable = false;
			}
			if (!applicable) continue;
			const converted = convert(prop, String(raw));
			put(slot === undefined ? out : ((out[slot] as TargetStyle | undefined) ??= {}), converted);
		}
		return register(finish?.(out) ?? out);
	};

	const merge = (...styles: Array<TargetStyle>): TargetStyle => {
		const present = styles.filter((style) => style !== undefined && style !== null);
		if (combine === undefined) return register(assign(...present));
		const out: TargetStyle = {};
		for (const style of present) combine(out, style);
		return register(out);
	};

	return {
		name: options.name,
		capabilities: options.capabilities ?? OBJECT_BACKEND_CAPABILITIES,
		check,
		diagnose,
		declare,
		resolve,
		merge,
	};
}

export const OBJECT_BACKEND: StyleBackendFactory<ObjectBackendOptions, TargetStyle> = {
	schema: STYLE_BACKEND_SCHEMA,
	id: StyleBackendId.Object,
	capabilities: OBJECT_BACKEND_CAPABILITIES,
	create: (options) => {
		if (options === undefined) throw new Error("yumcss/object: options.name is required");
		return createObjectBackend({
			...options,
			capabilities: options.capabilities ?? OBJECT_BACKEND_CAPABILITIES,
		});
	},
};
