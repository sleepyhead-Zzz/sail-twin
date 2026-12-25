export const ONBOARDING_STORAGE_KEY = "vela-sim.onboarding.v1";

/** Returns whether the visitor has previously dismissed or completed the onboarding card. */
export function hasDismissedOnboarding(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(ONBOARDING_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/** Persists that the onboarding card has been dismissed, resilient to blocked storage and SSR. */
export function markOnboardingDismissed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(ONBOARDING_STORAGE_KEY, "1");
    return true;
  } catch {
    return false;
  }
}
