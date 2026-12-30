import { ENV_MASK } from "./constants";
import { SecretValues } from "./diagnostics/secret-values";
import { looksLikeSecretKey } from "./secret-keys";
import { REDACTED_CREDENTIAL as MASK } from "./url-credentials";

const PRIVATE_KEY =
  /-----BEGIN (?:[A-Z0-9 -]{1,64} )?PRIVATE KEY-----[\s\S]*?(?:(-----END (?:[A-Z0-9 -]{1,64} )?PRIVATE KEY-----)|$)/g;
const USERINFO = /:\/\/[^\s/@"?#]+@/g;
const TOKEN =
  /(?:gh[pousr]_|github_pat_|opsh_pat_|dsa_live_|\bsk-)[\w*-]+|enc1:[\w*+/=-]+|AKIA[0-9A-Z]{16}|(?<![\w-])eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/g;
const BEARER = /(\bBearer[ \t]+)[\w*~+/=:.-]+/gi;

function patterns(text: string) {
  return text.replace(USERINFO, `://${MASK}@`).replace(BEARER, `$1${MASK}`).replace(TOKEN, MASK);
}

function scrub(text: string) {
  return patterns(text.replace(PRIVATE_KEY, MASK));
}

function envValue(entry: unknown) {
  return entry && typeof entry === "object" && "value" in entry ? entry.value : entry;
}

// Log and release history must also cover embedded names and access key IDs.
// AUTH_MODE describes the authentication scheme (e.g. "api_key").
const CREDENTIAL_NAME = /token|^access$|access[_-]?key|(?:database|redis)[_-]?url|auth(?![_-]?mode$)/i;

export function isSecretEnvEntry(key: string, entry: unknown): boolean {
  if (looksLikeSecretKey(key) || CREDENTIAL_NAME.test(key)) return true;
  if (entry && typeof entry === "object" && (
    ("secret" in entry && entry.secret === true) || ("isSecret" in entry && entry.isSecret === true)
  )) return true;
  const value = envValue(entry);
  // Even the shortest syntax match ("sk-x") needs four characters. Explicit
  // secrets above, including single digits, never pass through this guard.
  return typeof value === "string" && value.length >= 4 &&
    (value.includes("vault://") || scrub(value) !== value);
}

/** Classify before dropping names and flags. SecretValues takes confirmed
 * literals only and must keep matching short, explicitly protected values. */
export function envSecretValues(
  env: Readonly<Record<string, unknown>> | null | undefined,
  secretKeys?: ReadonlySet<string>,
): string[] {
  const values: string[] = [];
  for (const [key, entry] of Object.entries(env ?? {})) {
    const value = envValue(entry);
    if (typeof value === "string" && value && (secretKeys?.has(key) || isSecretEnvEntry(key, entry)))
      values.push(value);
  }
  return values;
}

// Match syntax before literals: even a known value of "1" must not break the
// enc1: prefix. A compound literal may itself contain a scrubbed credential.
function literalMatcher(values: readonly string[]) {
  return new SecretValues(values.flatMap((value) => [value, scrub(value)]));
}

export function redactSecrets(text: string, knownSecrets: readonly string[] = []): string {
  if (!knownSecrets.length) return scrub(text);
  return literalMatcher(knownSecrets).redact(scrub(text));
}

const LOG_ASSIGNMENT =
  /\b([\w-]{1,128})(["']?[ \t]*[=:][ \t]*)(?:"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|[^\s?&,;]+)/g;

export function redactLogExcerpt(text: string, knownSecrets: readonly string[] = []): string {
  return redactSecrets(text, knownSecrets).replace(
    LOG_ASSIGNMENT,
    (match, key: string, separator: string) =>
      isSecretEnvEntry(key, "") ? `${key}${separator}${MASK}` : match,
  );
}

// Retain only an unfinished credential, not a whole line. Docker can deliver
// complete log messages without newlines. Match runs once, without retrying
// an end anchor at every position in a long token.
const CANDIDATE =
  /:\/\/[^\s/@"?#]*|(?:gh[pousr]_|github_pat_|opsh_pat_|dsa_live_|\bsk-)[\w*-]*|enc1:[\w*+/=-]*|AKIA[0-9A-Z]{0,16}|(?<![\w-])eyJ[\w*.-]*|\bBearer[ \t]+[\w*~+/=:.-]*|-----BEGIN [A-Z0-9 -]{0,84}/gi;
const prefixes = new Set<string>();
for (const marker of [
  "://",
  "ghp_",
  "gho_",
  "ghu_",
  "ghs_",
  "ghr_",
  "github_pat_",
  "opsh_pat_",
  "dsa_live_",
  "sk-",
  "enc1:",
  "AKIA",
  "eyJ",
  "-----BEGIN ",
]) {
  for (let i = 1; i < marker.length; i++) prefixes.add(marker.slice(0, i));
}

function pendingStart(text: string) {
  for (const match of text.matchAll(CANDIDATE))
    if (match.index + match[0].length === text.length) return match.index;
  // Only Bearer is case-insensitive. Holding an uppercase "O" for opsh_pat_
  // changes ordinary build output boundaries (for example DNS errors).
  const suffix = text.slice(-10);
  for (let i = 0; i < suffix.length; i++) {
    const fragment = suffix.slice(i);
    const bearer = "bearer".startsWith(fragment.toLowerCase());
    if (!bearer && !prefixes.has(fragment)) continue;
    const start = text.length - fragment.length;
    if (start && (bearer || fragment.startsWith("s")) && /\w/.test(text[start - 1])) continue;
    return start;
  }
  return text.length;
}

/** Compile once per logger and keep independent state for each output stream. */
export function createSecretRedactor(knownSecrets: readonly string[] = []) {
  const literals = literalMatcher(knownSecrets);
  return {
    redact: (text: string) => literals.redact(scrub(text)),
    stream: () => secretStream(literals.stream()),
  };
}

export function createSecretStreamRedactor(knownSecrets: readonly string[] = []) {
  return createSecretRedactor(knownSecrets).stream();
}

function secretStream(literals: ReturnType<SecretValues["stream"]>) {
  let pending = "";
  let keyTail: string | undefined;
  let discarding = false;

  function consume(chunk: string, final: boolean) {
    let text = pending + chunk;
    pending = "";
    if (keyTail !== undefined) text = "-----BEGIN PRIVATE KEY-----" + keyTail + text;
    text = text.replace(PRIVATE_KEY, (block, closed) => {
      const continuing = keyTail !== undefined;
      // Only the possible end marker needs to survive a fragmented PEM block.
      keyTail = closed || final ? undefined : block.slice(-96);
      return continuing ? "" : MASK;
    });
    if (discarding) {
      text = text.replace(/^\S+/, "");
      discarding = !final && !text;
    }
    if (final) return patterns(text);
    const hold = pendingStart(text);
    pending = text.slice(hold);
    // Never buffer unbounded input or expose the suffix of an oversized token.
    if (pending.length > 8192) {
      pending = "";
      discarding = true;
      return patterns(text.slice(0, hold)) + MASK;
    }
    return patterns(text.slice(0, hold));
  }

  return {
    write: (chunk: string) => literals.write(consume(chunk, false)),
    end: () => literals.write(consume("", true)) + literals.end(),
  };
}

const SECRET_KEY =
  /(?:^|[_-])(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|secret[_-]?access[_-]?key|authorization)$/i;
const ENV_MAPS = new Set(["env", "envVars", "environment", "buildArgs"]);

export function redactSecretsDeep(
  value: unknown,
  knownSecrets: readonly string[] = [],
  opts: { maskSecretKeys?: boolean; maskValue?: string } = {},
): unknown {
  const literals = literalMatcher(knownSecrets);
  const seen = new WeakSet<object>();
  const mask = opts.maskValue ?? ENV_MASK;
  function visit(item: unknown, depth: number, envMap = false): unknown {
    if (typeof item === "string") return literals.redact(scrub(item));
    if (!item || typeof item !== "object") return item;
    if (depth >= 32 || seen.has(item)) return mask;
    seen.add(item);
    const result = Array.isArray(item)
      ? item.map((child) => visit(child, depth + 1))
      : Object.fromEntries(
          Object.entries(item).map(([key, child]) => {
            // Keep the broader env rules local to variable maps and rows.
            // MCP metadata such as tokenType and confirmationToken must survive.
            if (
              opts.maskSecretKeys !== false &&
              child !== "" && child !== MASK && child !== ENV_MASK && child !== "[redacted]" &&
              ((envMap && isSecretEnvEntry(key, child)) ||
                (key === "value" && "key" in item && typeof item.key === "string" && isSecretEnvEntry(item.key, item)) ||
                (typeof child === "string" && key !== "confirmationToken" &&
                  SECRET_KEY.test(key.replace(/([a-z0-9])([A-Z])/g, "$1_$2"))))
            )
              return [key, mask];
            return [key, visit(child, depth + 1, ENV_MAPS.has(key))];
          }),
        );
    seen.delete(item);
    return result;
  }
  return visit(value, 0);
}
