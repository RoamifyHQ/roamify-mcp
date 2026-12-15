import type { Env } from "./types";

export type Environment = "production" | "development";

export const API_URLS: Record<Environment, string> = {
  production: "https://api.getroamify.com",
  development: "https://api-dev.getroamify.com",
};

const ALIASES: Record<string, Environment> = {
  production: "production",
  prod: "production",
  live: "production",
  development: "development",
  dev: "development",
  sandbox: "development",
};

export class EnvironmentError extends Error {}

export function isDevPath(pathname: string): boolean {
  return /^\/mcp\/dev\/?$/.test(pathname);
}

export function parseEnvironment(value: string | null | undefined): Environment | undefined {
  return value ? ALIASES[value.trim().toLowerCase()] : undefined;
}

/**
 * Picks the Roamify environment for a request, in this order:
 * the `X-Roamify-Environment` header, the `environment` (or `env`) query
 * parameter, the `/mcp/dev` path, then DEFAULT_ENVIRONMENT.
 */
export function resolveEnvironment(request: Request, env: Env): Environment {
  const url = new URL(request.url);
  const asked =
    request.headers.get("x-roamify-environment") ??
    url.searchParams.get("environment") ??
    url.searchParams.get("env") ??
    (isDevPath(url.pathname) ? "development" : null) ??
    env.DEFAULT_ENVIRONMENT ??
    "production";
  const picked = ALIASES[asked.trim().toLowerCase()];
  if (!picked) {
    throw new EnvironmentError(
      `Unknown Roamify environment "${asked}". Use "production" or "development".`,
    );
  }
  return picked;
}

export function apiBaseUrl(environment: Environment, env: Env): string {
  const override = environment === "production" ? env.PRODUCTION_API_URL : env.DEVELOPMENT_API_URL;
  return (override || API_URLS[environment]).replace(/\/+$/, "");
}
