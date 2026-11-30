import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";
import { lexer, marked, type Token, type Tokens } from "marked";
import { isMap, parseDocument, stringify } from "yaml";

export type Heading = {
	depth: number;
	id: string;
	text: string;
};

export type CodeBlock = {
	language: string;
	text: string;
};

export type FormattedMarkdown = {
	headings: Heading[];
	codeBlocks: CodeBlock[];
};

export type SourceHeading = {
	depth: number;
	line: number;
	text: string;
};

const SAFE_MARKDOWN_OPTIONS = {
	FORBID_TAGS: ["base", "embed", "form", "iframe", "object", "script", "style"],
};

function formatFrontmatter(raw: string): { body: string; html: string } {
	const match =
		/^\uFEFF?---[\t ]*\r?\n([\s\S]*?)^(?:---|\.\.\.)[\t ]*(?:\r?\n|$)/m.exec(
			raw,
		);
	if (match?.index !== 0) return { body: raw, html: "" };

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
		if (!values || Object.keys(values).length === 0) return { body, html: "" };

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
}

function appendSourceHeading(
	source: string,
	token: Token,
	start: number,
	headings: SourceHeading[],
): void {
	const line = source.slice(0, start).split("\n").length;
	if (token.type === "heading") {
		const heading = token as Tokens.Heading;
		headings.push({ depth: heading.depth, line, text: heading.text });
		return;
	}
	if (token.type !== "html") return;
	for (const [index, htmlLine] of (token.raw ?? "").split("\n").entries()) {
		const match = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/i.exec(htmlLine);
		if (!match?.[1] || match[2] === undefined) continue;
		const text = match[2].replace(/<[^>]+>/g, "").trim() || "Section";
		headings.push({
			depth: Number(match[1]),
			line: line + index,
			text,
		});
	}
}

function collectSourceHeadings(
	source: string,
	tokens: Token[],
	origin: number,
): SourceHeading[] {
	const headings: SourceHeading[] = [];
	let cursor = origin;
	for (const token of tokens) {
		const rawText = token.raw ?? "";
		const foundAt = rawText ? source.indexOf(rawText, cursor) : cursor;
		const start = foundAt >= 0 ? foundAt : cursor;
		appendSourceHeading(source, token, start, headings);
		if (token.type === "list") {
			const list = token as Tokens.List;
			let itemCursor = start;
			for (const item of list.items) {
				const itemAt = item.raw
					? source.indexOf(item.raw, itemCursor)
					: itemCursor;
				const itemStart = itemAt >= 0 ? itemAt : itemCursor;
				headings.push(...collectSourceHeadings(source, item.tokens, itemStart));
				itemCursor = itemStart + (item.raw?.length ?? 0);
			}
		} else if (
			token.type !== "heading" &&
			token.type !== "html" &&
			"tokens" in token &&
			Array.isArray(token.tokens)
		) {
			headings.push(
				...collectSourceHeadings(source, token.tokens as Token[], start),
			);
		}
		cursor = start + rawText.length;
	}
	return headings;
}

export function listSourceHeadings(raw: string): SourceHeading[] {
	const { body } = formatFrontmatter(raw);
	const prefixLength = raw.endsWith(body) ? raw.length - body.length : 0;
	const lineOffset = raw.slice(0, prefixLength).split("\n").length - 1;
	return collectSourceHeadings(body, lexer(body, { gfm: true }), 0).map(
		(heading) => ({ ...heading, line: heading.line + lineOffset }),
	);
}

export function renderMarkdown(raw: string): string {
	const { body, html } = formatFrontmatter(raw);
	const parsed = marked.parse(body, {
		async: false,
		breaks: false,
		gfm: true,
	}) as string;

	return DOMPurify.sanitize(html + parsed, SAFE_MARKDOWN_OPTIONS);
}

function slugify(text: string): string {
	const slug = text
		.toLocaleLowerCase()
		.trim()
		.replace(/[^\p{L}\p{N}]+/gu, "-")
		.replace(/^-+|-+$/g, "");
	return slug || "section";
}

function getLanguage(code: HTMLElement): string {
	const languageClass = Array.from(code.classList).find((name) =>
		name.startsWith("language-"),
	);
	return languageClass?.slice("language-".length) || "text";
}

function highlightCode(
	code: HTMLElement,
	text: string,
	language: string,
): void {
	const highlighted =
		language !== "text" && hljs.getLanguage(language)
			? hljs.highlight(text, { language }).value
			: hljs.highlightAuto(text).value;
	code.innerHTML = highlighted;
	code.classList.add("hljs");
}

function prepareCodeBlock(pre: HTMLPreElement, code: HTMLElement): CodeBlock {
	const text = code.textContent ?? "";
	const language = getLanguage(code);
	highlightCode(code, text, language);

	const wrapper = document.createElement("div");
	wrapper.className = "mm-code-block";
	pre.parentNode?.insertBefore(wrapper, pre);
	wrapper.append(pre);

	return { language, text };
}

export function highlightSourceLine(
	source: string,
	language = "markdown",
): string {
	const supportedLanguage = hljs.getLanguage(language) ? language : "plaintext";
	return hljs.highlight(source, {
		language: supportedLanguage,
		ignoreIllegals: true,
	}).value;
}

export function prepareFormattedContent(
	container: HTMLElement,
): FormattedMarkdown {
	const headings: Heading[] = [];
	const usedIds = new Map<string, number>();

	container
		.querySelectorAll<HTMLHeadingElement>("h1, h2, h3, h4, h5, h6")
		.forEach((heading) => {
			const text = heading.textContent?.trim() || "Section";
			const baseId = slugify(text);
			const count = usedIds.get(baseId) ?? 0;
			usedIds.set(baseId, count + 1);
			const id = count === 0 ? baseId : `${baseId}-${count}`;
			heading.id = id;
			headings.push({ depth: Number(heading.tagName.slice(1)), id, text });
		});

	container.querySelectorAll<HTMLAnchorElement>("a").forEach((link) => {
		link.rel = "noopener noreferrer";
	});

	const codeBlocks: CodeBlock[] = [];
	container.querySelectorAll<HTMLPreElement>("pre").forEach((pre) => {
		const code = pre.querySelector<HTMLElement>(":scope > code");
		if (!code || !pre.parentNode) return;
		codeBlocks.push(prepareCodeBlock(pre, code));
	});

	return { headings, codeBlocks };
}
