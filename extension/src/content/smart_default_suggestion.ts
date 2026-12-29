/**
 * "You've allowed this N times. Always allow?", after an "Allow once". Loaded only then, because
 * almost no page needs it and the capture chunk is near its size limit.
 */
import { addAllowlistEntry, getAllowlist, isAllowlisted, type Allowlist } from "../shared/allowlist";
import { getRegistrableDomain } from "../shared/domain";
import { analyzeOutcomesForPair, clearCooldown, isPairOnCooldown, setCooldown } from "../shared/smart_defaults";
import { appendEvent, getPromptOutcomes } from "../shared/storage";
import { showToast } from "./ui_toast";

/** Shows the question once the person has reached the limit for this pair of domains. */
export async function suggestAlwaysAllow(
  sourceDomain: string, destDomain: string, onAdded: (allowlist: Allowlist) => void,
): Promise<void> {
  try {
    const onCooldown = await isPairOnCooldown(sourceDomain, destDomain);
    if (onCooldown) return;

    // Don't suggest adding a pair already on the allowlist. After #307 a historical
    // always_allow outcome keeps counting toward the streak, so a pair the user
    // already made permanent (or re-allowed in options) could otherwise re-surface
    // the toast. Read the live allowlist (not the cached module copy) so an
    // options-page removal correctly re-enables the suggestion. (#315)
    const currentAllowlist = await getAllowlist();
    if (isAllowlisted(currentAllowlist, sourceDomain, destDomain)) return;

    const outcomes = await getPromptOutcomes();
    const suggestion = analyzeOutcomesForPair(outcomes, sourceDomain, destDomain);
    if (!suggestion) return;

    const displayDomain = getRegistrableDomain(destDomain) || destDomain;
    showToast({
      message: `You’ve allowed navigations to ${displayDomain} ${suggestion.allowCount} times. Always allow?`,
      actions: [
        {
          label: "Always Allow",
          onClick: () => {
            void (async () => {
              try {
                await clearCooldown(sourceDomain, destDomain);
                onAdded(await addAllowlistEntry(sourceDomain, destDomain));
                await appendEvent({
                  kind: "nav_allowlist_add",
                  site: sourceDomain,
                  destHost: destDomain,
                  url: location.href,
                });
              } catch {
                // ignore
              }
            })();
          },
        },
      ],
      onDismiss: () => {
        void setCooldown(sourceDomain, destDomain).catch(() => {});
      },
      timeoutMs: 0,
    });
  } catch {
    // Graceful degradation: don't break the main flow
  }
}
