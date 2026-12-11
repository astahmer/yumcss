import { expect } from "vitest";

/**
 * Vitest resolves update mode on the server and propagates it through private
 * snapshot state; worker argv does not retain the original CLI flags.
 */
export const updatingSnapshots = (): boolean => {
	const state = expect.getState();
	if (!("snapshotState" in state)) return false;
	const snapshotState = state.snapshotState;
	if (typeof snapshotState !== "object" || snapshotState === null) return false;
	return Object.getOwnPropertyDescriptor(snapshotState, "_updateSnapshot")?.value === "all";
};

/**
 * Wall-clock measurements run only in the benchmark lane (`pnpm run
 * test:benchmarks`) or while refreshing their records with `-u`; the default
 * suite asserts what the benchmarked code does, never how fast the machine is.
 */
export const measuringBenchmarks = (): boolean =>
	process.env.YUMCSS_BENCHMARKS === "1" || updatingSnapshots();
