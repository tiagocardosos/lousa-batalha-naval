import { battlePath, isValidBattleId, type BattleMetadata, type HealthResponse } from "@battle/shared";
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { createBattle, listBattles } from "../api/battles.js";
import { fetchHealth } from "../api/health.js";

/** Tela inicial: cria batalha, lista as recentes e abre por `battleId`. */
export function HomePage() {
  const navigate = useNavigate();

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [battles, setBattles] = useState<BattleMetadata[]>([]);
  const [title, setTitle] = useState("");
  const [battleId, setBattleId] = useState("");
  const [criando, setCriando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const recarregar = useCallback(async () => {
    try {
      setBattles(await listBattles(20));
      setErro(null);
    } catch (falha) {
      setErro(falha instanceof Error ? falha.message : "falha ao listar batalhas");
    }
  }, []);

  useEffect(() => {
    let ativo = true;

    fetchHealth()
      .then((resultado) => {
        if (ativo) {
          setHealth(resultado);
          setHealthError(null);
        }
      })
      .catch((falha: unknown) => {
        if (ativo) {
          setHealth(null);
          setHealthError(falha instanceof Error ? falha.message : "falha ao consultar o servidor");
        }
      });

    void recarregar();

    return () => {
      ativo = false;
    };
  }, [recarregar]);

  async function handleCreate(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setCriando(true);
    setErro(null);

    try {
      const criada = await createBattle({ title: title.trim() || undefined });
      // O servidor devolve a URL canônica; navegar para ela em vez de montá-la
      // no cliente mantém uma fonte só para o formato da rota.
      await navigate(criada.url);
    } catch (falha) {
      setErro(falha instanceof Error ? falha.message : "falha ao criar batalha");
    } finally {
      setCriando(false);
    }
  }

  const idValido = isValidBattleId(battleId.trim());

  return (
    <main className="page">
      <h1>Lousa de Batalha Naval</h1>
      <p className="subtitle">
        Prova de conceito de cenário colaborativo com persistência por <code>battleId</code>.
      </p>

      <h2>Nova batalha</h2>
      <div className="card">
        <form className="row" onSubmit={(event) => void handleCreate(event)}>
          <input
            type="text"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Cenário Atlântico"
            aria-label="título da batalha"
            maxLength={120}
          />
          <button type="submit" disabled={criando}>
            {criando ? "Criando…" : "Criar e abrir"}
          </button>
        </form>
        <p className="hint" style={{ marginBottom: 0 }}>
          O título é opcional. O servidor gera o <code>battleId</code>, que é a identidade
          permanente da batalha.
        </p>
      </div>

      <h2>Batalhas recentes</h2>
      <div className="card">
        {battles.length === 0 ? (
          <p className="hint" style={{ margin: 0 }}>
            Nenhuma batalha ainda.
          </p>
        ) : (
          <table className="battles">
            <thead>
              <tr>
                <th>Título</th>
                <th>Estado</th>
                <th>Versão</th>
                <th>battleId</th>
              </tr>
            </thead>
            <tbody>
              {battles.map((batalha) => (
                <tr key={batalha.battleId}>
                  <td>
                    <a href={battlePath(batalha.battleId)}>{batalha.title}</a>
                  </td>
                  <td>{batalha.status}</td>
                  <td className="mono">v{batalha.version}</td>
                  <td className="mono small">{batalha.battleId}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="row" style={{ marginTop: "0.75rem" }}>
          <button type="button" onClick={() => void recarregar()}>
            Recarregar
          </button>
        </div>
      </div>

      <h2>Abrir por battleId</h2>
      <div className="card">
        <form
          className="row"
          onSubmit={(event) => {
            event.preventDefault();
            if (idValido) {
              void navigate(battlePath(battleId.trim()));
            }
          }}
        >
          <input
            type="text"
            value={battleId}
            onChange={(event) => setBattleId(event.target.value)}
            placeholder="01JX7QAZ51K7E8PZVJHFKB3T4M"
            aria-label="battleId"
            spellCheck={false}
          />
          <button type="submit" disabled={!idValido}>
            Abrir
          </button>
        </form>
        <p className="hint" style={{ marginBottom: 0 }}>
          {battleId.trim() === ""
            ? "Um battleId é um ULID de 26 caracteres, gerado pelo servidor."
            : idValido
              ? "Formato válido."
              : "Formato inválido: esperado um ULID de 26 caracteres."}
        </p>
      </div>

      {erro ? <p className="error-text">{erro}</p> : null}

      <h2>Servidor</h2>
      <div className="card">
        {healthError ? (
          <span className="status">
            <span className="dot dot--error" />
            <span className="error-text">{healthError}</span>
          </span>
        ) : health ? (
          <dl className="facts">
            <dt>Estado</dt>
            <dd>
              <span className="status">
                <span className={health.status === "ok" ? "dot dot--ok" : "dot dot--warn"} />
                {health.status}
              </span>
            </dd>
            <dt>PostgreSQL</dt>
            <dd>
              <span className="status">
                <span className={health.database === "up" ? "dot dot--ok" : "dot dot--error"} />
                {health.database}
              </span>
            </dd>
            <dt>Formato do snapshot</dt>
            <dd className="mono">v{health.schemaVersion}</dd>
          </dl>
        ) : (
          <span className="hint">Consultando…</span>
        )}
      </div>
    </main>
  );
}
