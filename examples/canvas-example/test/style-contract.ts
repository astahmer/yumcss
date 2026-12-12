/**
 * Compile-time drift guard (checked by `pnpm typecheck`): yumcss types its
 * canvas output structurally, without depending on effect-ui-canvas. This file
 * is the one place both meet, so a change on either side that breaks the
 * mirror fails here.
 */
import type { CanvasStatePaint, CanvasStyle } from "yumcss/canvas";
import type { Style } from "@neolectron/effect-ui-canvas";

type Assert<T extends true> = T;
type Assignable<A, B> = [A] extends [B] ? true : false;
type NoExtraKeys<A, B> = [Exclude<keyof A, keyof B>] extends [never] ? true : false;
type Upstream = Style.BoxStyle & Style.TextStyle & Style.PathStyle;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

export type StyleContract = [
	// A yumcss canvas style passes to `h.box/text/path.style(...)`.
	Assert<Assignable<CanvasStyle, Style.BoxStyle>>,
	Assert<Assignable<CanvasStyle, Style.TextStyle>>,
	Assert<Assignable<CanvasStyle, Style.PathStyle>>,
	// Every prop yumcss emits exists upstream (no dead props).
	Assert<NoExtraKeys<CanvasStyle, Upstream>>,
	// The hover/active paint mirrors effect-ui-canvas's StatePaint exactly.
	Assert<Assignable<CanvasStatePaint, Style.StatePaint>>,
	Assert<NoExtraKeys<CanvasStatePaint, Style.StatePaint>>,
	Assert<NoExtraKeys<Style.StatePaint, CanvasStatePaint>>,
	// The CSS-shaped values mirror upstream's exactly, not just a subset.
	Assert<Same<CanvasStyle["lineHeight"], Style.TextStyle["lineHeight"]>>,
	Assert<Same<CanvasStyle["letterSpacing"], Style.TextStyle["letterSpacing"]>>,
	Assert<Same<CanvasStyle["marginInline"], Style.BoxStyle["marginInline"]>>,
	Assert<Same<CanvasStyle["paddingBlock"], Style.BoxStyle["paddingBlock"]>>,
	Assert<Same<CanvasStyle["rowGap"], Style.BoxStyle["rowGap"]>>,
	Assert<Same<CanvasStyle["zIndex"], Style.BoxStyle["zIndex"]>>,
];
