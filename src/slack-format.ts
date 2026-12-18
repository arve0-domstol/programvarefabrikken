export function lagMarkdownSvarPayload(markdown: string): {
	text: string;
	blocks: [{ type: "markdown"; text: string }];
} {
	const kodebiter: string[] = [];
	const marker = (kode: string): string => `\u0000${kodebiter.push(kode) - 1}\u0000`;
	const fallback = markdown
		.replace(/```[^\n]*\n([\s\S]*?)```/g, (_match, kode: string) => marker(kode))
		.replace(/`([^`\n]+)`/g, (_match, kode: string) => marker(kode))
		.replace(/^ {0,3}#{1,6}\s+/gm, "")
		.replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
		.replace(/\*\*(.*?)\*\*/gs, "$1")
		.replace(/__(.*?)__/gs, "$1")
		.replace(/(?<!\w)\*([^*\n]+)\*(?!\w)/g, "$1")
		.replace(/(?<!\w)_([^_\n]+)_(?!\w)/g, "$1")
		.replace(/~~(.*?)~~/gs, "$1")
		.replace(/\u0000(\d+)\u0000/g, (_match, index: string) => kodebiter[Number(index)]!);
	return {
		text: fallback,
		blocks: [{ type: "markdown", text: markdown }],
	};
}
