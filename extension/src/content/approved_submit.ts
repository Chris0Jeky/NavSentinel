/**
 * The person approves a sign-in in Heedline's own window (#601), long after the click the page
 * guard saw. A page whose submit handler checks the form and then calls form.submit() was held a
 * second time there. The sign-in guard uses this to tell the page guard first; both content
 * scripts share one instance of this module.
 */
type Grant = (actionUrl: string) => Promise<void>;
let grant: Grant | null = null;

export function onApprovedSubmit(handler: Grant): void {
  grant = handler;
}

/** Resolves once the page guard knows that this address was approved, or can't be told. */
export async function allowApprovedSubmit(actionUrl: string): Promise<void> {
  await grant?.(actionUrl);
}
