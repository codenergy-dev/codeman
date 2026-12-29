/**
 * The last look at what leaves the broker: it finds a whole value of the vault, in each spelling
 * of docs/operator/results.md#what-is-looked-for, and refuses the text that holds one.
 *
 * Step 5 of the plan adds what comes before it: hiding sensitive fields, and replacing the vault's
 * values, their pieces and known formats, so that an answer is cleaned instead of refused.
 */

/** Shorter texts appear by chance, and no secret of the vault is shorter. */
const LEAST_LENGTH = 16;

/** Whether a text holds one of the secrets, as it is or in another spelling. */
export function holdsSecret(text: string, secrets: readonly string[]): boolean {
  if (secrets.length === 0) return false;
  const lower = text.toLowerCase();
  const bare = withoutBackslashes(text);
  return secrets.some((secret) => {
    if (secret.length < LEAST_LENGTH) return false;
    const bytes = Buffer.from(secret, "utf8");
    return (
      text.includes(secret) ||
      // JSON inside JSON only adds backslashes, however deep it is.
      bare.includes(withoutBackslashes(JSON.stringify(secret).slice(1, -1))) ||
      text.includes(encodeURIComponent(secret)) ||
      lower.includes(bytes.toString("hex")) ||
      base64Spellings(bytes).some((spelling) => text.includes(spelling))
    );
  });
}

function withoutBackslashes(text: string): string {
  return text.replaceAll("\\", "");
}

/**
 * Base64 depends on where the value starts in what was encoded, so there are three results. The
 * characters at each end also depend on its neighbours, and are left out.
 */
function base64Spellings(bytes: Buffer): string[] {
  return [0, 1, 2].flatMap((before) => {
    const encoded = Buffer.concat([Buffer.alloc(before), bytes]).toString("base64url");
    const whole = encoded.slice(
      Math.ceil((before * 8) / 6),
      Math.floor(((before + bytes.length) * 8) / 6),
    );
    return [whole, whole.replaceAll("-", "+").replaceAll("_", "/")];
  });
}
