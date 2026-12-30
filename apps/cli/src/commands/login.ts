import { reportCaughtError as observeCaughtError } from "@repo/core/diagnostics";
import { Command, Option } from "commander";
import chalk from "chalk";
import { stdin as input } from "node:process";
import { password, isCancel, select, text } from "@clack/prompts";
import { CLOUD_API_URL, CLOUD_DASHBOARD_URL } from "@repo/core";
import { OpenshipClient, HttpClient, ApiError } from "@repo/sdk/client";
import {
  addContext,
  DEFAULT_CONTEXT,
  getActiveContext,
  getContext,
  setActiveContext,
  withCommandContext,
} from "../lib/config";
import { localConnectionEndpoints } from "../lib/local-connection";
import { fetchCaps } from "../lib/caps";
import { err, info, isJsonMode, ok, printJson } from "../lib/output";
import { exitCommand } from "../lib/command-exit";
import { readSecret } from "../lib/command-input";
import { discoverPublicInstanceApi } from "../lib/public-instance-api";

export interface LoginOptions {
  sso?: boolean;
  token?: string;
  tokenFile?: string;
  cloud?: boolean;
  apiUrl?: string;
  dashboardUrl?: string;
  context?: string;
  organization?: string;
}

export async function promptSelfHostedUrl(): Promise<string> {
  const answer = await text({
    message: "Self-hosted Dify Apps URL",
    placeholder: "https://ship.example.com",
    validate: (value) => {
      try {
        new HttpClient({ baseUrl: value?.trim() ?? "" });
      } catch (diagnosticFailure) {
        observeCaughtError(diagnosticFailure, "cli/commands/login");
        return "Enter the full HTTP(S) URL of your Dify Apps instance.";
      }
    },
  });
  if (isCancel(answer)) exitCommand(0);
  return answer.trim();
}

async function openLoginUrl(url: string) {
  try {
    const { default: open } = await import("open");
    await open(url);
  } catch (error) {
    // Best effort. Both login paths also print the URL.
    observeCaughtError(error, "cli/commands/login");
  }
}

async function startSso(apiUrl: string, dashboardUrl: string) {
  const infoAt = (baseUrl: string) => new OpenshipClient({ baseUrl, timeoutMs: 8000 }).system.info();
  const { authProviders } = await infoAt(apiUrl).catch(async error => {
    if (error instanceof ApiError && (error.status === 404 || error.message === "Invalid JSON response")) {
      const discovered = await discoverPublicInstanceApi(apiUrl);
      if (discovered) return infoAt(discovered);
    }
    throw error;
  });
  const oidc = authProviders?.find(provider => provider.id === "oidc");
  if (!oidc) {
    const message = "OIDC / Dify Portal SSO is not configured on this instance yet.";
    if (isJsonMode()) printJson({ configured: false, message });
    else info(message);
    return;
  }
  // shortcut: Better Auth needs a browser POST, use a direct link when a GET entrypoint is available.
  const dashboard = new HttpClient({ baseUrl: dashboardUrl }).apiUrl.slice(0, -4);
  const url = `${dashboard}/login?provider=oidc&returnTo=%2Fsettings`;
  if (isJsonMode()) return printJson({ configured: true, provider: oidc.id, url });
  info(`Choose ${oidc.name || "OIDC"} at ${url}\nThen use a Personal Access Token from Settings for CLI access.`);
  if (input.isTTY) await openLoginUrl(url);
}

