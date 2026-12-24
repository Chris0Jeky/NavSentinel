export const PAGE_SCRIPTS_FILE: string;
export const UNFINISHED_MANIFEST_FILE: string;
export type PageScript = { id: string; js: string[]; matches: string[]; world: string; [key: string]: unknown };
export function readPageScripts(dist: string): PageScript[];
export function pageScriptFile(dist: string, name: string): string;
export function deferPageScripts(dist: string): void;
export function assertPageScriptsDeferred(dist: string): void;
