/** #601: what a page's prompt and Heedline's own review window say to each other. */
export const REVIEW_PORT = "ns-review";
export const REVIEW_PAGE = "src/review/review.html";

export type ReviewAction = { id: string; label: string; kind?: "primary" | "danger" | "neutral" };

export type ReviewDetails = {
  title: string;
  subtitle?: string;
  kv?: { k: string; v: string }[];
  reasons?: string[];
  actions: ReviewAction[];
};
