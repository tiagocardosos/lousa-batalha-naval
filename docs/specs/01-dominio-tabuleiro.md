# Spec 01 — Domínio do tabuleiro

> ## ⚠ Spec derivada — pendente de revisão
>
> O PRD v2 trata de persistência e pressupõe o tabuleiro da v1, mas o documento
> `PRD_PoC_Lousa_Batalha_Naval_Colyseus.md` não está no repositório. Esta spec
> foi **inferida** das menções dispersas no v2 (navios com posição lógica,
> rotação e proprietário; rotas com waypoints; playback com play/pause/reset e
> velocidade; preview de arraste; soft lock expirável).
>
> Os pontos marcados **[inferido]** são decisões minhas, não do PRD. Revise-os
> antes de T-04 — é a task que os transforma em código.

- **Origem:** PRD §8.3, §12.1, §13, inferência
- **Código:** `packages/shared/src/snapshot.ts`

## Tabuleiro

Grade lógica de coordenadas, independente de pixels. Zoom e viewport são locais de cada participante e nunca persistem.

| Campo | Regra |
|---|---|
| `width`, `height` | inteiros, de 4 a 200 **[inferido]** |
| padrão | 20 × 20 **[inferido]** |

Posições são números finitos em coordenadas de tabuleiro. **[inferido]** São fracionários, não inteiros: o arraste livre é o comportamento natural de uma lousa, e travar em células exigiria uma regra de snap que o PRD não menciona.

## Navio

| Campo | Regra |
|---|---|
| `id` | ULID |
| `kind` | `carrier`, `battleship`, `cruiser`, `submarine`, `destroyer` **[inferido]** |
| `name` | 1 a 60 caracteres |
| `owner` | `blue`, `red`, `neutral` — o "proprietário lógico" do §8.3. Não é usuário nem sessão **[inferido]** |
| `position` | posição lógica |
| `rotation` | graus em `[0, 360)`, 0 = norte, sentido horário **[inferido]** |
| `length` | 1 a 6 células **[inferido]** |

Limite de 100 navios por batalha (RNF-05 usa esse número como referência de carga).

**[inferido]** Não há regra de colisão nem de sobreposição entre navios. Uma lousa serve para desenhar cenários, inclusive fisicamente impossíveis; validar posicionamento como num jogo de batalha naval seria uma decisão de produto que o PRD não tomou.

## Rota

Uma rota pertence a exatamente um navio e é uma sequência ordenada de waypoints.

| Campo | Regra |
|---|---|
| `id` | ULID |
| `shipId` | ULID de navio existente — validado no schema |
| `waypoints` | lista ordenada, no máximo 200 por rota **[inferido]** |

Limites: 1.000 waypoints por batalha (RNF-05).

Invariante verificada no schema: uma rota não pode referenciar navio inexistente. Excluir um navio exclui a rota dele.

## Playback

Campos exatamente como o PRD §13.1:

| Campo | Regra |
|---|---|
| `mode` | `editing`, `playing`, `paused`, `finished` |
| `startedAtServerMs` | opcional, relógio do servidor |
| `pausedElapsedMs` | opcional, tempo acumulado antes da pausa |
| `speed` | positivo, até 16 **[inferido: o teto]** |
| velocidade base | `PLAYBACK_UNITS_PER_SECOND = 1.5` células por segundo de cenário **[inferido]** |
| `routesVersion` | invalida animação em curso quando as rotas mudam |

Comportamento após restauração (PRD §13.2, normativo):

| Estado antes | Estado depois |
|---|---|
| `editing` | `editing` |
| `paused` | `paused` |
| `playing` | **`paused`**, com aviso ao usuário |

O aviso é a mensagem `notice` com código `playback.paused_after_restore`.

`playback` nulo significa uma batalha que nunca foi executada — é o estado do snapshot inicial.

### Posição durante a execução

A posição do navio durante a travessia é **derivada**, nunca persistida: o snapshot guarda a rota e o tempo decorrido, e a posição é interpolada a partir disso (`poseAtElapsed` em `packages/shared/src/playback.ts`).

Consequência deliberada: o Reset devolve o navio ao ponto de partida sem precisar de histórico, e a execução não gera gravações — só a **conclusão** da travessia, que muda o modo para `finished`, é durável.

O servidor conta o tempo num laço de simulação de 100 ms e publica `playbackElapsedMs` no estado. O cliente interpola entre tiques com `requestAnimationFrame`, ancorado no valor do servidor. **[inferido]** Isso evita comparar relógios: um navegador adiantado desenharia os navios à frente dos demais participantes.

Tudo isso corre em **tempo de cenário**: a velocidade do playback só converte relógio real em tempo de cenário, e não aparece na geometria. Ver [ADR 0007](../adr/0007-eixo-de-tempo-do-playback.md).

A execução termina quando o último navio chega, mais a cauda necessária para as conquistas em andamento resolverem — ver [Spec 08](08-caps-e-conquista.md).

## Estado transitório

Nunca entra no snapshot (RF-09, PRD §8.3):

- cursor de cada participante;
- seleção atual;
- zoom e viewport;
- preview de arraste;
- soft lock expirável;
- conexão, latência e lista de desconectados;
- token de reconexão.

**[inferido]** O soft lock não foi especificado no v2 além da menção. Proposta mínima: ao iniciar um arraste, o participante adquire um lock sobre o navio, com expiração de poucos segundos, renovado a cada preview e liberado no commit. Serve para evitar que dois participantes arrastem o mesmo navio ao mesmo tempo; não é garantia de exclusão mútua, e o servidor aceita o último commit válido. **Fora do escopo de T-04** — depende de revisão.

## Áreas de conquista e rótulos

Acrescentados depois desta spec, em [Spec 08](08-caps-e-conquista.md). Não vêm do PRD.

## Apresentação

**[inferido]** O navio é desenhado como galhardete em cunha com a ponta na proa, como o marcador do jogo — mais legível em escala pequena que um retângulo, e indica o rumo sem precisar de seta.

A grade recebe rótulos de coordenada nas bordas, letras nas linhas e números nas colunas, derivados de `board.width/height`. Nada disso é persistido. Um tabuleiro 10×10 reproduz a numeração A–J/1–10 do jogo; o padrão atual de 20×20 gera A–T.

## Comandos

O conjunto de comandos e a separação entre commit e transitório estão em [Spec 04](04-protocolo-realtime.md). A interação que os dispara está em [Spec 09](09-interacao-do-tabuleiro.md).
