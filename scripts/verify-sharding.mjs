/**
 * Verificação do experimento de escala horizontal.
 *
 *   docker compose -f docker-compose.yml -f docker-compose.scale.yml up --build -d
 *   npm run verify:sharding
 *
 * O que se quer provar: com sharding por `battleId` na borda, cada batalha tem
 * **uma** Room autoritativa, sem Redis e sem registro compartilhado — a
 * topologia garante o que normalmente exigiria coordenação distribuída.
 *
 * E o que se quer observar de perto: o `snapshot.version_conflict`. Ele é o
 * sintoma de duas Rooms para a mesma batalha, e é logado como erro com versão
 * esperada e encontrada. Se o roteamento estiver errado, ele aparece — o
 * experimento se autoverifica em vez de depender de inspeção manual.
 */
import { execSync } from "node:child_process";
import { Client } from "colyseus.js";

const BASE = process.env.BATTLE_BASE_URL ?? "http://localhost:8080";
const WS_BASE = BASE.replace(/^http/, "ws");
const RAIZ = new URL("..", import.meta.url).pathname;
const COMPOSE = "docker compose -f docker-compose.yml -f docker-compose.scale.yml";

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

/** Entra pelo mesmo caminho do navegador, incluindo o `battleId` no pathname. */
async function entrar(battleId, nickname) {
  const { reservation } = await api(`/api/battles/${battleId}/join`, {
    method: "POST",
    body: JSON.stringify({ nickname }),
  });

  const room = await new Client(`${WS_BASE}/colyseus/b/${battleId}`).consumeSeatReservation(
    reservation,
  );
  room.onMessage("persistence.status", () => {});
  room.onMessage("notice", () => {});
  room.onMessage("command.rejected", (p) =>
    console.log(`    ! recusado: ${p.command} (${p.code})`),
  );

  return { room, processId: reservation.room.processId, roomId: reservation.room.roomId };
}

async function aguardar(predicado, descricao, timeoutMs = 20_000) {
  const limite = Date.now() + timeoutMs;
  while (Date.now() < limite) {
    try {
      if (predicado()) return;
    } catch {
      // estado ainda não decodificado
    }
    await espera(50);
  }
  throw new Error(`tempo limite esperando: ${descricao}`);
}

const resultados = [];
function verificar(nome, ok, detalhe = "") {
  resultados.push({ nome, ok });
  console.log(`  ${ok ? "OK   " : "FALHA"} ${nome}${detalhe ? ` — ${detalhe}` : ""}`);
}

function contarNavios(room) {
  let total = 0;
  room.state.ships?.forEach(() => total++);
  return total;
}

function logs(desde = "5m") {
  return execSync(`${COMPOSE} logs --no-log-prefix --since ${desde} realtime-server rt-2 rt-3`, {
    cwd: RAIZ,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

// --- 1. Batalhas distintas distribuem entre as réplicas ---------------------

console.log("\ncriando 9 batalhas e observando a distribuição…\n");

const batalhas = [];
for (let i = 0; i < 9; i += 1) {
  const criada = await api("/api/battles", {
    method: "POST",
    body: JSON.stringify({ title: `Shard ${i + 1}` }),
  });
  const entrada = await entrar(criada.battleId, `cliente-${i}`);
  await aguardar(() => entrada.room.state.ready === true, `sala ${i} pronta`);
  batalhas.push({ battleId: criada.battleId, ...entrada });
}

const porProcesso = new Map();
for (const b of batalhas) {
  porProcesso.set(b.processId, (porProcesso.get(b.processId) ?? 0) + 1);
}

for (const [processId, quantidade] of porProcesso) {
  console.log(`    processId ${processId}: ${quantidade} batalha(s)`);
}

verificar(
  "batalhas se espalham por mais de uma réplica",
  porProcesso.size > 1,
  `${porProcesso.size} de 3 réplicas em uso`,
);

// --- 2. Uma Room autoritativa por batalha, atravessando o balanceador -------

const alvo = batalhas[0];

const concorrentes = await Promise.all([
  entrar(alvo.battleId, "concorrente-a"),
  entrar(alvo.battleId, "concorrente-b"),
  entrar(alvo.battleId, "concorrente-c"),
]);

const roomIds = new Set(concorrentes.map((c) => c.roomId));
const processIds = new Set(concorrentes.map((c) => c.processId));

verificar(
  "entradas concorrentes caem na mesma réplica",
  processIds.size === 1 && processIds.has(alvo.processId),
  `processId ${[...processIds].join(", ")}`,
);
verificar(
  "e reutilizam a mesma Room (CT-07 sob balanceamento)",
  roomIds.size === 1 && roomIds.has(alvo.roomId),
  `roomId ${[...roomIds].join(", ")}`,
);

// --- 3. Colaboração real dentro de um shard --------------------------------

alvo.room.send("ship.create", {
  kind: "battleship",
  owner: "blue",
  position: { x: 5, y: 5 },
  rotation: 0,
});
await aguardar(() => contarNavios(concorrentes[0].room) === 1, "navio chega ao outro cliente");
verificar("participantes no mesmo shard se veem", true);

await aguardar(
  () => alvo.room.state.dirty === false && alvo.room.state.persistedVersion > 0,
  "gravação assentou",
);

for (const c of concorrentes) {
  await c.room.leave();
}

// --- 4. Nenhum conflito de versão ------------------------------------------

const conflitos = logs()
  .split("\n")
  .filter((linha) => linha.includes('"event":"snapshot.version_conflict"'));

verificar(
  "nenhum conflito de versão — sinal de que não houve Room duplicada",
  conflitos.length === 0,
  conflitos.length > 0 ? `${conflitos.length} conflito(s)` : "",
);

// --- 5. Queda de uma réplica: as batalhas migram e recarregam do banco -----

const vitima = "rt-2";
console.log(`\n  parando ${vitima} para observar a degradação…`);

const donoAntes = new Map(batalhas.map((b) => [b.battleId, b.processId]));
for (const b of batalhas) {
  await b.room.leave();
}

execSync(`${COMPOSE} stop ${vitima}`, { cwd: RAIZ, stdio: "ignore" });
await espera(3_000);

let migradas = 0;
let atendidas = 0;
for (const b of batalhas) {
  try {
    const reentrada = await entrar(b.battleId, "pos-queda");
    await aguardar(() => reentrada.room.state.ready === true, `reabrir ${b.battleId}`);
    atendidas += 1;
    if (reentrada.processId !== donoAntes.get(b.battleId)) {
      migradas += 1;
    }
    await reentrada.room.leave();
  } catch (erro) {
    console.log(`    ! ${b.battleId} indisponível: ${erro.message}`);
  }
}

verificar(
  "todas as batalhas continuam acessíveis com uma réplica fora",
  atendidas === batalhas.length,
  `${atendidas}/${batalhas.length}`,
);
verificar(
  "as batalhas do shard caído migraram para outra réplica",
  migradas > 0,
  `${migradas} migrada(s), recarregada(s) do PostgreSQL`,
);

console.log(`\n  religando ${vitima}…`);
execSync(`${COMPOSE} start ${vitima}`, { cwd: RAIZ, stdio: "ignore" });

// --- Resumo ---------------------------------------------------------------

const falhas = resultados.filter((r) => !r.ok);
console.log(`\n${resultados.length - falhas.length}/${resultados.length} verificações OK`);
console.log(
  "\nO que este experimento NÃO cobre: partição de rede, latência entre" +
    "\ndatacenters e alta disponibilidade do PostgreSQL.\n",
);

process.exit(falhas.length === 0 ? 0 : 1);
