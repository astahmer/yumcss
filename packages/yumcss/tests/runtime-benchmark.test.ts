/**
 * Runtime throughput evidence. Unlike runtime-size.test.ts, these numbers are
 * machine-dependent, so the snapshot is an explicit record rather than an
 * exact regression gate. The default suite proves the benchmarked calls and
 * that the record covers them; `pnpm run test:benchmarks` measures them
 * against a broad slowdown floor, and `-u` refreshes the measured record.
 */
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { expect, test } from "vitest";
import { measuringBenchmarks, updatingSnapshots } from "./snapshot-state.ts";
import { createUnsafeCss } from "../src/unsafe/css.ts";
import { createCx } from "../src/cx/index.ts";
import { createRuntimeCss, createRuntimeSheet } from "../src/css/runtime.ts";
import { compileStyles } from "../src/tw/compile.ts";
import { examplePreset } from "@yumcss/example-preset";

const SNAPSHOT = resolve(import.meta.dirname, "snapshots", "runtime-benchmark.json.snap");
const css = createUnsafeCss();
const nestedCss = createUnsafeCss({
	conditions: { _hover: "&:hover", md: "@media (min-width: 768px)" },
});
const cx = createCx();
const cssCx = createCx({ css });
const runtimeSheet = createRuntimeSheet({ autoMount: false });
const runtimeCss = createRuntimeCss(examplePreset, { sheet: runtimeSheet });

type BenchmarkName =
	| "css.flat"
	| "css.nested"
	| "css.merge"
	| "css.compose"
	| "css.props"
	| "runtime.css"
	| "runtime.sheet"
	| "tw"
	| "cx.maps"
	| "cx.plain"
	| "cx.nested";
interface BenchmarkRecord {
	iterations: number;
	median: number;
	p10: number;
	p90: number;
}

const measure = (fn: () => void, iterations: number): BenchmarkRecord => {
	for (let index = 0; index < 1_000; index += 1) fn();
	const samples: number[] = [];
	for (let sample = 0; sample < 5; sample += 1) {
		const start = performance.now();
		for (let index = 0; index < iterations; index += 1) fn();
		samples.push((iterations / (performance.now() - start)) * 1_000);
	}
	samples.sort((left, right) => left - right);
	return {
		iterations,
		median: Math.round(samples[2]!),
		p10: Math.round(samples[0]!),
		p90: Math.round(samples[4]!),
	};
};

const styles = {
	display: "flex",
	alignItems: "center",
	gap: "8px",
	padding: "12px",
	borderRadius: "6px",
	backgroundColor: "#3182ce",
	color: "#ffffff",
	fontWeight: 600,
};
const twStyles = {
	display: "flex",
	alignItems: "center",
	gap: "2",
	padding: "3",
	rounded: "md",
	bg: "blue-600",
	text: "white",
};
const nestedStyles = {
	_hover: { color: "red", padding: "4px" },
	md: { color: "blue", margin: "8px" },
};
const mergeStyles = {
	color: "red",
	padding: "4px",
	_hover: { backgroundColor: "black" },
};
const mergeOverrides = {
	color: "blue",
	gap: "8px",
	_hover: { color: "white" },
};
const mergeState = {
	backgroundColor: "white",
	_hover: { padding: "12px" },
};
const runtimeStyles = {
	color: "$blue-500",
	padding: 12,
	_hover: { color: "$red-500", margin: "8px" },
};
const runtimeRule = { id: "benchmark-rule", css: ".benchmark-rule{color:red}", priority: 0 };
const nestedCxInputs = ["flex", "items-center"] as const;
const mergeMap = css(mergeStyles);
const overrideMap = css(mergeOverrides);
const stateMap = css(mergeState);
const scenarios: Record<BenchmarkName, { readonly run: () => void; readonly iterations: number }> =
	{
		"css.flat": { run: () => css.class(styles), iterations: 40_000 },
		"css.nested": { run: () => nestedCss.class(nestedStyles), iterations: 40_000 },
		"css.merge": { run: () => css.class(mergeStyles, mergeOverrides), iterations: 40_000 },
		"css.compose": { run: () => css(mergeStyles, mergeOverrides, mergeState), iterations: 40_000 },
		"css.props": { run: () => css.props(mergeMap, overrideMap, stateMap), iterations: 40_000 },
		"runtime.css": { run: () => runtimeCss.class(runtimeStyles), iterations: 30_000 },
		"runtime.sheet": { run: () => runtimeSheet.register([runtimeRule]), iterations: 1_000_000 },
		tw: { run: () => compileStyles(twStyles, {}), iterations: 80_000 },
		"cx.maps": { run: () => cssCx(mergeMap, overrideMap, stateMap), iterations: 40_000 },
		"cx.plain": { run: () => cx("flex items-center gap-2", "grid gap-4"), iterations: 1_000_000 },
		"cx.nested": { run: () => cx(nestedCxInputs, "grid"), iterations: 80_000 },
	};

