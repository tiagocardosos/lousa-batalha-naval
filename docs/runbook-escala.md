# Runbook — verificar e observar a topologia com várias réplicas

Como responder, com comando, a "está rodando em mais de um servidor?" e "qual réplica está atendendo esta batalha?".

Aplica-se ao experimento de escala ([ADR 0008](adr/0008-escala-horizontal-por-sharding.md)), não à topologia da PoC. Todos os comandos abaixo foram executados e conferidos.

```bash
npm run up:scale     # sobe realtime-server + rt-2 + rt-3 com NGINX de shard
```

> **Espere ~15 segundos antes de tirar conclusões.** Logo após o `up`, o NGINX pode ter marcado réplicas como falhas passivamente (`max_fails` com janela `fail_timeout`) porque tentou alcançá-las enquanto ainda subiam. Nessa janela o tráfego se concentra numa réplica só, e parece defeito de balanceamento sem ser. Isto já enganou uma investigação inteira.

---

## A distinção que evita a maior confusão

| Pergunta | Como responder | Por quê |
|---|---|---|
| **Quantas réplicas estão vivas?** | `/api/health` repetidas vezes | passa por round-robin, então revela todas |
| **Qual réplica hospeda a batalha X?** | a reserva de assento do `join` | é ela que carrega o `processId` do dono da Room |

`/api/health` pelo NGINX **não** diz qual réplica atende a sua batalha — o `/api/` é sem estado e vai para qualquer uma. Confundir os dois leva a conclusões erradas.

---

## 1. Quantos processos estão de pé

```bash
docker compose -f docker-compose.yml -f docker-compose.scale.yml ps
```

Contagem de réplicas distintas respondendo:

```bash
for i in $(seq 12); do
  curl -s localhost:8080/api/health | jq -r .processId
done | sort | uniq -c
```

Saída esperada com três réplicas — a distribuição é uniforme porque é round-robin:

```
      4 YjG5xW8gP
      4 k4qjVJ3zG
      4 n6w-9lBk4
```

Uma linha só significa uma réplica atendendo. Se as outras estão `healthy` no `ps`, releia o aviso da janela de inicialização acima.

## 2. Mapa `processId` → container

O `processId` é gerado pelo Colyseus no boot e não tem relação com o nome do serviço. Para correlacionar:

```bash
for s in realtime-server rt-2 rt-3; do
  printf "%-16s " "$s"
  docker compose -f docker-compose.yml -f docker-compose.scale.yml \
    exec -T $s wget -qO- http://127.0.0.1:2567/api/health | jq -r .processId
done
```

```
realtime-server  k4qjVJ3zG
rt-2             n6w-9lBk4
rt-3             YjG5xW8gP
```

Note que isto fala com cada réplica **por dentro**, sem passar pelo NGINX — é por isso que responde com certeza qual é qual.

## 3. Qual réplica hospeda uma batalha

```bash
ID=<battleId>
curl -s -X POST "localhost:8080/api/battles/$ID/join" \
  -H 'Content-Type: application/json' -d '{}' \
  | jq '{processId: .reservation.room.processId, roomId: .reservation.room.roomId}'
```

```json
{ "processId": "n6w-9lBk4", "roomId": "vOAclRRJs" }
```

Cruzando com o mapa do passo 2: `n6w-9lBk4` é o `rt-2`. Confirmação independente pelo log:

```bash
docker compose -f docker-compose.yml -f docker-compose.scale.yml logs --since 5m \
  | grep room.created | grep "$ID"
```

```
rt-2-1  | {"timestamp":"…","event":"room.created","battleId":"01KYQHB0S6…",…}
```

O prefixo do `docker compose logs` é o que identifica o container — por isso **não** use `--no-log-prefix` quando o objetivo é saber quem emitiu a linha.

## 4. O que o NGINX decidiu, requisição por requisição

`infra/nginx.shard.conf` usa um `log_format` que registra a chave de shard e o upstream escolhido:

```bash
docker compose -f docker-compose.yml -f docker-compose.scale.yml logs nginx \
  --no-log-prefix --since 2m | grep colyseus
```

```
192.168.32.1 "GET /colyseus/b/01KYQ…/matchmake/… HTTP/1.1" 200 shard=01KYQ… upstream=192.168.32.5:2567
```

É a evidência mais direta de que o sharding está agindo: `shard=` preenchido e o `upstream=` correspondente.

`shard=` **vazio** em tráfego de `/colyseus/` significa que o cliente não está pondo o `battleId` no pathname — e aí o hash é constante e tudo cai numa réplica só.

## 5. O sharding está distribuindo?

```bash
for i in $(seq 12); do
  ID=$(node -e "import('ulid').then(m=>console.log(m.ulid()))")
  curl -s -o /dev/null "localhost:8080/colyseus/b/$ID/matchmake/x"
done
docker compose -f docker-compose.yml -f docker-compose.scale.yml logs nginx \
  --no-log-prefix --since 1m | grep "matchmake/x" \
  | grep -oE "upstream=[0-9.]+" | sort | uniq -c
```

```
      4 upstream=192.168.32.4
      2 upstream=192.168.32.5
      6 upstream=192.168.32.6
```

**Distribuição desigual com poucas chaves é esperada, não defeito.** Hash consistente distribui bem no agregado; com 12 chaves e 3 réplicas, 4/2/6 é normal. O que seria defeito é *tudo* numa réplica só com chaves variadas.

## 6. Houve Room duplicada?

Esta é a verificação que importa, e ela é automática:

```bash
docker compose -f docker-compose.yml -f docker-compose.scale.yml logs \
  --since 10m realtime-server rt-2 rt-3 | grep snapshot.version_conflict
```

**Silêncio é aprovação.** Se o roteamento estiver errado, duas réplicas hospedam a mesma batalha, o `UPDATE` otimista de uma delas falha, e o evento aparece com `expectedVersion` e `foundVersion`. Não é preciso inspecionar mais nada para saber que o sharding quebrou.

## 7. Tudo de uma vez

```bash
npm run verify:sharding
```

Sete verificações: distribuição, entradas concorrentes na mesma réplica, reutilização da Room, colaboração dentro do shard, ausência de conflito de versão, e queda de réplica com migração e recarga do PostgreSQL.

---

## Voltar à topologia validada

```bash
npm run down:scale
docker compose up -d
npm run verify:hypothesis    # deve seguir 14/14
```

## O que estes comandos não respondem

Partição de rede, latência entre datacenters, alta disponibilidade do PostgreSQL, e o ponto em que o número de conexões justificaria PgBouncer. Nada disso é observável num Docker local.

E não respondem à pergunta mais importante de todas: **se uma réplica só já não bastava.** Para isso são as métricas do PRD §23, na [Spec 07](specs/07-observabilidade-e-metricas.md) — persistências por minuto e duração de cada uma.
