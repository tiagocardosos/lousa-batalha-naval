import { apiErrorSchema, type ApiErrorCode } from "@battle/shared";
import type { z } from "zod";

/**
 * Cliente HTTP mínimo da API da PoC.
 *
 * Toda resposta é validada contra o schema do pacote compartilhado. Não é
 * cerimônia: o snapshot durável e o contrato da API são a mesma definição usada
 * pelo servidor, então uma divergência aparece aqui como erro explícito em vez
 * de virar `undefined` renderizado na tela.
 */

/** Erro de API já traduzido para o código do contrato. */
export class ApiRequestError extends Error {
  constructor(
    readonly code: ApiErrorCode | "network_error" | "invalid_response",
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

interface RequestOptions<TSchema extends z.ZodType> {
  method?: "GET" | "POST";
  path: string;
  body?: unknown;
  schema: TSchema;
  /** Códigos HTTP cujo corpo também deve ser lido e validado (ex.: 503 do health). */
  acceptStatus?: readonly number[];
}

export async function request<TSchema extends z.ZodType>({
  method = "GET",
  path,
  body,
  schema,
  acceptStatus = [],
}: RequestOptions<TSchema>): Promise<z.infer<TSchema>> {
  let response: Response;

  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiRequestError("network_error", `falha de rede em ${method} ${path}`);
  }

  const aceitavel = response.ok || acceptStatus.includes(response.status);
  const payload: unknown = await response.json().catch(() => undefined);

  if (!aceitavel) {
    const parsedError = apiErrorSchema.safeParse(payload);
    if (parsedError.success) {
      throw new ApiRequestError(
        parsedError.data.error.code,
        parsedError.data.error.message,
        response.status,
      );
    }
    throw new ApiRequestError(
      "invalid_response",
      `${method} ${path} respondeu ${response.status}`,
      response.status,
    );
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiRequestError(
      "invalid_response",
      `resposta de ${method} ${path} não corresponde ao contrato: ${parsed.error.message}`,
      response.status,
    );
  }

  return parsed.data;
}
