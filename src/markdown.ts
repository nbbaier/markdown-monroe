import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";
import { lexer, marked } from "marked";
import type { Token, Tokens } from "marked";
import { isMap, parseDocument, stringify } from "yaml";

export interface Heading {
	depth: number;
	id: string;
	text: string;
}

export interface CodeBlock {
	language: string;
	text: string;
}

export interface FormattedMarkdown {
	headings: Heading[];
	codeBlocks: CodeBlock[];
}

export interface SourceHeading {
	depth: number;
	line: number;
	text: string;
}

const SAFE_MARKDOWN_OPTIONS = {
	FORBID_TAGS: ["base", "embed", "form", "iframe", "object", "script", "style"],
};

const formatFrontmatter = (raw: string): { body: string; html: string } => {
	const match =
		/^\uFEFF?---[\t ]*\r?\n(?<frontmatter>[\s\S]*?)^(?:---|\.\.\.)[\t ]*(?:\r?\n|$)/mu.exec(
			raw
		);
	if (match?.index !== 0) {
		return { body: raw, html: "" };
	}

	try {
		const metadata = parseDocument(match[1], { schema: "core" });
		if (
			metadata.errors.length > 0 ||
			metadata.warnings.length > 0 ||
			(metadata.contents !== null && !isMap(metadata.contents))
		) {
			return { body: raw, html: "" };
		}

		const values = metadata.toJS({ maxAliasCount: 50 }) as Record<
			string,
			unknown
		> | null;
		const body = raw.slice(match[0].length);
		if (!values || Object.keys(values).length === 0) {
			return { body, html: "" };
		}

		const panel = document.createElement("section");
		panel.className = "mm-frontmatter";
		panel.setAttribute("aria-label", "Frontmatter");
		const label = document.createElement("div");
		label.className = "mm-frontmatter-label";
		label.textContent = "Frontmatter";
		const list = document.createElement("dl");
		for (const [key, value] of Object.entries(values)) {
			const row = document.createElement("div");
			const term = document.createElement("dt");
			term.textContent = key;
			const description = document.createElement("dd");
			description.textContent =
				typeof value === "string"
					? value || '""'
					: stringify(value, { lineWidth: 0 }).trimEnd();
			row.append(term, description);
			list.append(row);
		}
		panel.append(label, list);
		return { body, html: panel.outerHTML };
	} catch {
		return { body: raw, html: "" };
	}
};

const NON_ELEMENT_HTML =
	/<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<\?[\s\S]*?(?:\?>|$)|<(?<tag>script|style|textarea|title|template)\b[\s\S]*?(?:<\/\1\s*>|$)/giu;

const appendSourceHeading = (
	token: Token,
	line: number,
	headings: SourceHeading[]
): void => {
	if (token.type === "heading") {
		const heading = token as Tokens.Heading;
		headings.push({ depth: heading.depth, line, text: heading.text });
		return;
	}
	if (token.type !== "html") {
		return;
	}
	// Blank out markup whose contents never become heading elements, keeping
	// newlines so per-line offsets still match the source.
	const markup = (token.raw ?? "").replaceAll(NON_ELEMENT_HTML, (hidden) =>
		hidden.replaceAll(/[^\n]/gu, " ")
	);
	for (const [index, htmlLine] of markup.split("\n").entries()) {
		const match = /<h(?<depth>[1-6])\b[^>]*>(?<text>[\s\S]*?)<\/h\1>/iu.exec(
			htmlLine
		);
		if (!match?.[1] || match[2] === undefined) {
			continue;
		}
		const text = match[2].replaceAll(/<[^>]+>/gu, "").trim() || "Section";
		headings.push({
			depth: Number(match[1]),
			line: line + index,
			text,
		});
	}
};

const lineAt = (text: string, offset: number): number =>
	text.slice(0, offset).split("\n").length - 1;

