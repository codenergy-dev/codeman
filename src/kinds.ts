/**
 * The kinds of model (decision 3 of the plan for generators): a `text` model serves a stage's
 * agent; each other kind, a generator, serves that stage's tool of its kind. Alone in its module,
 * so that the gateway, which imports only Node's modules, can read them without the settings.
 */
export const KINDS = ["text", "image", "video", "speech", "music", "3d"] as const;
export type Kind = (typeof KINDS)[number];
export type GeneratorKind = Exclude<Kind, "text">;

export function isKind(text: string): text is Kind {
  return (KINDS as readonly string[]).includes(text);
}
