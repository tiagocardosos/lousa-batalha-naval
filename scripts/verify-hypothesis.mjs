/**
 * Verificação automatizada da hipótese da PoC, contra o ambiente Docker no ar.
 *
 *     docker compose up --build -d
 *     npm run verify:hypothesis
 *
 * Dirige um cliente Colyseus real pelo mesmo caminho que o navegador usa —
 * `POST /api/battles/:id/join` e `consumeSeatReservation` — e verifica que o
 * cenário sobrevive ao reinício do servidor.
 *
 * Cobre: RF-01, RF-03, RF-06, RF-07, RF-08, RF-09, RF-10, RF-11, CT-04, CT-07,
 * CT-08 e a restauração pausada do PRD 13.2.
 *
 * NÃO cobre, por exigirem navegador ou espera longa:
 * - CT-01 e CT-02 (F5 com sala ativa e após expirar a reconexão);
 * - CT-03 (descarte por ociosidade, `ROOM_IDLE_TTL_SECONDS`);
 * - CT-05 (reinício do Compose);
 * - CT-06 (duas batalhas abertas em abas separadas).
 *
 * Roteiro manual desses: `.claude/skills/ct-scenarios/SKILL.md`.
 */
import { execSync } from "node:child_process";
import { Client } from "colyseus.js";

const BASE = process.env.BATTLE_BASE_URL ?? "http://localhost:8080";
const WS = BASE.replace(/^http/, "ws") + "/colyseus";
const RAIZ = new URL("..", import.meta.url).pathname;

const espera = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) {
    throw new Error(`${options.method ?? "GET"} ${path} respondeu ${res.status}`);
  }
  return res.json();
}

/** Entra pelo mesmo caminho do frontend: coordenador e reserva de assento. */
async function entrar(battleId, nickname) {
  const { reservation } = await api(`/api/battles/${battleId}/join`, {
    method: "POST",
    body: JSON.stringify({ nickname }),
  });

  const room = await new Client(WS).consumeSeatReservation(reservation);
  room.onMessage("persistence.status", () => {});
  room.onMessage("notice", () => {});
  room.onMessage("command.rejected", (payload) =>
    console.log(`    ! recusado: ${payload.command} (${payload.code})`),
  );
  return room;
}

async function aguardar(predicado, descricao, timeoutMs = 10_000) {
  const limite = Date.now() + timeoutMs;
  while (Date.now() < limite) {
    try {
      if (predicado()) return;
    } catch {
      // o estado só existe depois do primeiro patch decodificado
    }
    await espera(50);
  }
  throw new Error(`tempo limite esperando: ${descricao}`);
}

function contarNavios(room) {
  let total = 0;
  room.state.ships?.forEach(() => total++);
  return total;
}

const resultados = [];
function verificar(nome, ok, detalhe = "") {
  resultados.push({ nome, ok });
  console.log(`  ${ok ? "OK   " : "FALHA"} ${nome}${detalhe ? ` — ${detalhe}` : ""}`);
}

// --- 1. Criar batalha (RF-01) -------------------------------------------------

const criada = await api("/api/battles", {
  method: "POST",
  body: JSON.stringify({ title: "Verificação da hipótese" }),
});
const battleId = criada.battleId;
console.log(`\nbattleId: ${battleId}`);
console.log(`URL:      ${BASE}${criada.url}\n`);

// --- 2. Povoar o cenário ------------------------------------------------------

const clienteA = await entrar(battleId, "cliente-a");
await aguardar(() => clienteA.state.ready === true, "sala pronta para comandos");

clienteA.send("ship.create", {
  kind: "battleship",
  owner: "blue",
  position: { x: 4, y: 6 },
  rotation: 0,
});
clienteA.send("ship.create", {
  kind: "submarine",
  owner: "red",
  position: { x: 12, y: 9 },
  rotation: 90,
});
await aguardar(() => contarNavios(clienteA) === 2, "dois navios sincronizados");
verificar("navios criados e sincronizados", true);

// --- 3. Colaboração ----------------------------------------------------------

const clienteB = await entrar(battleId, "cliente-b");
await aguardar(() => contarNavios(clienteB) === 2, "segundo cliente recebe o cenário");
verificar("segundo cliente recebe o cenário existente", true);

// --- 4. Arraste: preview transitório, commit durável (CT-08, RF-08, RF-09) ----

const shipId = [...clienteA.state.ships.values()][0].id;

// A criação ainda pode ter gravação pendente no debounce; medir a base antes
// disso atribuiria ao preview uma gravação que era do create.
await aguardar(
  () => clienteA.state.dirty === false && clienteA.state.persistedVersion > 0,
  "gravação da criação assentou",
);
const versaoBase = clienteA.state.persistedVersion;

