/** Public object-backend entry point. Execution and surfaces have separate owners. */
export { createObjectBackend } from "./object-engine.ts";
export type {
	ObjectBackend,
	ObjectBackendOptions,
	ObjectStatePolicy,
	TargetStyle,
} from "./object-engine.ts";
export { createObjectStates } from "./object-states.ts";
export type { ObjectStateSlot } from "./object-states.ts";
export { createDesignObjectCss, createObjectCss, createObjectCx } from "./object-surface.ts";
export type { ObjectCssFn, ObjectCxFn } from "./object-surface.ts";
