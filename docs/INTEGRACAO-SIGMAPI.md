# Integração SigmaPi → AcquaX Control

O SigmaPi envia ao AcquaX Control as leituras dos medidores e o nível dos reservatórios (caixas d'água). O AcquaX não busca nada no SigmaPi: quem envia é o SigmaPi.

Documentação interativa (Swagger): https://www.acquaxcontrol.com.br/docs/api (seção **Telemetria**).

## Acesso

- Endereço base: `https://www.acquaxcontrol.com.br/api/v1`
- Autenticação: cabeçalho `Authorization: Bearer ak_<id>_<segredo>`
- A chave é criada por um administrador do AcquaX no menu **API** (Gerenciador de API). Ela aparece uma única vez.
  Permissões necessárias: **Leituras → Criação** (medidores) e **Reservatórios → Criação** (caixas).
  A chave pode ser restrita a um condomínio e a uma lista de IPs.
- `Content-Type: application/json`. Limite de 1000 itens por requisição e 300 requisições por minuto.

## 1. Leituras dos medidores

`POST /api/v1/telemetry/meters`

```json
{
  "readings": [
    { "serialNumber": "3617387165", "reading": 1234.567, "readAt": "2026-12-21T14:00:00-03:00" },
    { "serialNumber": "3617387165", "reading": 1234.912, "readAt": "2026-12-21T15:00:00-03:00", "alerts": ["REVERSE_FLOW"] }
  ]
}
```

| Campo | Obrigatório | Descrição |
|---|---|---|
| `serialNumber` | sim | Número de série do medidor (ex. 3617387165) |
| `reading` | sim | Valor **acumulado** do medidor (totalizador), em m³. Não é o consumo do período. |
| `readAt` | sim | Data e hora da leitura em ISO 8601 **com fuso** |
| `alerts` | não | Lista de alarmes do equipamento (ex. `REVERSE_FLOW`, `LEAK`) |

Como o medidor é encontrado: o AcquaX compara `serialNumber` com o campo **GL Id** do medidor e, se não achar, com o **Registro/Chassi**. Não é preciso enviar IDs do AcquaX.

Pode enviar várias leituras por dia para o mesmo medidor.

## 2. Nível dos reservatórios

`POST /api/v1/telemetry/reservoirs`

```json
{
  "readings": [
    { "reservoirName": "Porto Mare 1", "level": 2.35, "readAt": "2026-12-21T14:00:00-03:00", "batteryVoltage": 3.6 },
    { "reservoirName": "Porto Mare 2", "level": 1.80, "readAt": "2026-12-21T14:00:00-03:00" }
  ]
}
```

| Campo | Obrigatório | Descrição |
|---|---|---|
| `reservoirName` ou `reservoirId` | sim | Nome do reservatório como está cadastrado no AcquaX (sem diferenciar maiúsculas) ou o ID do AcquaX |
| `level` | sim | Nível da água em **metros** |
| `readAt` | sim | Data e hora da leitura em ISO 8601 com fuso |
| `rawLevel`, `distance`, `temperature`, `batteryVoltage`, `signalQuality`, `signalStrength`, `deviceName` | não | Dados extras do sensor |

O reservatório precisa estar cadastrado no AcquaX (tela **Reservatórios**) antes do primeiro envio.

## Resposta

```json
{ "received": 2, "created": 2, "duplicates": 0, "errors": [], "summary": "2 gravada(s), 0 já existia(m), 0 recusada(s)." }
```

- `200`: ao menos um item gravado ou já existente. Itens com problema voltam em `errors` (com `index`, a posição no lote, começando em 0) e não impedem os demais.
- `422`: nenhum item aceito. Veja `errors`.
- `400` corpo inválido · `413` mais de 1000 itens · `401` chave inválida · `403` sem permissão, IP ou escopo · `500` erro interno (pode reenviar depois).

**Reenvio é seguro:** a mesma leitura (mesmo medidor ou reservatório e mesma data/hora) não é gravada duas vezes. Ela aparece em `duplicates`. Em caso de falha de rede ou `500`, reenvie o lote inteiro.

## Teste rápido

```bash
curl -X POST https://www.acquaxcontrol.com.br/api/v1/telemetry/meters \
  -H "Authorization: Bearer ak_SUA_CHAVE" \
  -H "Content-Type: application/json" \
  -d '{"readings":[{"serialNumber":"3617387165","reading":1234.567,"readAt":"2026-12-21T14:00:00-03:00"}]}'
```
