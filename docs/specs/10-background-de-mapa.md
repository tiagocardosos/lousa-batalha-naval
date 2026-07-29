# Spec 10 — Background de mapa

> ## Especificado, não implementado
>
> Este documento existe para ser executável depois. Nada dele está no código.
> Task correspondente: **T-23** em [backlog.md](../backlog.md).

- **Origem:** funcionalidade além do PRD, pedida a partir de `docs/prints_wows/`
- **Objetivo:** trocar o fundo liso do tabuleiro pela imagem do mapa real do jogo, para o cenário montado parecer com o material de análise

## Por que catálogo embutido e não upload

O §6.2 do PRD exclui "anexos, imagens ou arquivos por batalha". Um catálogo embutido **não** conflita com isso: as imagens são assets estáticos do frontend, versionadas com o código, e a batalha guarda apenas um identificador. Nada é enviado, nada é armazenado por batalha, nenhum storage novo entra.

Upload por batalha continua fora de escopo. Se algum dia for pedido, é conversa sobre o §6.2, não decisão de implementação.

## Catálogo

`frontend/src/maps/catalog.ts` — lista estática:

```ts
interface MapEntry {
  id: string;              // "shards", "atlantico"
  name: string;            // nome exibido
  asset: string;           // import do arquivo, resolvido pelo Vite
  /** Dimensões da grade que a imagem representa. */
  grid: { width: number; height: number };
}
```

As imagens vivem em `frontend/src/maps/assets/`. O Vite as processa com hash no nome, então cacheiam bem e não exigem rota nova no NGINX.

**Nota de licença:** as capturas em `docs/prints_wows/` são material de terceiros usado como referência de desenho. Antes de embutir imagens de mapa no produto, confirmar a licença de uso. Enquanto isso não estiver claro, o catálogo pode nascer com mapas esquemáticos próprios.

## Contrato durável — `schemaVersion` 3

Acrescenta ao snapshot:

```ts
interface PersistedBackground {
  mapId: string;
  /** Canto superior esquerdo da imagem, em coordenadas de tabuleiro. */
  origin: Position;
  /** Células de tabuleiro cobertas pela largura da imagem. */
  scale: number;
  /** Giro em graus, para mapas cuja orientação não casa com a grade. */
  rotation: number;
}
```

`background: PersistedBackground | null` no `battleSnapshotSchema`, e o passo v2→v3 em `migrateSnapshot` acrescenta `background: null`. Cenários existentes seguem abrindo.

**Opacidade e visibilidade não entram no snapshot.** São preferência de quem está olhando, como zoom e viewport, e vivem em estado local do cliente (RF-09).

## Calibração

O tabuleiro tem coordenadas lógicas; a imagem tem pixels. Casar os dois é o trabalho real desta feature.

Fluxo proposto:

1. escolher o mapa no painel;
2. a imagem entra com `origin` em `{0,0}` e `scale` igual à largura do tabuleiro;
3. arrastar e redimensionar a imagem sobre a grade até os marcos coincidirem;
4. `origin`, `scale` e `rotation` são persistidos por commit, como qualquer outro elemento.

Atalho que dispensa calibração manual: quando `board` tem as mesmas dimensões que `MapEntry.grid`, aplicar `origin = {0,0}` e `scale = width`. Como os mapas do jogo usam grade 10×10, um tabuleiro 10×10 encaixa direto.

**O padrão atual do projeto é 20×20**, que gera coordenadas A–T em vez de A–J. Não foi alterado porque mudaria cenários existentes; a decisão de adotar 10×10 como padrão cabe a esta task.

## Comandos

| Mensagem | Tipo |
|---|---|
| `background.set` | persistente — `mapId` e calibração inicial |
| `background.calibrate.preview` | **transitório** |
| `background.calibrate.commit` | persistente |
| `background.clear` | persistente |

Mesma separação commit/preview do resto (RF-08, RF-09): arrastar a imagem durante a calibração não pode gravar a cada quadro.

## Apresentação

`<image>` como primeiro filho do SVG do tabuleiro, abaixo da grade. As linhas da grade ganham opacidade reduzida quando há imagem, para não competir com ela.

Controle local no painel: mostrar/ocultar e opacidade.

## Fora de escopo desta spec

Recorte por região do mapa, múltiplas camadas, geração de imagem a partir de dados do jogo, e detecção automática de qual mapa a batalha representa.

## Verificação quando implementada

1. escolher um mapa e conferir que a imagem aparece atrás da grade;
2. calibrar arrastando e confirmar que só o commit grava;
3. F5 e reinício do contêiner preservam `mapId` e calibração;
4. um cenário gravado em `schemaVersion` 2 abre e recebe `background: null`;
5. ocultar a imagem não altera a versão do snapshot — é preferência local.
