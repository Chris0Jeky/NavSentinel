export const CONTENT_LOADER_HASH_LENGTH: number;
export const UI_GUARD_REVISION_PLACEHOLDER: string;
export function contentLoaderDigest(content: string | Uint8Array): string;
export function contentAddressedLoaderPath(
  loaderPath: string,
  content: string | Uint8Array,
): string;
export function assertContentAddressedLoader(
  loaderPath: string,
  content: string | Uint8Array,
): string;
export function finalizeUiGuardLoader(loaderTemplate: string): {
  content: string;
  revision: string;
};
export function assertUiGuardRevision(content: string | Uint8Array): string;
export const EARLY_MAIN_CLOCK: string;
export const MAIN_GUARD_ONCE: string;
export function composeMainGuardScript(bundle: string): string;
export function assertEarlyMainClock(loader: string): void;
export const EARLY_MAIN_BASE_URI: string;
export const EARLY_MAIN_FORM_TARGET: string;
export const EARLY_MAIN_GET_ATTRIBUTE: string;
export const EARLY_MAIN_CLOSEST: string;
export const EARLY_MAIN_NATIVES: string;
export const EARLY_MAIN_PRELUDE: string;
export function assertEarlyMainPrelude(loader: string): void;
export const UI_FENCE_STATE: string;
export const UI_FOCUS_FENCE: string;
export const EARLY_FRAME_SUBMIT: string;
export function uiGuardLoaderTemplate(chunkPath: string): string;
export function assertUiFocusFence(loader: string | Uint8Array): void;
export const CREDENTIAL_SUBMIT_HOLD: string;
export function credentialLoaderTemplate(chunkPath: string): string;
export function assertCredentialSubmitHold(loader: string): void;
