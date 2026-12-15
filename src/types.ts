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

export interface Env {
  /** "production" or "development". Used when the caller does not choose. */
  DEFAULT_ENVIRONMENT?: string;
  /** Optional overrides of the API base URLs, mainly for tests. */
  PRODUCTION_API_URL?: string;
  DEVELOPMENT_API_URL?: string;
}
