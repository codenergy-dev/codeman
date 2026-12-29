/** The services that the operator reaches, in the order in which it shows them. */
export const SERVICES = ["github", "google", "openrouter", "runpod", "salad"] as const;
export type ServiceName = (typeof SERVICES)[number];

/** Their names as a person knows them. */
export const TITLES: Readonly<Record<ServiceName, string>> = {
  github: "GitHub",
  google: "Google Cloud",
  openrouter: "OpenRouter",
  runpod: "Runpod",
  salad: "Salad",
};
