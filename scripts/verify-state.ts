import { setTimeout as delay } from "node:timers/promises";

import { JSDOM } from "jsdom";

const assert: (condition: unknown, message: string) => asserts condition = (
	condition,
	message
) => {
	if (!condition) {
		throw new Error(message);
	}
};

const browserWindow = new JSDOM("", {
	url: "http://localhost:4174/markdown.md",
}).window;
Object.defineProperty(globalThis, "window", {
	configurable: true,
	value: browserWindow,
});
Object.defineProperty(globalThis, "document", {
	configurable: true,
	value: browserWindow.document,
});
for (const name of [
	"HTMLAnchorElement",
	"HTMLButtonElement",
	"HTMLElement",
	"HTMLHeadingElement",
	"HTMLPreElement",
	"HTMLSelectElement",
]) {
	Object.defineProperty(globalThis, name, {
		configurable: true,
		value: (browserWindow as unknown as Record<string, unknown>)[name],
	});
}

interface PendingWrite {
	finish: () => void;
	value: unknown;
}
const pendingWrites: PendingWrite[] = [];
const storedPreferences: Record<string, unknown> = {
	"markdown-monroe-theme": "dark",
};
let readMode: "normal" | "missing-items" | "last-error" = "normal";
const runtime: { lastError?: { message: string } } = {};

// This double stands in for the callback form of chrome.storage, which src/platform.ts
// supports next to its promise form, so it takes callbacks and settles them by hand.
// oxlint-disable promise/avoid-new, promise/prefer-await-to-callbacks, node/callback-return
Object.defineProperty(globalThis, "chrome", {
	configurable: true,
	value: {
		runtime: {
			getURL: (path: string) => path,
			get lastError() {
				return runtime.lastError;
			},
		},
		storage: {
			local: {
				get: (
					defaults: Record<string, unknown>,
					callback?: (items?: Record<string, unknown>) => void
				) => {
					if (readMode === "missing-items") {
						queueMicrotask(() => callback?.(undefined));
						return;
					}
					if (readMode === "last-error") {
						queueMicrotask(() => {
							runtime.lastError = { message: "Storage read failed" };
							callback?.({ "markdown-monroe-theme": "dark" });
							runtime.lastError = undefined;
						});
						return;
					}
					const items = { ...defaults, ...storedPreferences };
					callback?.(items);
					return Promise.resolve(items);
				},
				set: (items: Record<string, unknown>, callback?: () => void) =>
					new Promise<void>((resolve) => {
						pendingWrites.push({
							value: items["markdown-monroe-theme"],
							finish: () => {
								Object.assign(storedPreferences, items);
								callback?.();
								resolve();
							},
						});
					}),
			},
		},
	},
});
// oxlint-enable promise/avoid-new, promise/prefer-await-to-callbacks, node/callback-return

const { prepareFormattedContent, renderMarkdown } =
	await import("../src/markdown");
const { createViewer } = await import("../src/viewer");

const headingIds = (raw: string): string[] => {
	const container = document.createElement("article");
	container.innerHTML = renderMarkdown(raw);
	return prepareFormattedContent(container).headings.map(
		(heading) => heading.id
	);
};

const foldLines = (): number[] =>
	[
		...document.querySelectorAll<HTMLButtonElement>("#mm-code .mm-fold-toggle"),
	].map((button) =>
		Number(button.closest<HTMLElement>(".mm-source-line")?.dataset.line)
	);

const show = async (raw: string): Promise<void> => {
	await createViewer(raw);
};

assert(
	JSON.stringify(headingIds("# Same\n\n# Same\n\n# Same\n")) ===
		JSON.stringify(["same", "same-1", "same-2"]),
	"Duplicate heading anchors skipped the -1 suffix"
);

await show("```js\nstill code\n~~~\n# Not a heading\n```\n\n# Real\n");
assert(
	JSON.stringify(foldLines()) === JSON.stringify([7]),
	"A tilde fence closed a backtick fence and folded the line inside it"
);
const insideFence = document.querySelector<HTMLElement>(
	'#mm-code .mm-source-line[data-line="4"] .mm-source-code'
);
assert(
	insideFence && !insideFence.querySelector(".hljs-section"),
	"A line still inside a fence was highlighted as a Markdown heading"
);

await show("````js\n```\n# Inside\n````\n\n# After\n");
assert(
	JSON.stringify(foldLines()) === JSON.stringify([6]),
	"A shorter fence closed the code block and folded a line inside it"
);

await show("  # Indented\n\nbody\n");
assert(
	JSON.stringify(foldLines()) === JSON.stringify([1]),
	"An indented ATX heading was in the outline but not foldable"
);

await show("Setext title\n============\n\nbody\n");
assert(
	JSON.stringify(foldLines()) === JSON.stringify([1]),
	"A setext heading was in the outline but not foldable"
);

