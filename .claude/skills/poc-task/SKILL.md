---
name: poc-task
description: Procedimento para executar uma task do backlog da PoC de batalha naval (T-01 a T-15). Use ao começar, retomar ou concluir qualquer task de docs/backlog.md, ou quando o usuário pedir "próxima task", "implementar T-0X" ou "o que falta".
---

# Executar uma task do backlog

Mantém a condução uniforme entre sessões e garante que a rastreabilidade não apodreça.

## 1. Antes de escrever código

1. Leia a entrada da task em `docs/backlog.md`: arquivos, spec, requisitos cobertos, verificação.
2. Leia a **spec referenciada por inteiro**. Ela é normativa; o PRD é a origem, mas a spec é o que foi decidido.
3. Se a task cita um ADR, leia o ADR. Vários corrigem o PRD — implementar o PRD literalmente contra um ADR é retrabalho.
4. Confira dependências no grafo ao fim do backlog. Uma task bloqueada não deve começar.
5. Se a spec for a **01 (domínio do tabuleiro)**, verifique se a revisão pendente já aconteceu. Ela é derivada, não vinda do PRD — os pontos marcados `[inferido]` são suposições que o usuário precisa confirmar antes de T-04.

Carregue a skill de área quando aplicável: `/colyseus-room` para `infrastructure/colyseus/**`, `/battle-snapshot` para snapshot, mapper ou persistência.

## 2. Implementando

- Respeite a regra de dependência: `domain` sem I/O, `application` define ports, `infrastructure` implementa.
- Ponha em `packages/shared` tudo que servidor e cliente compartilham, e derive os tipos dos schemas zod.
- Não crie arquivo "para depois". Se um módulo não é usado pela task, ele nasce na task que o usa.
- Revise as invariantes do `CLAUDE.md` antes de commitar. A mais fácil de violar sem perceber é a 4 (preview não persiste).

## 3. Testes

Cada task tem uma verificação declarada — ela é o mínimo, não o alvo.

| Camada | Ferramenta | Precisa de Docker? |
|---|---|---|
| contrato (`packages/shared`) | vitest | não |
| domínio (`server/src/domain`) | vitest | não |
| sala | `@colyseus/testing` | não |
| repositório | vitest + PostgreSQL | sim |
| ponta a ponta | `/ct-scenarios` | sim |

Se um teste exige Docker, faça-o pular por conta própria quando `DATABASE_URL` estiver ausente, para que `npm test` continue útil sem o ambiente no ar.

## 4. Definição de pronto

Nenhum destes é opcional:

- [ ] `npm run typecheck` limpo
- [ ] `npm test` verde
- [ ] a verificação declarada na task foi executada, e o resultado real relatado
- [ ] `docs/rastreabilidade.md` atualizado: estado das linhas RF/RNF/CT afetadas
- [ ] `docs/backlog.md`: estado da task de ☐ para ☑
- [ ] se uma decisão nova foi tomada, ADR novo em `docs/adr/`
- [ ] se o comportamento divergiu da spec, a **spec** foi corrigida — não o contrário, em silêncio

## 5. Ao terminar

Rode `/scope-guard` sobre o diff quando a task tocar dependências, infraestrutura ou adicionar módulo — ele confere que nada do §6.2 entrou.

Relate: o que foi feito, o que a verificação mostrou de fato, e o que ficou de fora e por quê. Se algo não funcionou, diga com a saída real em vez de assumir que passou.
