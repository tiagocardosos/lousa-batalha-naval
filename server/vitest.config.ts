import { defineConfig } from "vitest/config";

export default defineConfig({
  /**
   * `@colyseus/schema` 3.x declara estado sincronizado com decorators legados
   * (`@type`). O Vitest 4 transforma com oxc, que não herda
   * `experimentalDecorators` do tsconfig do pacote — sem esta configuração o
   * arquivo falha com "Invalid or unexpected token" antes de qualquer teste
   * rodar. Note que é `oxc`, não `esbuild`: configurar `esbuild` aqui é
   * silenciosamente ignorado (o Vite 8 apenas avisa e segue com oxc).
   */
  oxc: {
    decorator: { legacy: true },
    /**
     * `@type` instala accessors no prototype. Se os campos da classe forem
     * emitidos com semântica de `defineProperty` (o padrão de `useDefineForClassFields`),
     * a propriedade própria sombreia o accessor e o encoder nunca vê as
     * mudanças: o estado simplesmente não sincroniza, sem erro nenhum.
     *
     * `setPublicClassFields` só tem efeito quando o oxc realmente reescreve os
     * campos, o que não acontece em target ES2022+, onde eles são sintaxe
     * nativa. Daí o target explícito abaixo do ES2022.
     */
    target: "es2021",
    assumptions: { setPublicClassFields: true },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    /**
     * `config.ts` valida o ambiente na importação e falha sem `DATABASE_URL` —
     * intencional em produção, onde subir sem banco seria pior. Os testes
     * unitários usam repositório em memória e não tocam o PostgreSQL, então um
     * valor padrão basta; os de integração checam a conexão e se auto-pulam.
     */
    env: {
      DATABASE_URL:
        process.env.DATABASE_URL ?? "postgresql://battle_poc:battle_poc@localhost:5432/battle_poc",
      LOG_LEVEL: process.env.LOG_LEVEL ?? "error",
    },
    /**
     * Os testes de integração com PostgreSQL (a partir de T-01) exigem um banco
     * alcançável e se auto-pulam quando `DATABASE_URL` não está definida, para
     * que `npm test` continue útil sem Docker no ar.
     */
    testTimeout: 20_000,
    hookTimeout: 30_000,
    /** Rooms do Colyseus tomam portas; testes em paralelo colidiriam. */
    fileParallelism: false,
  },
});
