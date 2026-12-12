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
type Upstream = Style.BoxStyle & Style.TextStyle & Style.PathStyle & Style.ImageStyle;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

export type StyleContract = [
	// A yumcss canvas style passes to `h.box/text/path.style(...)`.
	Assert<Assignable<CanvasStyle, Style.BoxStyle>>,
	Assert<Assignable<CanvasStyle, Style.TextStyle>>,
	Assert<Assignable<CanvasStyle, Style.PathStyle>>,
	Assert<Assignable<CanvasStyle, Style.ImageStyle>>,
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
	Assert<Same<CanvasStyle["background"], Style.BoxStyle["background"]>>,
	Assert<Same<CanvasStyle["borderRadius"], Style.BoxStyle["borderRadius"]>>,
	Assert<Same<CanvasStyle["borderTopLeftRadius"], Style.BoxStyle["borderTopLeftRadius"]>>,
	Assert<Same<CanvasStyle["borderStyle"], Style.BoxStyle["borderStyle"]>>,
	Assert<Same<CanvasStyle["boxShadow"], Style.BoxStyle["boxShadow"]>>,
	Assert<Same<CanvasStyle["outlineStyle"], Style.BoxStyle["outlineStyle"]>>,
	Assert<Same<CanvasStyle["outlineOffset"], Style.BoxStyle["outlineOffset"]>>,
	Assert<Same<CanvasStyle["visibility"], Style.BoxStyle["visibility"]>>,
	Assert<Same<CanvasStyle["display"], Style.BoxStyle["display"]>>,
	Assert<Same<CanvasStyle["aspectRatio"], Style.BoxStyle["aspectRatio"]>>,
	Assert<Same<CanvasStyle["alignContent"], Style.BoxStyle["alignContent"]>>,
	Assert<Same<CanvasStyle["boxSizing"], Style.BoxStyle["boxSizing"]>>,
	Assert<Same<CanvasStyle["direction"], Style.BoxStyle["direction"]>>,
	Assert<Same<CanvasStyle["fontStyle"], Style.TextStyle["fontStyle"]>>,
	Assert<Same<CanvasStyle["textTransform"], Style.TextStyle["textTransform"]>>,
	Assert<Same<CanvasStyle["textDecoration"], Style.TextStyle["textDecoration"]>>,
	Assert<Same<CanvasStyle["textShadow"], Style.TextStyle["textShadow"]>>,
	Assert<Same<CanvasStyle["fit"], Style.ImageStyle["fit"]>>,
	Assert<Same<CanvasStyle["objectPosition"], Style.ImageStyle["objectPosition"]>>,
];