for (let passo = 1; passo <= 12; passo += 1) {
  clienteA.send("ship.move.preview", {
    shipId,
    position: { x: 4 + passo * 0.5, y: 6 },
    rotation: 0,
  });
  await espera(30);
}

await aguardar(() => clienteB.state.previews?.size === 1, "preview visível para o outro cliente");
verificar("preview é colaborativo", true);

await espera(1_200); // maior que PERSISTENCE_DEBOUNCE_MS
const versaoAposPreview = clienteA.state.persistedVersion;
verificar(
  "preview NÃO gera gravação",
  versaoAposPreview === versaoBase,
  `v${versaoBase} → v${versaoAposPreview}`,
);

clienteA.send("ship.move.commit", { shipId, position: { x: 10, y: 6 }, rotation: 45 });
await aguardar(
  () =>
    clienteA.state.ships.get(shipId)?.x === 10 &&
    clienteA.state.persistedVersion > versaoAposPreview,
  "commit gravado",
);
verificar(
  "commit gera exatamente uma gravação",
  clienteA.state.persistedVersion === versaoAposPreview + 1,
  `v${versaoAposPreview} → v${clienteA.state.persistedVersion}`,
);

await aguardar(() => clienteA.state.previews.size === 0, "preview limpo");
verificar("preview é descartado após o commit", true);

// --- 5. Rota e execução ------------------------------------------------------

clienteA.send("route.waypoint.add", { shipId, position: { x: 14, y: 3 } });
clienteA.send("route.waypoint.add", { shipId, position: { x: 17, y: 5 } });
await aguardar(() => clienteA.state.routes.size === 1, "rota criada");
verificar("rota com waypoints criada", true);

clienteA.send("playback.play", {});
await aguardar(() => clienteA.state.playbackMode === "playing", "execução iniciada");
verificar("execução iniciada", true);

await espera(1_200);
const versaoAntesDoReinicio = clienteA.state.persistedVersion;

// --- 6. Reiniciar o servidor (CT-04) ----------------------------------------

await clienteA.leave();
await clienteB.leave();
console.log("\n  reiniciando realtime-server…");

execSync("docker compose restart realtime-server", { cwd: RAIZ, stdio: "ignore" });

for (let tentativa = 0; tentativa < 60; tentativa += 1) {
  try {
    if ((await api("/api/health")).status === "ok") break;
  } catch {
    // ainda subindo
  }
  await espera(1_000);
}
console.log("  servidor no ar\n");

// --- 7. Reabrir pelo mesmo battleId (RF-06, RF-07) --------------------------

const clienteC = await entrar(battleId, "cliente-c");
await aguardar(() => clienteC.state.ready === true, "sala recriada e pronta");

verificar(
  "cenário restaurado após o reinício",
  contarNavios(clienteC) === 2,
  `${contarNavios(clienteC)} navios`,
);
verificar("rota restaurada", clienteC.state.routes.size === 1);

const movido = [...clienteC.state.ships.values()].find((ship) => ship.id === shipId);
verificar(
  "posição do commit preservada",
  movido?.x === 10 && movido?.rotation === 45,
  `x=${movido?.x} proa=${movido?.rotation}°`,
);

verificar(
  "execução restaurada como pausada (PRD 13.2)",
  clienteC.state.playbackMode === "paused",
  `modo=${clienteC.state.playbackMode}`,
);

verificar(
  "versão não regrediu (RF-10)",
  clienteC.state.persistedVersion >= versaoAntesDoReinicio,
  `v${versaoAntesDoReinicio} → v${clienteC.state.persistedVersion}`,
);

console.log(`\n  roomId novo após o reinício: ${clienteC.roomId} — battleId inalterado (ADR 0002)`);

// --- 8. Isolamento entre batalhas (RF-11) -----------------------------------

const outra = await api("/api/battles", {
  method: "POST",
  body: JSON.stringify({ title: "Outra batalha" }),
});
const clienteD = await entrar(outra.battleId, "cliente-d");
await aguardar(() => clienteD.state.ready === true, "segunda batalha pronta");

verificar("batalhas são isoladas", contarNavios(clienteD) === 0 && clienteD.roomId !== clienteC.roomId);

await clienteC.leave();
await clienteD.leave();

// --- Resumo -----------------------------------------------------------------

const falhas = resultados.filter((r) => !r.ok);
console.log(`\n${resultados.length - falhas.length}/${resultados.length} verificações OK`);
console.log(
  "\nFaltam verificar manualmente no navegador: CT-01, CT-02, CT-03, CT-05 e CT-06.\n" +
    "Roteiro em .claude/skills/ct-scenarios/SKILL.md\n",
);

process.exit(falhas.length === 0 ? 0 : 1);
