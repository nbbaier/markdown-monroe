export interface MarkdownDocument {
	raw: string;
	mimeType: string;
}

const MARKDOWN_MIME_TYPES = new Set([
	"application/markdown",
	"application/x-markdown",
	"text/markdown",
	"text/x-markdown",
]);

const TEXT_MIME_TYPES = new Set([
	"text/plain",
	"text/x-component",
	"application/octet-stream",
]);

const getMimeType = (): string =>
	(document.contentType || "").split(";", 1)[0].trim().toLowerCase();

const isPlainTextDocument = (): boolean => {
	const { body } = document;
	return Boolean(
		body &&
		body.children.length === 1 &&
		body.firstElementChild?.tagName.toLowerCase() === "pre"
	);
};

const looksLikeMarkdown = (raw: string): boolean =>
	[
		/^ {0,3}#{1,6}\s+\S/mu,
		/^ {0,3}(?:```|~~~)/mu,
		/^ {0,3}>\s?/mu,
		/^\s*[-+*]\s+(?:\[[ xX]\]\s+)?\S/mu,
		/^\s*\d+[.)]\s+\S/mu,
		/\[[^\]]+\]\([^\s)]+\)/u,
		/(?:^|\s)(?:\*\*|__)[^\n]+(?:\*\*|__)(?:\s|$)/u,
		/(?:^|\s)~~[^\n]+~~(?:\s|$)/u,
		/^\s*\|?.+\|.+\|?\s*$/mu,
	].some((pattern) => pattern.test(raw));

const getRawText = (): string => document.body?.textContent ?? "";

export const detectMarkdownDocument = (): MarkdownDocument | null => {
	if (
		!document.body ||
		document.documentElement.dataset.markdownMonroe === "viewer"
	) {
		return null;
	}

	const raw = getRawText();
	if (!raw.trim()) {
		return null;
	}

	const mimeType = getMimeType();
	const isMarkdownMime = MARKDOWN_MIME_TYPES.has(mimeType);
	const isTextMime = TEXT_MIME_TYPES.has(mimeType);

	if (isMarkdownMime) {
		return { raw, mimeType };
	}

	if (isTextMime && isPlainTextDocument() && looksLikeMarkdown(raw)) {
		return { raw, mimeType };
	}

	return null;
};
