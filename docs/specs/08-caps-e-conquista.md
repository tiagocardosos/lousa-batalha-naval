# Spec 08 — Áreas de conquista (CAP)

- **Origem:** funcionalidade além do PRD, pedida a partir de `docs/prints_wows/`
- **Código:** `packages/shared/src/{snapshot,capture}.ts`, `server/src/domain/battle.ts`
- **Decisões:** [ADR 0006](../adr/0006-conquista-derivada.md), [ADR 0007](../adr/0007-eixo-de-tempo-do-playback.md)

O CAP é o círculo identificado por letra que aparece em todo diagrama de análise: uma área que passa a pertencer ao time que permanecer dentro dela pelo tempo configurado.

## Dados duráveis

| Campo | Regra |
|---|---|
| `id` | ULID |
| `label` | uma única letra maiúscula, **única na batalha** |
| `position` | posição lógica do centro |
| `radius` | 0,5 a 6 células, padrão 2 |
| `owner` | `blue`, `red` ou `neutral` — o dono **no instante zero** |
| `captureSeconds` | 1 a 600, padrão 60 |

Limite de 8 CAPs por batalha. A letra é atribuída na criação como a **próxima livre**, reaproveitando letras liberadas por exclusão: um cenário com A, C e D recebe B, não E.

A unicidade da letra é validada no schema do snapshot, não apenas no comando. Duas letras iguais tornariam ambíguo justamente o elemento que organiza a leitura do diagrama.

## O que não é durável

O dono corrente durante a execução, o progresso de captura e a disputa. Tudo derivado da rota mais o tempo decorrido, como a posição do navio — ver [ADR 0006](../adr/0006-conquista-derivada.md).

## Regras da conquista

Decisões deste projeto, não uma réplica fiel do jogo:

1. um navio **ocupa** a área quando sua posição interpolada está dentro do raio;
2. só um time presente → progresso sobe;
3. times opostos presentes → área **disputada**, progresso congela;
4. progresso completo → o domínio passa àquele time e o contador zera;
5. o time sai antes de completar → progresso **decai** na mesma taxa;
6. navio parado dentro da área conquista igual — é a forma normal de fazê-lo;
7. navio `neutral` marca o cenário mas não disputa;
8. um time que já domina a área não acumula progresso.

O tempo corre em **tempo de cenário**, o mesmo eixo de `playbackDurationMs`.

## Cauda de conquista

`playbackDurationMs` = travessia mais longa **+ cauda de conquista**.

A cauda é o maior `captureSeconds` entre as áreas que terminam ocupadas, e só entra quando algum navio de fato termina dentro de uma. Sem ela a execução acabaria na chegada do último navio, e como a travessia leva segundos contra os 60 s de uma conquista padrão, nenhum CAP jamais seria conquistado.

Posição final de um navio é o fim da rota, ou onde ele já está parado se não tiver rota.

## Simulação

`buildCaptureTimeline()` percorre a execução em passos de 250 ms e devolve, por CAP, uma amostra por passo com dono, progresso, quem está investindo e se está disputado. `captureStateAt()` consulta por instante em busca binária.

A linha do tempo é memoizada por `captureInputsKey()`, que compara as entradas por valor. Refazer a simulação a cada patch — que chega dez vezes por segundo durante a execução — seria desperdício, porque rotas e CAPs não mudam enquanto ninguém edita.

## Comandos

| Mensagem | Efeito |
|---|---|
| `cap.create` | posição obrigatória; raio, dono e tempo opcionais |
| `cap.move.preview` | **transitório**, difundido e descartado |
| `cap.move.commit` | grava a posição |
| `cap.update` | letra, raio, dono inicial, tempo de conquista |
| `cap.delete` | remove |

Recusas: `unknown_cap`, `label_unavailable`, `limit_exceeded`, `out_of_board`.

`resizeBoard` recusa encolher o tabuleiro se algum CAP ficaria fora.

## Apresentação

Círculo com preenchimento semitransparente e contorno na cor do dono, losango interno e a letra ao centro — como no minimapa do jogo. Durante a execução, um arco ao redor mostra o progresso na cor de quem investe, e um traço tracejado interno indica disputa.

O painel lista as áreas com o dono corrente e o progresso, e clicar numa delas a seleciona no tabuleiro.
