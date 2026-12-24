export const SCOPES = ["roamify:read", "roamify:order", "roamify:manage", "roamify:destructive"] as const;
export type Scope = (typeof SCOPES)[number];

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  pathParams: string[];
  queryParams: string[];
  bodyParams: string[];
  /** "flat": body fields are top-level tool inputs. "wrapped": the body is the `body` input. */
  bodyMode: "none" | "flat" | "wrapped";
  needsAuth: boolean;
  /** OAuth scope a caller needs to see and call this tool. */
  scope: Scope;
  tag: string;
  annotations: {
    title: string;
    readOnlyHint: boolean;
    openWorldHint: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
  };
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties: false;
  };
}

/** What the MCP endpoint knows about the caller, from OAuth or from a raw API token. */
export interface RoamifyProps {
  /** The partner's Roamify API token. Kept only in the provider's encrypted grant props. */
  roamifyToken: string;
  environment: "production" | "development";
  scopes: Scope[];
  via: "oauth" | "api-token";
}

export interface Env {
  OAUTH_KV: KVNamespace;
  /** "production" or "development". Used when the caller does not choose. */
  DEFAULT_ENVIRONMENT?: string;
  /** Optional overrides of the API base URLs, mainly for tests. */
  PRODUCTION_API_URL?: string;
  DEVELOPMENT_API_URL?: string;
  /** Replaces the OpenAI domain check token in src/index.ts, if the portal issues a new one. Public by design. */
  OPENAI_APPS_CHALLENGE?: string;
  /** OpenAI's domain check token for the Roamify Partner plugin, on its own hostname. Public by design. */
  OPENAI_PARTNER_APPS_CHALLENGE?: string;
  /** Domain check token from Google Connected Console; comma-separated when there are several. Public by design. */
  GOOGLE_CONNECTED_APPS_TOKENS?: string;
}
