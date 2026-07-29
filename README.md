# Lousa de Batalha Naval — PoC com persistência

Cenário naval colaborativo em tempo real, onde a batalha sobrevive a F5, ao descarte da sala e ao reinício do servidor.

A ideia central é separar duas identidades que a primeira versão confundia:

```
battleId  →  identifica o cenário persistente (URL, banco, logs)
roomId    →  identifica apenas a Room que sincroniza esse cenário agora
```

O Colyseus é autoritativo enquanto há gente conectada; o PostgreSQL guarda um snapshot versionado. Quando a sala é descartada ou o processo reinicia, uma sala nova carrega o snapshot do mesmo `battleId`. Sem Redis, sem event sourcing, sem infraestrutura distribuída.

## Subir o ambiente

```bash
docker compose up --build -d
```

Aplicação em **http://localhost:8080**.

```bash
curl -s localhost:8080/api/health
# {"status":"ok","database":"up","schemaVersion":1,"uptimeSeconds":12}
```

Abra `http://localhost:8080`, crie uma batalha e você cai na URL dela. No tabuleiro: clique para posicionar navios, arraste para movê-los, e acompanhe o indicador `salvo · vN` no topo.

## Verificar a hipótese

```bash
npm run verify:hypothesis
```

Dirige um cliente Colyseus real pelo mesmo caminho do navegador e confirma que o cenário sobrevive ao reinício do servidor. Verifica que o preview do arraste **não** grava nada, que o commit grava exatamente uma vez, e que uma execução interrompida volta pausada.

Cobre RF-01, RF-03, RF-06 a RF-11, CT-04, CT-07 e CT-08. Os cenários que exigem navegador ou espera longa — CT-01, CT-02, CT-03, CT-05 e CT-06 — têm roteiro manual em `.claude/skills/ct-scenarios/SKILL.md`.

Para experimentar a colaboração, abra a mesma URL em duas abas: navios, rotas e o preview de quem está arrastando aparecem nas duas.

## Durabilidade dos dados

```bash
docker compose down       # PRESERVA as batalhas — o volume continua lá
docker compose down -v    # APAGA todas as batalhas — remove o volume
```

> ⚠ **`docker compose down -v` é destrutivo.** Remove o volume `battle_postgres_data` e, com ele, todas as batalhas. É o comando a evitar durante uma bateria de testes.

## Desenvolvimento local

```bash
npm install
npm run typecheck
npm test
npm run build
```

Para rodar fora do Docker, suba só o banco e aponte a aplicação para ele:

```bash
docker compose up -d postgres
cp .env.example .env
npm run dev:server      # localhost:2567
npm run dev:frontend    # localhost:5173, com proxy para /api e /colyseus
```

## Estrutura

```
packages/shared/   contrato compartilhado: snapshot, protocolo, API, identificadores
server/            domain (puro) · application (ports) · infrastructure (pg, colyseus, http)
frontend/          React + @xyflow/react, rota /battles/:battleId
infra/nginx.conf   borda: /api → servidor · /colyseus → WebSocket · /* → frontend
docs/              ADRs, specs, backlog e rastreabilidade
```

## Estado atual

A hipótese está validada ponta a ponta: criar batalha, editar o cenário em colaboração, e o cenário sobreviver ao descarte da sala e ao reinício do servidor. A interface é deliberadamente mínima — SVG e botões — porque o objetivo era provar a persistência antes de investir em acabamento.

Principais lacunas: os cenários de F5 (CT-01, CT-02) ainda não foram exercitados com queda real de conexão, o tabuleiro não usa React Flow, e a spec do domínio é derivada e precisa de revisão. Detalhes em [docs/rastreabilidade.md](docs/rastreabilidade.md).

| | |
|---|---|
| O que fazer agora | [docs/backlog.md](docs/backlog.md) — T-01 a T-15 |
| Requisito → spec → task → teste | [docs/rastreabilidade.md](docs/rastreabilidade.md) |
| Por que foi decidido assim | [docs/adr/](docs/adr/) |
| Comportamento detalhado | [docs/specs/](docs/specs/) |
| Convenções e invariantes | [CLAUDE.md](CLAUDE.md) |

Documento de origem: `PRD_PoC_Lousa_Batalha_Naval_Colyseus_Persistencia.md`.

## Limitações assumidas

Isto é uma prova de conceito, e não garante zero perda em qualquer falha. Existe uma janela de até 500 ms entre uma alteração em memória e sua gravação; um encerramento abrupto exatamente nessa janela pode perder o último commit. Fora de escopo por decisão: alta disponibilidade, múltiplas instâncias, histórico completo, replay temporal, autenticação e backup automatizado.

Detalhes em [docs/adr/0004](docs/adr/0004-versao-otimista-e-debounce.md) e no PRD §25.
