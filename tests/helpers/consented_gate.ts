/**
 * Stands in for sw/consent_gate in worker tests about something else: consent is
 * already given, so events reach the handlers directly. The real gate is tested
 * in consent-gate.test.ts and in e2e/consent.spec.ts.
 */
export const whenConsented = <T>(listener: T): T => listener;
export const whenConsentedMessage = whenConsented;
export const onceConsented = (work: () => void): void => work();
export const askOnInstall = async (): Promise<void> => {};
export const startConsentGate = (): void => {};