/** Shared by the login command and the first-run connection chooser. */
export async function runLogin(options: LoginOptions = {}): Promise<void> {
  const opts = { ...options };
  let contextName =
    opts.context || (opts.cloud ? "cloud" : opts.apiUrl ? DEFAULT_CONTEXT : getActiveContext());
  if (
    !opts.cloud &&
    !opts.apiUrl &&
    !getContext(contextName).apiUrl &&
    !opts.token &&
    !opts.tokenFile &&
    !isJsonMode() &&
    input.isTTY
  ) {
    const target = await select({
      message: "Connect to",
      options: [
        { value: "cloud", label: "Managed cloud" },
        { value: "selfhosted", label: "Self-hosted Dify Apps" },
      ],
    });
    if (isCancel(target)) exitCommand(0);
    if (target === "cloud") {
      opts.cloud = true;
      contextName = opts.context || "cloud";
    } else {
      opts.apiUrl = await promptSelfHostedUrl();
      contextName = opts.context || new URL(opts.apiUrl).host;
    }
  }
  // Re-authenticate at the same endpoints unless the operator overrides them.
  const existing = getContext(contextName);
  const local =
    !opts.cloud && !opts.apiUrl && !existing.apiUrl ? localConnectionEndpoints() : undefined;
  let apiUrl = opts.cloud ? CLOUD_API_URL : opts.apiUrl || existing.apiUrl || local!.apiUrl;
  const normalizedApi = new HttpClient({ baseUrl: apiUrl }).apiUrl;
  const sameEndpoint =
    existing.apiUrl && new HttpClient({ baseUrl: existing.apiUrl }).apiUrl === normalizedApi;
  const dashboardUrl = opts.cloud
    ? CLOUD_DASHBOARD_URL
    : opts.dashboardUrl ||
      (sameEndpoint ? existing.dashboardUrl : undefined) ||
      local?.dashboardUrl ||
      normalizedApi.slice(0, -4).replace(/\/api\/proxy$/, "");

  if (opts.sso) return startSso(apiUrl, dashboardUrl);
  let token: string | undefined = opts.tokenFile ? readSecret(opts.tokenFile) : opts.token;

  // Interactive: open the PAT settings page and read a pasted token.
  if (!token) {
    if (isJsonMode() || !input.isTTY) {
      err("Pass --token-file <file> (or - for stdin), or --token for non-interactive login.");
      exitCommand(1);
    }
    const settingsUrl = `${dashboardUrl}/settings`;
    info(
      chalk.bold("\n  Sign in with a Personal Access Token\n") +
        chalk.dim("  Create a Personal Access Token in Settings → Personal Access Tokens,\n") +
        chalk.dim("  then paste it here.\n"),
    );
    await openLoginUrl(settingsUrl);
    info(chalk.dim("  If the browser didn't open, visit:\n") + chalk.cyan(`  ${settingsUrl}\n`));

    const answer = await password({ message: "Paste your Personal Access Token" });
    if (isCancel(answer)) exitCommand(0);
    token = answer;
  }

  token = token?.trim();
  if (!token) {
    err("No token provided.");
    exitCommand(1);
  }
  if (!token.startsWith("opsh_pat_")) {
    err(chalk.red("\n  That doesn't look like a Personal Access Token (expected opsh_pat_…).\n"));
    exitCommand(1);
  }

  // Validate the token against an authenticated endpoint before storing.
  // 200 → valid; 403 → valid but lacks settings:read scope (still usable).
  let scoped = false;
  for (let attempt = 0; ; attempt++) {
    try {
      const client = new OpenshipClient({ baseUrl: apiUrl, token, timeoutMs: 8000 });
      await client.tokens.list();
      break;
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        scoped = true;
        break;
      }
      // A missing/non-JSON route can mean the supplied URL is the dashboard.
      // An actual authentication refusal must never switch endpoints.
      if (attempt === 0 && !opts.cloud && error instanceof ApiError &&
        (error.status === 404 || error.message === "Invalid JSON response")) {
        const discovered = await discoverPublicInstanceApi(apiUrl);
        if (discovered) { apiUrl = discovered; continue; }
      }
      err(
        error instanceof ApiError && error.status === 401
          ? "Token rejected by the API. Check that it is valid and not revoked."
          : `Could not validate the token at ${apiUrl}. Check the API URL and connectivity.`,
      );
      exitCommand(1);
    }
  }

  addContext(contextName, {
    apiUrl,
    dashboardUrl,
    token,
    ...(opts.organization ? { organizationId: opts.organization } : {}),
  });
  setActiveContext(contextName);

  // Best-effort capability discovery so later commands can gate offline.
  await withCommandContext(() => fetchCaps({ force: true, context: contextName })).catch(
    (diagnosticFailure) => { observeCaughtError(diagnosticFailure, "cli/commands/login"); return undefined; },
  );

  if (isJsonMode()) {
    printJson({
      authenticated: true,
      context: contextName,
      apiUrl,
      dashboardUrl,
      scoped,
      ...(opts.organization ? { organizationId: opts.organization } : {}),
    });
    return;
  }
  ok(`Logged in (context "${contextName}").`);
  if (scoped) {
    info(chalk.dim("  (Token lacks settings:read scope — some commands may be limited.)\n"));
  }
}

export const loginCommand = new Command("login")
  .description("Connect with a Personal Access Token or open the instance's SSO sign-in page")
  .addOption(new Option("--sso", "Open or print the OIDC / Dify Portal sign-in URL").conflicts(["token", "tokenFile"]))
  .addOption(
    new Option("--token <token>", "Personal Access Token (opsh_pat_...)").conflicts("tokenFile"),
  )
  .option(
    "--token-file <file>",
    "Token file, or - for stdin (keeps credentials out of process arguments)",
  )
  .addOption(
    new Option("--cloud", "Connect to the managed cloud").hideHelp().conflicts(["apiUrl", "dashboardUrl"]),
  )
  .option("--api-url <url>", "API or public instance URL (prompts on a fresh interactive login)")
  .option("--dashboard-url <url>", "Dashboard URL if different from the API's public instance URL")
  .option(
    "--context <name>",
    "Connection name (defaults to the saved connection when logging in again)",
  )
  .option("--organization <id>", "Save a fixed organization for this connection")
  .action(async (_opts, command: Command) => runLogin(command.optsWithGlobals()));
