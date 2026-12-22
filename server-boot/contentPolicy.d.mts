export const GENERAL_POLICY: string;
export const BOOKS_POLICY: string;
export const BOOKS_PAGES: string[];
export function withoutInlineScripts(policy: string, source: string): string;
export function observedPolicy(pathname: string, nonce: string): string;
export function observedStaticPolicy(html: string): string;
