# ADR 0002 — `battleId` é a identidade; `roomId` é efêmero

- **Status:** aceito
- **Data:** 29/07/2026
- **Origem:** PRD §2.3, §7, §11

## Contexto

O Colyseus gera um `roomId` por instância de `Room`. É tentador usá-lo como identificador da batalha: já existe, já é único e já vem no SDK. Foi exatamente essa confusão que quebrou a primeira versão — quando a `Room` era descartada, o `roomId` deixava de resolver e a batalha ficava inacessível.

## Decisão

> `battleId` identifica o cenário persistente. `roomId` identifica apenas a `Room` que está sincronizando esse cenário agora.

Regras que decorrem disso, e que valem como invariantes do projeto:

1. `battleId` é gerado no servidor, é imutável e aparece na URL: `/battles/{battleId}`.
2. `roomId` **nunca** é gravado como identidade no banco, nem colocado na URL.
3. Toda reentrada parte do `battleId`, nunca de um `roomId` guardado no cliente.
4. A recuperação funcional não pode depender exclusivamente do token de reconexão (PRD §10.3).
5. `sessionId` identifica uma conexão dentro da `Room`, não um usuário nem uma batalha.

## Consequências

- O fallback do cliente é obrigatório: se a reconexão por token falhar, reentra por `battleId` (RF-05, estado `REJOINING_BY_BATTLE_ID`).
- `roomId` continua útil para diagnóstico e aparece nos logs (RNF-06), mas como dado correlacionável, não como chave.
- A API de entrada recebe `battleId` e devolve uma reserva de assento; o frontend nunca descobre `Room` por conta própria (ver [ADR 0003](0003-uma-room-por-batalha.md)).

## Alternativas rejeitadas

**Fixar `roomId = battleId`.** O Colyseus permite atribuir `this.roomId` durante o `onCreate()`, o que faria o `joinById` funcionar direto e pareceria eliminar o problema. Rejeitado por dois motivos: colide com um `roomId` reciclado de uma sala anterior e volta a acoplar a identidade durável ao ciclo de vida da sala — o defeito original, apenas mais bem escondido.

**Guardar o `roomId` no registro da batalha como identidade.** Só empurraria o problema para o banco: um `roomId` de uma `Room` já descartada é uma referência morta.

## Verificação

CT-03 (Room descartada), CT-04 (reinício do Colyseus) e CT-05 (reinício do Compose) só passam se esta separação for respeitada.
