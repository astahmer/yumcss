/**
 * Compiled with `exactOptionalPropertyTypes` against both source and published declarations.
 *
 * A preset built without `web` used to keep `web?: undefined`, which `CssPreset`'s `web?: PresetWeb`
 * refuses under that flag: `createCss` errored (TS2379) and every `css.class` argument collapsed to
 * `{}`, disabling token and property checking. The `@ts-expect-error` lines below prove the styles
 * are still checked after the fix.
 */
import { createCss } from "yumcss/css";
import { createStylesheet } from "yumcss/css/create-stylesheet";
import { csstypePreset, define, presetConditions, type CsstypePreset } from "yumcss/preset";
import { defaultPreset } from "yumcss/preset/default";
import { pandaPreset } from "yumcss/preset/panda";
import { createShadcnPreset } from "yumcss/preset/shadcn";
import { tailwindPreset } from "yumcss/preset/tailwindcss";

const config: CsstypePreset["_config"] = {};
const tokens = define.tokens({
	colors: { red: "#f00" },
	spacing: { 2: "8px" },
});
const theme = define.theme({ config, tokens });
const preset = define.preset(theme, {
	conditions: presetConditions,
	properties: { $all: true, color: { $tokens: "colors" }, padding: { $tokens: "spacing" } },
});

// A preset defined without its third (`web`) argument is a complete `CssPreset`.
export const css = createCss(preset);
// The shipped presets declare no `web` either and must stay assignable.
createCss(csstypePreset);
createCss(defaultPreset);
createCss(tailwindPreset);
createCss(pandaPreset);
createCss(createShadcnPreset());

// Known tokens and properties compile…
export const known = css.class({ color: "red", padding: 2 });
createStylesheet(preset).gen.tokens();

export const unknownToken = css.class({
	// @ts-expect-error 'blue' is not a token of the `colors` group
	color: "blue",
});

export const unknownProperty = css.class({
	// @ts-expect-error 'notAProperty' is not a CSS property of the preset
	notAProperty: "x",
});
