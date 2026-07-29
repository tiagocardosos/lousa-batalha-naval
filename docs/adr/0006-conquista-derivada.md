# ADR 0006 — Conquista de CAP é derivada, não persistida

- **Status:** aceito
- **Data:** 29/07/2026
- **Origem:** funcionalidade além do PRD; estende o princípio do [ADR 0004](0004-versao-otimista-e-debounce.md)

## Contexto

As áreas de conquista — os "CAPs" do jogo — são o elemento que organiza a leitura de qualquer diagrama de análise. Um time domina a área permanecendo dentro dela pelo tempo configurado, e a área passa a exibir a cor desse time.

A pergunta de desenho não era como desenhar o círculo, e sim **quem é o dono em cada instante e onde esse dado mora**.

Duas saídas possíveis:

1. persistir o dono corrente, atualizado pelo servidor durante a execução;
2. persistir apenas o estado inicial e derivar o resto.

## Decisão

Derivar. O snapshot guarda o que o usuário configurou; o que acontece durante a execução é calculado.

| Durável | Derivado |
|---|---|
| posição, raio, letra | dono corrente durante a execução |
| dono no instante zero | progresso de captura |
| `captureSeconds` | disputa e momento da virada |

É a mesma regra que já vale para a posição do navio durante a travessia. A consequência que a torna atraente: **nenhuma linha de lógica de conquista no servidor** e nenhuma gravação durante a execução. A regra inteira vive em `packages/shared/src/capture.ts`, em funções puras, testável sem Docker e sem banco.

Todos os clientes chegam ao mesmo resultado porque partem dos mesmos dados e do mesmo tempo decorrido, que o servidor publica.

## Linha do tempo em vez de avaliação pontual

"Permanecer por N segundos" depende do histórico, não do instante. Avaliar por amostragem a cada quadro de animação custaria dezenas de milhares de operações por frame.

Então a simulação percorre a execução inteira uma vez, em passos de 250 ms, e produz uma amostra por passo. A consulta por instante é busca binária. A linha do tempo é memoizada por uma chave que compara as entradas por valor — `useMemo` sozinho não bastaria, porque a visão do estado é um objeto novo a cada patch.

## Regras da conquista

Decisões deste projeto, não uma réplica fiel do jogo:

- um navio ocupa a área quando a posição interpolada está dentro do raio;
- só um time presente faz o progresso subir; times opostos deixam a área **disputada** e congelam o progresso;
- progresso completo transfere o domínio e zera o contador;
- o time sai antes de completar e o progresso **decai** na mesma taxa;
- navio parado dentro da área conquista igual: é a forma normal de fazê-lo;
- navio `neutral` marca o cenário mas não disputa.

## A cauda de conquista

Descoberto ao verificar no ambiente real, e o ponto mais importante deste ADR.

A execução terminava quando o último navio chegava. Mas uma travessia típica leva poucos segundos, contra os 60 s de uma conquista padrão — então **nenhum CAP jamais seria conquistado**: o cronômetro acabava antes.

`playbackDurationMs` passou a ser `travessia mais longa + cauda de conquista`, onde a cauda é o maior `captureSeconds` entre as áreas que terminam ocupadas. Só entra quando algum navio de fato termina dentro de uma área — do contrário seria tempo morto assistindo a um cenário parado.

## Alternativas rejeitadas

**Servidor mantendo o dono corrente no estado.** Exigiria lógica de conquista no laço de simulação, gravações durante a execução (contra RF-08), e tiraria a regra do domínio puro. Sem ganho: os clientes chegam ao mesmo resultado sozinhos.

**Duração de cenário configurável, independente das travessias.** Mais flexível e provavelmente o caminho futuro se o playback ganhar mais elementos, mas hoje seria um campo a mais para o usuário administrar sem demanda que o justifique.

## Verificação

`packages/shared/tests/capture.test.ts` cobre cada regra isoladamente. No navegador, verificado com dois cenários simultâneos: uma área progredindo de 5% a 53% até virar azul, e outra permanecendo disputada com times opostos dentro.
