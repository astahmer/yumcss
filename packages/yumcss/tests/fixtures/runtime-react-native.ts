// yumcss/react-native: design vocabulary → RN style objects, plus cx.
import { createCx, createDesignCss } from "../../src/rn.ts";
import { fixturePreset } from "./fixture-preset.ts";

const css = createDesignCss(fixturePreset);

export const a = css({ $frame: { fill: "red.500", pad: "4px" } });
export const b = createCx()(a);
