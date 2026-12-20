// Type declarations for login-form-actions.mjs (#801 login-form survey in measure-fp).
export interface LoginFormAction { pageUrl: string; actionUrl: string }
export interface ClassifiedLoginFormAction extends LoginFormAction { actionHost: string; ipLiteral: boolean }
export function collectLoginFormActionsInPage(): LoginFormAction[];
export function hostIsIpLiteral(hostname: string): boolean;
export function classifyLoginFormActions(entries: readonly LoginFormAction[]): ClassifiedLoginFormAction[];
