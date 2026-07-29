# ADR 0007 — O playback trabalha em tempo de cenário

- **Status:** aceito — **corrige um defeito da implementação anterior**
- **Data:** 29/07/2026
- **Origem:** defeito encontrado ao implementar a cauda de conquista

## Contexto

O playback tem dois eixos de tempo que é fácil confundir:

- **relógio real** — quanto tempo o usuário passa assistindo;
- **tempo de cenário** — quanto tempo decorre dentro da batalha representada.

A velocidade do playback é exatamente a razão entre eles: a 8x, um segundo real vale oito segundos de cenário.

## O defeito

A velocidade estava sendo aplicada **nos dois lugares**:

- `elapsedPlaybackMs` multiplicava o decorrido pela velocidade, convertendo relógio real em tempo de cenário — correto;
- `poseAtElapsed` e `pathDurationMs` também multiplicavam as células por segundo pela velocidade — duplicação.

Efeito: a 8x a execução corria **64 vezes** mais rápido no relógio real, não 8. Passou despercebido porque a verificação anterior conferiu o comportamento a 1x, onde a duplicação é invisível, e a 8x só checou "termina".

Apareceu ao calcular a cauda de conquista: `captureSeconds` está em segundos de cenário, e ao dividir pela velocidade para "compensar" ficou evidente que a compensação não deveria existir.

## Decisão

**Toda a geometria do playback trabalha em tempo de cenário.** A velocidade não aparece em `packages/shared/src/playback.ts` nem em `capture.ts`.

Ela existe só na conversão de relógio real para tempo de cenário, em dois lugares:

- servidor: `elapsedPlaybackMs`, que alimenta `playbackElapsedMs` no estado;
- cliente: `usePlaybackClock`, que interpola entre os tiques do servidor.

## Consequências

- `pathDurationMs(path)` e `poseAtElapsed(path, elapsedMs)` perderam o parâmetro de velocidade.
- **A duração de um cenário é uma propriedade dele.** Mudar a velocidade não altera a duração publicada, apenas quanto relógio real se gasta assistindo — o que também é mais intuitivo do que a duração encurtar ao acelerar.
- `captureSeconds` é lido em segundos de cenário, coerente com `durationMs`.
- Mudar a velocidade no meio da execução consolida o já percorrido em `pausedElapsedMs`, então a nova taxa não é aplicada retroativamente.

## Verificação

Dois testes travam a regra:

- `server/tests/domain.test.ts` — "não depende da velocidade do playback": a duração a 1x e a 8x é a mesma;
- verificação no ambiente real — um cenário de 28 s a 8x levou 3,6 s de relógio real contra 3,5 esperados.

O segundo é o que efetivamente pega a duplicação: com ela, o mesmo cenário levaria 0,4 s.
