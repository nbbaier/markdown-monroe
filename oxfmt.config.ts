import { defineConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

export default defineConfig({
	...ultracite,
	// Carried over from biome.json: this project indents with tabs.
	useTabs: true,
	// Fixture documents are test input for `verify:fixtures` and the Chrome
	// smoke check, so their exact bytes have to stay as written.
	ignorePatterns: [...ultracite.ignorePatterns, "fixtures/**"],
});
