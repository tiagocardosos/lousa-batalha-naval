# Spec 09 — Interação do tabuleiro

- **Origem:** funcionalidade além do PRD
- **Código:** `frontend/src/battle/BattleBoard.tsx`, `frontend/src/pages/BattlePage.tsx`

Não há seletor de ferramenta. O gesto diz a intenção, e o contexto — o que está selecionado — decide o significado.

## Contrato de gestos

```
nada selecionado
  clique na água ....... nada
  duplo clique ......... cria navio, já selecionado

navio selecionado
  clique na água ....... adiciona waypoint à rota
  arrasta o navio ...... preview durante, commit ao soltar
  clique no navio ...... encerra a rota
  Esc .................. encerra a rota
  Delete ............... exclui o navio

CAP ou rótulo selecionado
  arrasta .............. preview durante, commit ao soltar
  Esc .................. desseleciona
  Delete ............... exclui
```

## Por que o clique sem seleção é um no-op

É a decisão que sustenta o resto. Com ela, o duplo clique nunca colide com a colocação de waypoint: os dois cliques que o compõem caem numa lacuna e só o duplo tem efeito.

A alternativa seria adiar a ação do clique simples até fechar a janela do duplo, uns 220 ms. Isso poria latência justo no gesto mais repetido — marcar pontos de rota — e clicar rápido duas vezes para pontos próximos criaria um navio em vez de dois waypoints.

O custo aceito: para criar um segundo navio é preciso encerrar a rota antes, com <kbd>Esc</kbd> ou clicando no navio. O chip flutuante existe para tornar isso visível em vez de tácito.

## Chip de contexto

Um rótulo sobre o tabuleiro diz o que o próximo clique fará:

| Situação | Texto |
|---|---|
| nada selecionado | "Duplo clique na água cria um navio" |
| navio selecionado | "Rota de *nome* — clique para marcar pontos, Esc para concluir" |
| CAP selecionado | "CAP *letra* — arraste para posicionar" |
| rótulo selecionado | "Rótulo — arraste para posicionar" |
| em execução | "Execução em andamento — edição pausada" |

## Seleção unificada

`Selection = { kind: "ship" | "cap" | "annotation", id }`.

Três tipos de elemento são selecionáveis e arrastáveis, então o arraste é genérico: o mesmo código emite preview e commit, e só o despacho da mensagem depende do tipo.

A presença enviada aos outros participantes (`selection.change`) carrega apenas navio — selecionar CAP ou rótulo envia `null`. O que interessa a quem colabora é "quem está mexendo em qual navio".

## Arraste sem movimento

Um `pointerdown` seguido de `pointerup` sem movimento é um clique, não um arraste, e **não** emite commit. Sem essa distinção, cada clique de seleção gravaria o snapshot sem nenhuma alteração.

## Criação de CAP e rótulo

Vem de botão no painel, não de gesto no tabuleiro. O elemento nasce no centro, já selecionado, com um pequeno desvio a cada novo para não empilhar.

A razão é frequência: um cenário tem 3 ou 4 CAPs e um punhado de rótulos, contra muitos navios. Gestos são para o que se repete.

O identificador é gerado no servidor, então o cliente só descobre qual elemento é o novo quando ele chega pelo estado sincronizado — a seleção automática compara com os ids já conhecidos.

## Durante a execução

Arrastar navio fica bloqueado: a posição desenhada é derivada da rota, então ele voltaria ao lugar no quadro seguinte. CAPs e rótulos continuam arrastáveis, porque a posição deles não é derivada.

Editar fora de `CONNECTED` também é bloqueado — ver [Spec 06](06-estados-do-frontend.md).

## Teclado

<kbd>Esc</kbd> e <kbd>Delete</kbd> são ignorados enquanto o foco está num campo de texto: o usuário está digitando o texto de um rótulo, não comandando o tabuleiro.