// `text` is the string the tokens were lexed from. Marked strips quote markers
// and list indentation from nested block text but keeps one line per source
// line, so offsets in `text` map to lines relative to `firstLine`.
const collectSourceHeadings = (
	text: string,
	tokens: Token[],
	firstLine: number
): SourceHeading[] => {
	const headings: SourceHeading[] = [];
	let cursor = 0;
	for (const token of tokens) {
		const rawText = token.raw ?? "";
		const foundAt = rawText ? text.indexOf(rawText, cursor) : cursor;
		const start = foundAt >= 0 ? foundAt : cursor;
		const line = firstLine + lineAt(text, start);
		appendSourceHeading(token, line, headings);
		if (token.type === "blockquote") {
			const quote = token as Tokens.Blockquote;
			headings.push(...collectSourceHeadings(quote.text, quote.tokens, line));
		} else if (token.type === "list") {
			const list = token as Tokens.List;
			let itemCursor = start;
			for (const item of list.items) {
				const itemAt = item.raw ? text.indexOf(item.raw, itemCursor) : -1;
				const itemStart = itemAt >= 0 ? itemAt : itemCursor;
				headings.push(
					...collectSourceHeadings(
						item.text,
						item.tokens,
						firstLine + lineAt(text, itemStart)
					)
				);
				itemCursor = itemStart + (item.raw?.length ?? 0);
			}
		}
		cursor = start + rawText.length;
	}
	return headings;
};

export const listSourceHeadings = (raw: string): SourceHeading[] => {
	const source = raw.replaceAll(/\r\n?/gu, "\n");
	const { body } = formatFrontmatter(source);
	const prefixLength = source.endsWith(body) ? source.length - body.length : 0;
	const lineOffset = source.slice(0, prefixLength).split("\n").length - 1;
	return collectSourceHeadings(
		body,
		lexer(body, { gfm: true }),
		1 + lineOffset
	);
};

export const renderMarkdown = (raw: string): string => {
	const { body, html } = formatFrontmatter(raw);
	const parsed = marked.parse(body, {
		async: false,
		breaks: false,
		gfm: true,
	}) as string;

	return DOMPurify.sanitize(html + parsed, SAFE_MARKDOWN_OPTIONS);
};

const slugify = (text: string): string => {
	const slug = text
		.toLocaleLowerCase()
		.trim()
		.replaceAll(/[^\p{L}\p{N}]+/gu, "-")
		.replaceAll(/^-+|-+$/gu, "");
	return slug || "section";
};

const getLanguage = (code: HTMLElement): string => {
	const languageClass = [...code.classList].find((name) =>
		name.startsWith("language-")
	);
	return languageClass?.slice("language-".length) || "text";
};

const highlightCode = (
	code: HTMLElement,
	text: string,
	language: string
): void => {
	const highlighted =
		language !== "text" && hljs.getLanguage(language)
			? hljs.highlight(text, { language }).value
			: hljs.highlightAuto(text).value;
	code.innerHTML = highlighted;
	code.classList.add("hljs");
};

const prepareCodeBlock = (
	pre: HTMLPreElement,
	code: HTMLElement
): CodeBlock => {
	const text = code.textContent ?? "";
	const language = getLanguage(code);
	highlightCode(code, text, language);

	const wrapper = document.createElement("div");
	wrapper.className = "mm-code-block";
	pre.parentNode?.insertBefore(wrapper, pre);
	wrapper.append(pre);

	return { language, text };
};

export const highlightSourceLine = (
	source: string,
	language = "markdown"
): string => {
	const supportedLanguage = hljs.getLanguage(language) ? language : "plaintext";
	return hljs.highlight(source, {
		language: supportedLanguage,
		ignoreIllegals: true,
	}).value;
};

export const prepareFormattedContent = (
	container: HTMLElement
): FormattedMarkdown => {
	const headings: Heading[] = [];
	const usedIds = new Map<string, number>();

	for (const heading of container.querySelectorAll<HTMLHeadingElement>(
		"h1, h2, h3, h4, h5, h6"
	)) {
		const text = heading.textContent?.trim() || "Section";
		const baseId = slugify(text);
		const count = usedIds.get(baseId) ?? 0;
		usedIds.set(baseId, count + 1);
		const id = count === 0 ? baseId : `${baseId}-${count}`;
		heading.id = id;
		headings.push({ depth: Number(heading.tagName.slice(1)), id, text });
	}

	for (const link of container.querySelectorAll<HTMLAnchorElement>("a")) {
		link.rel = "noopener noreferrer";
	}

	const codeBlocks: CodeBlock[] = [];
	for (const pre of container.querySelectorAll<HTMLPreElement>("pre")) {
		const code = pre.querySelector<HTMLElement>(":scope > code");
		if (!code || !pre.parentNode) {
			continue;
		}
		codeBlocks.push(prepareCodeBlock(pre, code));
	}

	return { headings, codeBlocks };
};