await show("> Intro\n>\n> Title\n> =====\n\n# After\n");
assert(
	JSON.stringify(foldLines()) === JSON.stringify([3, 6]),
	"A quoted setext heading was folded on the wrong line"
);

await show("- item\n\n  > Nested\n  > ---\n- two\n  # Deep\n\n# After\n");
assert(
	JSON.stringify(foldLines()) === JSON.stringify([3, 6, 8]),
	"A heading nested in a list item or quote was folded on the wrong line"
);

await show("Intro\r\nline\r\n\r\n# Two\r\n");
assert(
	JSON.stringify(foldLines()) === JSON.stringify([4]),
	"CRLF line endings moved heading folds off their headings"
);

await show("<!-- <h2>Hidden</h2> -->\n\n# Real\n");
assert(
	JSON.stringify(foldLines()) === JSON.stringify([3]),
	"A heading inside an HTML comment was folded"
);

await show("<!--\n<h2>Hidden</h2>\n-->\n<h2>Shown</h2>\n");
assert(
	JSON.stringify(foldLines()) === JSON.stringify([4]),
	"A heading inside a multi-line HTML comment was folded"
);

for (const raw of [
	"> Intro\n>\n> Title\n> =====\n\n# After\n",
	"Intro\r\nline\r\n\r\n# Two\r\n",
	"- item\n\n  > Nested\n  > ---\n- two\n  # Deep\n\n# After\n",
	"# One\r\n\r\n# Two\r\n",
	"<!-- <h2>Hidden</h2> -->\n\n# Real\n",
	"<!--\n<h2>Hidden</h2>\n-->\n<h2>Shown</h2>\n",
	"<textarea>\n<h2>Raw</h2>\n</textarea>\n\n# Real\n",
]) {
	// Each document replaces the one before it, so they are shown one after another.
	// oxlint-disable-next-line eslint/no-await-in-loop
	await show(raw);
	assert(
		foldLines().length === headingIds(raw).length,
		`Code view folds did not match preview headings for ${JSON.stringify(raw)}`
	);
}
await show("> # Quoted\n\n# After\n");
assert(
	JSON.stringify(foldLines()) === JSON.stringify([1, 3]),
	"A blockquote heading was in the outline but not foldable"
);

await show("<h2>Html heading</h2>\n\n# Real\n");
assert(
	JSON.stringify(foldLines()) === JSON.stringify([1, 3]),
	"A raw HTML heading was in the outline but not foldable"
);

await show("---\ntitle: T\n---\n\n# After frontmatter\n");
assert(
	JSON.stringify(foldLines()) === JSON.stringify([5]),
	"Frontmatter was treated as a foldable heading, or the body heading was missed"
);

const scrolled: string[] = [];
browserWindow.HTMLElement.prototype.scrollIntoView = function scrollIntoView(
	this: HTMLElement
) {
	scrolled.push(this.id);
};
browserWindow.location.hash = "#real";
await show("# Real\n");
assert(
	scrolled.includes("real"),
	"Reloading a heading link did not scroll to that heading"
);

await show("# Theme\n");
const themeSelect = document.querySelector<HTMLSelectElement>("#mm-theme");
assert(themeSelect, "Theme selector is missing");
themeSelect.value = "light";
themeSelect.dispatchEvent(new browserWindow.Event("change", { bubbles: true }));
themeSelect.value = "dark";
themeSelect.dispatchEvent(new browserWindow.Event("change", { bubbles: true }));
for (let attempt = 0; attempt < 6; attempt += 1) {
	// Finishing one write lets the page see the next one, so each pass waits for the one before.
	// oxlint-disable-next-line eslint/no-await-in-loop
	await delay(0);
	const write = pendingWrites.pop();
	if (!write) {
		break;
	}
	write.finish();
}
assert(
	storedPreferences["markdown-monroe-theme"] === "dark",
	"An earlier theme write finished last and replaced the latest selection"
);
assert(
	document.querySelector<HTMLElement>("#mm-root")?.dataset.theme === "dark",
	"The page theme did not stay on the latest selection"
);

readMode = "missing-items";
const missingItems = await Promise.race([
	show("# Stored\n").then(() => "mounted"),
	delay(100).then(() => "timeout"),
]);
assert(
	missingItems === "mounted",
	"A storage callback without a payload left the viewer uninitialized"
);
assert(
	document.querySelector<HTMLElement>("#mm-root")?.dataset.theme === "auto",
	"A failed preference read did not fall back to Auto"
);

readMode = "last-error";
await show("# Stored\n");
assert(
	document.querySelector<HTMLElement>("#mm-root")?.dataset.theme === "auto",
	"A storage error callback was treated as a successful theme read"
);

console.log(
	"State regressions: heading anchors, fence folds, nested, CRLF and comment folds, fragment restore, theme write order, and storage errors: PASS"
);
