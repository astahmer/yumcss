/**
 * Automated smoke for the cx microbench (cx-bench.mts).
 *
 * The bench is documentation-grade tooling with committed numbers in
 * BENCH.md/plan outcomes. The default suite runs it in quick mode and asserts
 * that all five shapes report parseable numbers ("crashed / printed garbage").
 * The throughput floor (10K ops/sec) and the warm-over-cold caching ratio are
 * wall-clock claims, so they run only in `pnpm run test:benchmarks`.
 */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { measuringBenchmarks } from "./snapshot-state.ts";

const ROOT = resolve(import.meta.dirname, "..");
const NUB = process.env.NUB_BIN ?? "nub";

interface Shape {
	label: string;
	opsPerSec: number;
}

function runBench(options: { readonly quick: boolean }): { output: string; shapes: Array<Shape> } {
	const output = execFileSync(NUB, [resolve(ROOT, "cx-bench.mts")], {
		cwd: ROOT,
		encoding: "utf8",
		env: { ...process.env, CX_BENCH_QUICK: options.quick ? "1" : "0" },
		timeout: 180_000,
	});
	const shapes: Array<Shape> = [];
	for (const match of output.matchAll(/(?:cx|plainCx)\(([^)]*)\): median ([0-9,]+) ops\/sec/g)) {
		shapes.push({ label: match[1]!.trim(), opsPerSec: Number(match[2]!.replace(/,/g, "")) });
	}
	return { output, shapes };
}

describe("cx-bench smoke", () => {
	test("bench runs and reports all five shapes", () => {
		const { output, shapes } = runBench({ quick: true });

		expect(output).toContain("== short pair (4+3 tokens)");
		expect(output).toContain("== long pair (13+9 tokens)");
		expect(output).toContain("== long single string");
		expect(output).toContain("== cold: unique-token long pairs");
		expect(output).toContain("== cold: plain no-config pairs (fast path)");

		expect(shapes.map((shape) => shape.label)).toEqual([
			"SHORT_A, SHORT_B",
			"LONG_A, LONG_B",
			"LONG_A",
			"coldA[i], coldB[i]",
			"PLAIN_A[i], PLAIN_B[i]",
		]);
		for (const shape of shapes)
			expect(shape.opsPerSec, `${shape.label} reported NaN/garbage`).toBeGreaterThan(0);
	});

	test(
		"throughput clears the sanity floor and warm inputs beat cold ones",
		{ timeout: 200_000 },
		({ skip }) => {
			if (!measuringBenchmarks()) skip("wall-clock benchmark: run pnpm run test:benchmarks");
			const { shapes } = runBench({ quick: false });
			for (const shape of shapes)
				expect(shape.opsPerSec, `${shape.label} collapsed below sanity floor`).toBeGreaterThan(
					10_000,
				);
			// Warm shapes must beat the cold shape by a wide margin — guards
			// against an accidental regression that disables whole-input caching.
			const byLabel = new Map(shapes.map((s) => [s.label, s.opsPerSec]));
			const warm = byLabel.get("LONG_A, LONG_B") ?? 0;
			const cold = byLabel.get("coldA[i], coldB[i]") ?? 0;
			expect(warm / cold).toBeGreaterThan(3);
		},
	);
});
