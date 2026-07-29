import { healthResponseSchema, type HealthResponse } from "@battle/shared";
import { request } from "./client.js";

/**
 * Sonda de saúde do servidor.
 *
 * O status 503 é uma resposta esperada, não um erro de transporte: significa
 * PostgreSQL inalcançável, cenário do CT-09. Por isso entra em `acceptStatus`.
 */
export function fetchHealth(): Promise<HealthResponse> {
  return request({
    path: "/api/health",
    schema: healthResponseSchema,
    acceptStatus: [503],
  });
}
