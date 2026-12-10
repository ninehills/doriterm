import { CORS_PUBLIC_HEADERS, corsPreflightResponse, jsonResponse, methodNotAllowed } from "./http.ts";

const SUPPORTED_SCOPES = ["mcp", "read", "act"] as const;

function respondGetOrHead(request: Request, body: unknown, cacheControl: string): Response {
  if (request.method === "OPTIONS") return corsPreflightResponse();
  if (request.method !== "GET" && request.method !== "HEAD") {
    return methodNotAllowed("GET, HEAD, OPTIONS", CORS_PUBLIC_HEADERS);
  }
  const serialized = JSON.stringify(body);
  return new Response(request.method === "HEAD" ? null : serialized, {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": cacheControl,
      ...CORS_PUBLIC_HEADERS,
    },
  });
}

export function handleWellKnown(request: Request, pathname: string, origin: string): Response | undefined {
  if (!pathname.startsWith("/.well-known/")) return undefined;

  if (
    pathname === "/.well-known/oauth-protected-resource" ||
    pathname === "/.well-known/oauth-protected-resource/mcp"
  ) {
    return respondGetOrHead(
      request,
      {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        scopes_supported: SUPPORTED_SCOPES,
        bearer_methods_supported: ["header"],
        resource_name: "Doriterm",
        logo_uri: `${origin}/icon-192.png`,
        service_documentation: `${origin}/get`,
      },
      "public, max-age=300",
    );
  }

  if (pathname === "/.well-known/oauth-authorization-server" || pathname === "/.well-known/openid-configuration") {
    return respondGetOrHead(
      request,
      {
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        revocation_endpoint: `${origin}/oauth/revoke`,
        jwks_uri: `${origin}/.well-known/jwks.json`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
        code_challenge_methods_supported: ["S256"],
        scopes_supported: SUPPORTED_SCOPES,
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["EdDSA", "ES256"],
        authorization_response_iss_parameter_supported: true,
        logo_uri: `${origin}/icon-192.png`,
        service_documentation: `${origin}/get`,
      },
      "public, max-age=300",
    );
  }

  if (pathname === "/.well-known/jwks.json") {
    return respondGetOrHead(request, { keys: [] }, "public, max-age=3600");
  }

  if (request.method === "OPTIONS") return corsPreflightResponse();
  return jsonResponse({ error: "not_found" }, 404, CORS_PUBLIC_HEADERS);
}
