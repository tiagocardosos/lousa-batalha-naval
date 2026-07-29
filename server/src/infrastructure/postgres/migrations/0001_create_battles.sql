-- Modelo persistente da batalha (PRD 8.1).
--
-- Uma unica tabela e suficiente: a PoC guarda o cenario como snapshot JSONB
-- versionado, nao como event log (PRD 6.2 exclui historico completo e replay).

CREATE TABLE IF NOT EXISTS battles (
    -- ULID de 26 caracteres (PRD 7.2). Cabe em 32 e nunca muda.
    battle_id   VARCHAR(32)  PRIMARY KEY,
    title       VARCHAR(120) NOT NULL,
    status      VARCHAR(20)  NOT NULL DEFAULT 'draft',
    -- Versao otimista: incrementada a cada persistencia aceita (RF-10, PRD 12.4).
    version     BIGINT       NOT NULL DEFAULT 0,
    snapshot    JSONB        NOT NULL,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

    CONSTRAINT battles_status_valid
        CHECK (status IN ('draft', 'playing', 'paused', 'finished')),
    CONSTRAINT battles_version_non_negative
        CHECK (version >= 0)
);

-- Atende `GET /api/battles?limit=20` (PRD 14.3), que lista as batalhas recentes.
CREATE INDEX IF NOT EXISTS battles_created_at_desc_idx
    ON battles (created_at DESC);
