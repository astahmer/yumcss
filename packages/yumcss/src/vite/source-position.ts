/**
 * Line and column of an offset in a source file.
 *
 * Every extracted style records where it was written. Counting the lines before
 * each one from the start of the file copies and splits the same text once per
 * style, so the line starts of the file at hand are found once and searched.
 */
let indexedSource: string | undefined;
let lineStarts: readonly number[] = [];

const lineStartsOf = (source: string): readonly number[] => {
	// Passes finish one file before the next, so remembering the last one is enough.
	if (indexedSource === source) return lineStarts;
	const starts = [0];
	for (let end = source.indexOf("\n"); end !== -1; end = source.indexOf("\n", end + 1))
		starts.push(end + 1);
	indexedSource = source;
	lineStarts = starts;
	return starts;
};

/** One-based line and column, counted in UTF-16 units like the parser's offsets. */
export const sourcePosition = (
	source: string,
	offset: number,
): { readonly line: number; readonly column: number } => {
	const starts = lineStartsOf(source);
	let low = 0;
	let high = starts.length - 1;
	while (low < high) {
		const middle = (low + high + 1) >>> 1;
		if (starts[middle]! <= offset) low = middle;
		else high = middle - 1;
	}
	return { line: low + 1, column: offset - starts[low]! + 1 };
};
