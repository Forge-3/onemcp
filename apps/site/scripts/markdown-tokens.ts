/** Rough token estimate (≈4 characters per token), sent as x-markdown-tokens like Cloudflare does. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);
