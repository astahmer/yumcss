import type { ObjectStatePolicy } from "./object-engine.ts";

/** One native state: the target key it writes, and the target props it may carry. */
export interface ObjectStateSlot {
	readonly key: string;
	readonly properties: ReadonlySet<string>;
}

/**
 * A state policy from named slots: a declaration under one slot's condition
 * is written into its key; a converted prop outside `properties`, or two
 * states nested in one declaration, is refused.
 */
export function createObjectStates(
	name: string,
	slots: Readonly<Record<string, ObjectStateSlot>>,
): ObjectStatePolicy {
	const owned = (conditions: readonly string[]) =>
		conditions.filter((condition) => Object.hasOwn(slots, condition));
	return {
		names: Object.keys(slots),
		key: (conditions) => {
			const [state] = owned(conditions);
			return state === undefined ? undefined : slots[state]!.key;
		},
		diagnose: (prop, value, conditions, converted) => {
			const states = owned(conditions);
			const refuse = (message: string) => ({
				property: prop,
				value,
				lossiness: "unsupported" as const,
				message: `yumcss/${name}: ${message}`,
			});
			if (states.length > 1)
				return [
					refuse(
						`conditions ${states.map((state) => `"_${state}"`).join(" and ")} cannot nest on this target (one state per declaration)`,
					),
				];
			const state = states[0];
			if (state === undefined) return [];
			const slot = slots[state]!;
			return Object.keys(converted)
				.filter((target) => !slot.properties.has(target))
				.map((target) =>
					refuse(
						`property "${prop}"${target === prop ? "" : ` (as "${target}")`} cannot change under "_${state}" on this target; a state carries only ${[...slot.properties].join(", ")}`,
					),
				);
		},
	};
}
