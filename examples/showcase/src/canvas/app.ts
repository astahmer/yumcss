/**
 * Canvas target — the shared base vocabulary through yumcss/canvas, painted
 * by effect-ui-canvas. Canvas keeps fill, padding and (like web/native) the
 * corner-radius extensions; `_dark` resolves when the app is made. Canvas text
 * does not inherit, so each label takes the shared `$text` module itself.
 *
 * This lane stays on `createDesignCss`: the showcase is the write-once story,
 * one set of design objects (`shared-styles.ts`) for every target. A canvas-only
 * app writes plain CSS with `createCss` instead (examples/canvas-example).
 */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Canvas } from "@neolectron/effect-ui-canvas";
import { createDesignCss } from "yumcss/canvas";
import { examplePreset } from "@yumcss/example-preset";
import { body, bodyCorners, header, headerCorners, status } from "../shared-styles.ts";

export const makeApp = (dark = false) => {
	const dss = createDesignCss(examplePreset, { conditions: { dark: () => dark } });
	return Canvas.component({
		name: "Showcase",
		model: Schema.Null,
		message: UiSchema.TaggedEnum({ Noop: {} }),
	}).make({
		init: () => null,
		update: { Noop: ($) => $.set(null) },
		view: (h) =>
			h.box
				.style(dss({ $frame: { pad: "2px", w: "184px", h: "120px" } }))
				.children(
					h.box
						.style(dss(header, headerCorners))
						.children(h.text.style(dss({ $text: header.$text })).children("canvas header")),
					h.box.style(dss(status)).children(h.text.children("canvas status")),
					h.box
						.style(dss(body, bodyCorners))
						.children(h.text.style(dss({ $text: body.$text })).children("canvas body")),
				),
	});
};
