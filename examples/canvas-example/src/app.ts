/**
 * A real effect-ui-canvas component styled only through yumcss tokens:
 * a card with a title, a button that counts presses (hover / pressed looks
 * come from the preset) and a gradient meter.
 */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Canvas } from "@neolectron/effect-ui-canvas";
import { styles } from "./styles.ts";

const Message = UiSchema.TaggedEnum({ Pressed: {} });

export const App = Canvas.component({ name: "App", model: Schema.Int, message: Message }).make({
	init: () => 0,
	update: { Pressed: ($) => $.set($.model + 1) },
	view: (h, presses) =>
		h.box.style(styles.card).children(
			h.text.style(styles.title).children("yumcss → canvas"),
			h.box
				.style(styles.button)
				.on("click", Message.Pressed())
				.children(h.text.style(styles.label).children(`Pressed ${presses}×`)),
			h.box.style(styles.meter),
		),
});