test("benchmarked runtime calls produce their documented output", () => {
	for (const scenario of Object.values(scenarios)) scenario.run();
	const cssOutput = css.class(styles);
	const composedOutput = css(mergeStyles, mergeOverrides, mergeState);
	expect(cssOutput.split(" ")).toHaveLength(8);
	expect(cssOutput).not.toContain("[object");
	expect(nestedCss.class(nestedStyles)).not.toContain("[object");
	expect(composedOutput.color).toBe(overrideMap.color);
	expect(composedOutput.backgroundColor).toBe(stateMap.backgroundColor);
	expect(css.props(mergeMap, overrideMap, stateMap).className).toContain(overrideMap.color);
	expect(cssCx(mergeMap, overrideMap, stateMap)).toContain(overrideMap.color);
	expect(runtimeCss.class(runtimeStyles)).not.toContain("[object");
	expect(runtimeSheet.css()).toContain("color");
	expect(compileStyles(twStyles, {})).toContain("bg-blue-600");
	expect(cx("flex items-center", "gap-4")).toBe("flex items-center gap-4");
	expect(cx(nestedCxInputs, "grid")).toBe("flex items-center grid");
});

test("the throughput record covers every benchmarked call", () => {
	const baseline = JSON.parse(readFileSync(SNAPSHOT, "utf8")) as Record<string, BenchmarkRecord>;
	expect(Object.keys(baseline).toSorted()).toEqual(Object.keys(scenarios).toSorted());
	for (const [name, scenario] of Object.entries(scenarios))
		expect(baseline[name]?.iterations, name).toBe(scenario.iterations);
});

test("runtime throughput stays within the recorded evidence band", async ({ skip }) => {
	if (!measuringBenchmarks()) skip("wall-clock benchmark: run pnpm run test:benchmarks");
	const results = Object.fromEntries(
		Object.entries(scenarios).map(([name, scenario]) => [
			name,
			measure(scenario.run, scenario.iterations),
		]),
	) as Record<BenchmarkName, BenchmarkRecord>;
	for (const [name, result] of Object.entries(results)) {
		expect(result.median, `${name} reported an invalid median`).toBeGreaterThan(0);
		expect(result.p10, `${name} reported an invalid p10`).toBeGreaterThan(0);
		expect(result.p90, `${name} reported an invalid p90`).toBeGreaterThanOrEqual(result.p10);
	}

	if (updatingSnapshots()) {
		await expect(JSON.stringify(results, null, 2)).toMatchFileSnapshot(SNAPSHOT);
		return;
	}

	const baseline = JSON.parse(readFileSync(SNAPSHOT, "utf8")) as Record<
		BenchmarkName,
		BenchmarkRecord
	>;
	for (const [name, result] of Object.entries(results) as Array<[BenchmarkName, BenchmarkRecord]>) {
		// Throughput is noisy across machines. A 50% floor catches a real
		// algorithmic regression without making CI depend on CPU scheduling.
		expect(
			result.median,
			`${name} regressed from ${baseline[name].median} to ${result.median} ops/sec`,
		).toBeGreaterThan(baseline[name].median * 0.5);
	}
});
