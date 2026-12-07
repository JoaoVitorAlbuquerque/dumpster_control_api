# Prompt — Integração do Front-end com a API (Plataforma Municipal Multi-tenant)

## Contexto

A API (NestJS) evoluiu de um sistema single-tenant de caçambas para uma **plataforma
SaaS multi-tenant** de gestão municipal. Você vai atualizar o front-end para consumir as
novas capacidades: **multi-tenancy, RBAC, refresh tokens, gestão de ativos, relatórios
assíncronos, catálogo de serviços, ordens de serviço com workflow configurável e portal
do cidadão**. A documentação viva (fonte da verdade) está no **Swagger em `GET /docs`**.

---

## 1. Convenções globais (valem para TUDO)

**Base URL:** configurável por env (`VITE_API_URL`).

**Autenticação:** JWT Bearer. Envie `Authorization: Bearer <accessToken>` em todas as
rotas protegidas.

- Payload do access token: `{ sub: accountId, tenantId, role }`. Decodifique no cliente
  para saber o papel do usuário e montar a navegação (mas **nunca confie nele para
  segurança** — a API valida).
- Access token expira em **15min**; refresh token em **7 dias** (rotativo, uso único).

**Multi-tenant — header `x-tenant`:** obrigatório em **todas as rotas públicas**
(`@IsPublic`) para identificar a prefeitura. Valor = **slug** do tenant
(ex.: `moreira-sales`). Rotas autenticadas resolvem o tenant pelo JWT, então `x-tenant`
é dispensável nelas (mas enviar não atrapalha). **Regra prática:** no fluxo público
(login, cadastro, portal do cidadão, solicitação pública, consulta por protocolo) você
DEVE enviar `x-tenant`.

**Correlation id (opcional):** você pode enviar `x-correlation-id`; a API devolve no
header da resposta. Útil para rastrear erros em suporte.

**Rate limiting:** global 100 req/min; rotas de `auth/*` são 10 req/min. Trate
`429 Too Many Requests` com backoff/mensagem amigável.

**Paginação:** endpoints de listagem aceitam `?page=1&limit=20` e retornam
`{ data: [...], totalCount: number }`. Calcule as páginas com `totalCount`.

**Formato de erro:** JSON padronizado do Nest — `{ statusCode, message, error }`
(`message` pode ser string ou array de strings de validação). Trate `401`
(deslogar/refresh), `403` (sem permissão → esconder/negar), `400` (validação → exibir
mensagens), `404`, `409` (conflito, ex.: e-mail/protocolo já usado).

**CORS:** a origem do front precisa estar na allowlist do backend (`CORS_ORIGINS`).
Headers liberados: `Content-Type, Authorization, x-tenant, x-correlation-id`.

### Enums (use para selects, labels e badges)

| Enum                      | Valores                                                                        |
| ------------------------- | ------------------------------------------------------------------------------ |
| **Role**                  | `SUPER_ADMIN`, `ADMIN`, `OPERATOR`, `USER`                                      |
| **Priority**              | `LOW`, `HIGH`                                                                   |
| **Status** (solicitações) | `REQUESTED`, `UNDER_REVIEW`, `APPROVED`, `DELIVERED`, `COMPLETED`, `CANCELLED`  |
| **Activity**              | `CLEANING`, `TREE`, `CONSTRUCTION`, `GROUND`                                    |
| **ReportType**            | `REQUESTS_EXCEL`, `APPROVED_PDF`, `SERVICE_ORDERS_PDF`                          |
| **ReportStatus**          | `PENDING`, `PROCESSING`, `DONE`, `FAILED`                                       |
| **AssetKind**             | `DUMPSTER`, `VEHICLE`, `MACHINE`, `EQUIPMENT`                                   |
| **AssetStatus**           | `AVAILABLE`, `IN_USE`, `MAINTENANCE`, `INACTIVE`                                |
| **AttachmentKind**        | `PHOTO`, `DOCUMENT`                                                             |
| **WorkflowStateCategory** | `OPEN`, `IN_PROGRESS`, `DONE`, `CANCELLED`                                      |

---

## 2. Autenticação e sessão (mudou — refresh tokens)

Todas em `/auth`, **públicas**, exigem `x-tenant`.

| Método | Rota                    | Body                    | Retorno                                                        |
| ------ | ----------------------- | ----------------------- | ------------------------------------------------------------- |
| POST   | `/auth/sign-in`         | `{ email, password }`   | `{ accessToken, refreshToken }`                               |
| POST   | `/auth/sign-up`         | `{ name, cpf, email, password }` | `{ accessToken, refreshToken }` (sempre cria papel `USER`)|
| POST   | `/auth/refresh`         | `{ refreshToken }`      | `{ accessToken, refreshToken }` (**novo par** — o antigo é revogado) |
| POST   | `/auth/logout`          | `{ refreshToken }`      | `{ ok: true }`                                                |
| POST   | `/auth/forgot-password` | `{ email }`             | `{ ok: true }` (sempre ok; e-mail enviado se existir)         |
| POST   | `/auth/reset-password`  | `{ token, newPassword }`| `{ ok: true }`                                                |

**Implemente no cliente HTTP:**

1. Guarde `accessToken` (memória) e `refreshToken` (storage seguro).
2. **Interceptor de request:** injeta `Authorization` e, no fluxo público, `x-tenant`.
3. **Interceptor de response 401:** chame `/auth/refresh` **uma vez**, troque o par de
   tokens, refaça a request original. Como o refresh é **rotativo e de uso único**,
   serialize refreshes concorrentes (fila/mutex) para não invalidar o token. Se o
   refresh falhar → logout.
4. Logout deve chamar `/auth/logout` com o refresh atual.
5. A rota de reset é aberta pelo link `${FRONT_URL}/reset-password?token=...` (a tela lê
   `token` da query).

---

## 3. Matriz de papéis → telas (RBAC)

| Área                                          | USER (cidadão) | OPERATOR | ADMIN | SUPER_ADMIN |
| --------------------------------------------- | :------------: | :------: | :---: | :---------: |
| Portal do cidadão (público)                   |       ✅       |    ✅    |  ✅   |     ✅      |
| Minhas solicitações                           |       ✅       |    ✅    |  ✅   |     ✅      |
| Gestão de solicitações / analytics / relatórios |       —        |    ✅    |  ✅   |     ✅      |
| Ativos (assets) + anexos                      |       —        |    ✅    |  ✅   |     ✅      |
| Categorias de ativos                          |       —        |    —     |  ✅   |     ✅      |
| Serviços / Workflows                          |       —        |    —     |  ✅   |     ✅      |
| Ordens de serviço                             |       —        |    ✅    |  ✅   |     ✅      |
| Gestão de tenants (prefeituras)               |       —        |    —     |   —   |     ✅      |

Monte a navegação a partir do `role` do JWT. `403` da API = fallback de segurança.

---

## 3.1 Gestão e opções de usuários

As rotas são isoladas pelo tenant do JWT. CPF, senha e tokens nunca são devolvidos.

### Administração (`ADMIN`; `SUPER_ADMIN` é bloqueado)

- `GET /accounts?search=&role=&isActive=&page=1&limit=10` retorna
  `{ data, totalCount }`, com `id`, `name`, `email`, `role`, `isActive`,
  `invitationPending`, `createdAt` e `updatedAt`.
- `POST /accounts` recebe `{ name, cpf, email, role }`, cria a conta e envia convite
  de 24 horas para definição da senha.
- `PATCH /accounts/:id` aceita apenas `{ name?, role?, isActive? }`; o administrador
  não pode editar a própria conta.
- `POST /accounts/:id/resend-invite` substitui um convite pendente.
- O link abre `/accept-invite?token=...`; a tela envia `{ token, newPassword }` para
  `POST /auth/accept-invite`.

### Selects (`ADMIN` e `OPERATOR`; `SUPER_ADMIN` é bloqueado)

`GET /accounts/options?context=...` retorna somente `[{ id, name, role }]`:

- `SERVICE_ORDER_ASSIGNEE`: operadores ativos;
- `ASSET_RESPONSIBLE`: administradores e operadores ativos.

A API repete a validação de papel e status ao salvar a associação.

### 3.2 Auditoria — `GET /audit-logs` (mudou, `@Roles(ADMIN)`)

Somente leitura. `POST /audit-logs` e `DELETE /audit-logs/:id` **foram removidos** — a
trilha é escrita pela própria API ao executar a operação auditada, e ninguém a edita pelo
HTTP.

`GET /audit-logs?entity=&entityId=&action=&actorAccountId=&startDate=&endDate=&page=1&limit=20`
retorna `{ data, totalCount }` (antes devolvia a tabela inteira como array — a tela
precisa passar a ler `data`). Ordenação fixa: mais recente primeiro.

- `entity` é o tipo do registro (`Account`, `Request`); `action` é o verbo (`CREATE`,
  `UPDATE`, `SOFT_DELETE`, `CREATE_REQUEST`, `CREATE_PUBLIC_REQUEST`).
- `entityId` é **polimórfico**: só é único dentro de um `entity`, então envie os dois
  juntos ao montar o histórico de um registro.
- `endDate` é **exclusivo** (`createdAt < endDate`), igual ao analytics.
- Cada item traz `actorAccountId` e `actorRole` (o papel de quem agiu, no momento da
  ação), `before`/`after` com o estado dos dois lados, além de `ip` e `userAgent`.
  `actorAccountId` vem `null` em ações do cidadão no portal público.

---

## 4. Tenants — onboarding de prefeituras (NOVO, só `SUPER_ADMIN`)

`/tenants`, autenticado, `@Roles(SUPER_ADMIN)`.

| Método | Rota           | Observações                             |
| ------ | -------------- | --------------------------------------- |
| POST   | `/tenants`     | cria prefeitura **+ admin inicial**     |
| GET    | `/tenants`     | lista                                   |
| GET    | `/tenants/:id` | detalhe                                 |
| PATCH  | `/tenants/:id` | atualiza                                |
| DELETE | `/tenants/:id` | **desativa** (soft)                     |

**Body de criação:**

```json
{
  "slug": "moreira-sales",
  "name": "Prefeitura de Moreira Sales",
  "cnpj": "00.000.000/0001-00",
  "adminName": "Fulano",
  "adminEmail": "admin@pref.gov.br",
  "adminCpf": "000.000.000-00",
  "adminPassword": "senhaForte8+"
}
```

- `slug`: só `[a-z0-9-]`.
- Bloco `admin*`: administrador inicial provisionado junto com a prefeitura.
- **A logo e o limite da cidade não entram aqui** — são dois passos próprios logo após a
  criação (4.1 e 4.2).

`GET /tenants` e `GET /tenants/:id` devolvem, além dos campos do cadastro:
`logoUrl` (URL de CDN, ou ausente) e `hasCityBoundary` (booleano). **A `logoKey` nunca é
exposta**, e o polígono também não vem aqui — pode ter dezenas de KB; busque-o em
`GET /tenants/:id/city-boundary` só quando for desenhar o mapa.

⚠️ **`config` agora é mesclado, não substituído.** Antes, um PATCH parcial apagava o
limite geográfico junto. Você pode mandar só o que mudou.

### 4.1 Limite geográfico da cidade

É o polígono que decide o `insideCity` de cada endereço geocodificado. Duas origens:

**Caminho recomendado — importar do IBGE (sem arquivo nenhum):**

| Método | Rota | Body / Query | Retorno |
| --- | --- | --- | --- |
| GET | `/tenants/ibge/states` | — | `[{ id, sigla, nome }]` |
| GET | `/tenants/ibge/municipalities?uf=PR` | — | `[{ id, nome, uf }]` |
| POST | `/tenants/:id/city-boundary/ibge` | `{ "ibgeCode": "4116109" }` | limite gravado |

**Tela:** dois selects encadeados (UF → município) e um botão "Importar limite oficial".
O `id` do município **é** o `ibgeCode`. A API baixa a malha oficial, valida, simplifica,
arquiva o original e ainda preenche `cityName` e `state` sozinha.

**Alternativa — subir um `.geojson`** (para limite que não é o municipal: distrito, zona
de atendimento). Mesmo fluxo de 3 passos dos outros uploads:

1. `POST /tenants/:id/city-boundary/upload-url` com `{ filename }` → `{ uploadUrl, storageKey }`
2. `PUT` do arquivo **direto no `uploadUrl`** (axios puro, sem `Authorization`)
3. `POST /tenants/:id/city-boundary` com `{ storageKey }` → valida e grava

| Método | Rota | Efeito |
| --- | --- | --- |
| GET | `/tenants/:id/city-boundary` | polígono simplificado + metadados (404 se não houver) |
| DELETE | `/tenants/:id/city-boundary` | remove o limite |

Retorno do limite:

```json
{
  "geoJson": { "type": "FeatureCollection", "features": [ /* ... */ ] },
  "cityName": "Moreira Sales",
  "state": "PR",
  "source": "IBGE",
  "ibgeCode": "4116109",
  "storageKey": "tenants/<id>/geo/<uuid>-ibge-4116109.geojson",
  "pointCount": 412,
  "updatedAt": "2026-07-31T12:00:00.000Z"
}
```

Erros a tratar na tela de upload (todos `400` com mensagem pronta para exibir):
arquivo que não é JSON; arquivo sem `Polygon`/`MultiPolygon`; e **coordenadas não
geográficas** — o caso clássico do arquivo exportado em UTM/metros em vez de WGS84.
Falha do IBGE devolve `503`.

> ⚠️ **`insideCity` agora pode vir `null`.** Antes, prefeitura sem limite configurado caía
> num polígono fixo embutido na API (o de Moreira Sales) e recebia `true`/`false`
> mentirosos. Hoje, sem limite, a resposta é `null` = "não avaliado". Trate os três
> estados: dentro / fora / não avaliado.

### 4.2 Identidade visual

| Método | Rota | Body | Retorno |
| --- | --- | --- | --- |
| POST | `/tenants/:id/logo/upload-url` | `{ filename, contentType }` | `{ uploadUrl, storageKey }` |
| POST | `/tenants/:id/logo` | `{ storageKey, contentType }` | tenant com `logoUrl` |
| DELETE | `/tenants/:id/logo` | — | tenant sem `logoUrl` |

Mesmo fluxo pre-signed de 3 passos da capa de serviço (seção 7) — dá para reaproveitar o
hook. Só aceita `image/*`; trocar a logo apaga a anterior sozinho.

`displayName` e `primaryColor` (`#RRGGBB`) vão por `PATCH /tenants/:id`.

### 4.3 O portal do cidadão lê tudo isso — `GET /public/tenant`

Rota **pública**, exige só o header `x-tenant`. Chame uma vez no boot do portal, antes de
renderizar:

```json
{
  "slug": "moreira-sales",
  "name": "Prefeitura de Moreira Sales",
  "displayName": "Prefeitura Municipal",
  "logoUrl": "https://d1oo....cloudfront.net/tenants/<id>/branding/<uuid>-brasao.png",
  "primaryColor": "#0F62FE",
  "cityName": "Moreira Sales",
  "state": "PR"
}
```

`displayName` cai para `name` quando não configurado. Use `primaryColor` como CSS custom
property (`--brand`) para tematizar o portal inteiro.

---

## 5. Ativos (NOVO) — `/assets` e `/asset-categories`

### "Tipo" × "Categoria" — não confundir

| Conceito | Campo | O que é |
| --- | --- | --- |
| **Tipo** | `Asset.kind` (enum) | Fixo no sistema. Define **quais atributos** o ativo tem (`vehicle`/`machine`/`dumpster`). O usuário escolhe na criação e o formulário muda. |
| **Categoria** | `AssetCategory` | Taxonomia **criada pela prefeitura** ("Caçamba 5m³"). Sempre pertence a um tipo — a categoria **tem** `kind`. |
| Agrupamento de serviço | `Service.group` | Só um rótulo de tela ("Limpeza urbana"). **Não** tem relação com ativos. |

Na prática: ao criar uma categoria, escolha o tipo; ao criar um ativo, escolha a
categoria (o tipo vem junto).

### Categorias — `/asset-categories` (`@Roles(ADMIN)`)

CRUD simples: `POST` `{ kind, name, description? }`, `GET`, `GET /:id`, `PATCH /:id`,
`DELETE /:id`.

### Ativos — `/assets` (`@Roles(ADMIN, OPERATOR)`)

| Método | Rota                                                    | Descrição                                    |
| ------ | ------------------------------------------------------- | -------------------------------------------- |
| POST   | `/assets`                                               | cria ativo (com atributos do tipo)           |
| GET    | `/assets?kind=&status=&categoryId=&search=&page=&limit=`| lista paginada c/ filtros                    |
| GET    | `/assets/:id`                                           | detalhe (extensão do tipo + anexos + histórico)|
| GET    | `/assets/:id/events`                                    | histórico de eventos                         |
| GET    | `/assets/:id/attachments`                               | anexos (com URLs de download)                |
| PATCH  | `/assets/:id`                                           | atualiza (gera eventos de histórico)         |
| DELETE | `/assets/:id`                                           | desativa (soft)                              |

**Body de criação (modelo híbrido — envie só o bloco do `kind`):**

```json
{
  "kind": "VEHICLE",
  "code": "VEIC-001",
  "name": "Caminhão basculante",
  "categoryId": "uuid?",
  "status": "AVAILABLE?",
  "latitude": -23.9,
  "longitude": -52.0,
  "responsibleId": "uuid?",
  "description": "…?",
  "vehicle": { "plate": "", "brand": "", "model": "", "year": 2020, "fuelType": "", "odometer": 0 },
  "machine": { "manufacturer": "", "serialNumber": "", "hourMeter": 0 },
  "dumpster": { "capacityM3": 5, "sizeLabel": "5m³" }
}
```

**Telas:** listagem com filtros (tipo, status, categoria, busca) e badges de status;
formulário dinâmico cujos campos mudam conforme `kind`; página de detalhe com abas
**Dados / Anexos / Histórico**; mapa opcional (lat/lng).

### Upload de anexos — fluxo S3 pre-signed (3 passos, importante)

1. **Pedir URL:** `POST /assets/:id/attachments/upload-url` com
   `{ kind, filename, contentType }` → retorna `{ uploadUrl, storageKey, ... }`.
2. **Enviar ao S3:** `PUT` do arquivo **direto na `uploadUrl`** (sem `Authorization`,
   com header `Content-Type` igual ao informado). Não passa pela API.
3. **Confirmar:** `POST /assets/:id/attachments` com
   `{ kind, storageKey, filename, contentType, size? }` → registra o anexo.

Download: `GET /assets/attachments/:attachmentId/download-url` → `{ downloadUrl }`
(pre-signed, temporário). Sempre buscar na hora de baixar.

> ⚠️ Storage exige S3 configurado no backend. Sem isso, esses endpoints retornam erro
> claro — trate exibindo "upload indisponível".

### 5.1 Manutenção e Custos (NOVO) — `@Roles(ADMIN, OPERATOR)`

O ciclo de manutenção do ativo, o custo real de operação e o controle de abastecimento.

#### Ciclo da manutenção

`SCHEDULED → IN_PROGRESS → DONE` (ou `CANCELLED` a qualquer momento antes de concluir).

| Método | Rota | Efeito |
| --- | --- | --- |
| POST | `/maintenances` | abre (use `startNow: true` para já iniciar) |
| GET | `/maintenances` | lista — filtros `assetId`, `type`, `status`, `startDate`, `endDate`, `page`, `limit` |
| GET | `/maintenances/:id` | detalhe |
| PATCH | `/maintenances/:id` | edita agendamento, descrição e custos |
| POST | `/maintenances/:id/start` | **trava o ativo em `MAINTENANCE`** |
| POST | `/maintenances/:id/finish` | custos + indisponibilidade + devolve o ativo |
| POST | `/maintenances/:id/cancel` | `{ reason }` obrigatório |

Tipos: `PREVENTIVE`, `CORRECTIVE`, `INSPECTION`.

⚠️ **`start` pode devolver `409`** — e a mensagem já diz o que fazer, citando o protocolo:

> `O ativo VEI-0012 está em uso pela OS OS7K2P1Q. Libere o ativo dessa ordem antes de
> iniciar a manutenção.`

Exiba a mensagem da API como está e ofereça um atalho para a OS. Só um ativo `AVAILABLE`
entra em manutenção.

**Enquanto está `IN_PROGRESS`, o ativo some de `GET /services/:id/available-assets`** —
não é possível atribuí-lo a uma OS. Ao finalizar ele volta a `AVAILABLE` sozinho.

Body do `finish`:

```json
{
  "partsCost": 250.50, "laborCost": 120,
  "supplier": "Oficina Central", "invoiceNumber": "NF 4471",
  "meterReading": 80500,
  "description": "Troca de óleo, filtro de ar e de combustível"
}
```

O `meterReading` é a leitura no fechamento (km ou horas): atualiza o ativo e serve de
base para a próxima preventiva. A resposta traz `totalCost` (peças + mão de obra) e
`downtimeHours`, calculados no servidor.

#### Planos preventivos — `/maintenance-plans`

CRUD normal, mais o painel. Um plano aponta para **um ativo (`assetId`) ou uma categoria
inteira (`categoryId`)** — nunca os dois — e precisa de ao menos um intervalo:
`everyKm`, `everyHours` ou `everyDays`.

**`GET /maintenance-plans/due`** é a tela que interessa. Filtros: `assetId`,
`categoryId`, `kind`, `status`.

```json
[{
  "planId": "…", "planName": "Troca de óleo", "type": "PREVENTIVE",
  "asset": { "id": "…", "code": "VEI-0012", "name": "Caminhão", "kind": "VEHICLE" },
  "status": "DUE",
  "basedOn": "LAST_MAINTENANCE",
  "lastMaintenanceAt": "2026-02-11T13:02:00.000Z",
  "kmRemaining": -500, "hoursRemaining": null, "daysRemaining": 42,
  "estimatedCost": 380
}]
```

- **`status`**: `DUE` (vencido — algum intervalo esgotou), `SOON` (dentro dos últimos 10%
  do intervalo) ou `OK`. Já vem ordenado do mais atrasado para o menos.
- **`*Remaining` negativo** = passou do ponto. `-500` em `kmRemaining` é "500 km além do
  previsto".
- **`basedOn`** explica de onde a contagem parte, e é o que evita a dúvida do usuário na
  primeira vez que abre a tela:
  - `LAST_MAINTENANCE` — conta desde o último serviço concluído daquele plano;
  - `NEVER_SERVICED` — **nunca foi feito**, então conta a vida inteira do ativo. Uma
    frota que já existia aparece como `DUE` no primeiro uso; é a resposta correta (o
    serviço não aconteceu). Registre a primeira manutenção e o ciclo passa a contar dali.
- Intervalos que não se aplicam ao tipo do ativo vêm `null` (`kmRemaining` só para
  `VEHICLE`, `hoursRemaining` só para `MACHINE`).

#### Abastecimento — `/assets/:id/fuelings`

⚠️ **Só `VEHICLE` e `MACHINE`.** Em caçamba ou equipamento a API devolve `400`. Esconda a
aba de combustível quando `asset.kind` não for um desses dois.

`POST` com `{ filledAt, liters, pricePerLiter, meterReading, fullTank?, fuelType?,
supplier?, driverId?, note? }`.

- **Não envie `totalCost`** — é `liters × pricePerLiter`, calculado no servidor.
- `meterReading` é **obrigatório** e **não pode ser menor que a leitura atual do ativo**
  (`400`). Odômetro não anda para trás, e um dígito trocado envenena todo o consumo dali
  para frente. Mostre a leitura atual no formulário como referência.
- Cada lançamento **atualiza o odômetro/horímetro do ativo**, que é o que alimenta as
  preventivas por km.

`GET` devolve o histórico (mais recente primeiro) com o consumo de cada trecho:

```json
{ "…": "…", "distanceSincePrevious": 400, "kmPerLiter": 8, "hoursPerLiter": null }
```

⚠️ **`kmPerLiter` só é calculado entre dois abastecimentos de tanque cheio.** Com
`fullTank: false` não se sabe quanto restou no tanque, então qualquer número seria
inventado — nesses casos vem `null`. Na tela, mostre "—" e um tooltip explicando, em vez
de `0`. Maquinário usa `hoursPerLiter` no lugar de `kmPerLiter`.

#### Despesas — `/assets/:id/expenses`

`GET` / `POST` / `PATCH :expenseId` / `DELETE :expenseId`. Categorias: `LICENSING`,
`INSURANCE`, `FINE`, `TIRES`, `TAX`, `DEPRECIATION`, `OTHER`.
Body: `{ category, amount, incurredAt, description?, dueDate?, supplier?, documentNumber? }`.

É o que faz o custo fechar: sem IPVA, seguro e multa, o total por ativo fica sempre
subestimado.

#### Custo de operação

**`GET /assets/:id/costs`** — ficha financeira. Filtros: `startDate`, `endDate`
(padrão: últimos 12 meses) e `bucket` (`month` | `day`).

```json
{
  "asset": { "id": "…", "code": "VEI-0012", "name": "Caminhão", "kind": "VEHICLE" },
  "period": { "startDate": "…", "endDate": "…" },
  "summary": {
    "total": 2950.75, "maintenance": 2000, "fuel": 600, "expenses": 350.75,
    "maintenanceCount": 1, "downtimeHours": 96.5,
    "availabilityRate": 94.7, "costPerDistance": 3.69
  },
  "byMaintenanceType": [{ "type": "CORRECTIVE", "cost": 2000, "count": 1 }],
  "byExpenseCategory": [{ "category": "LICENSING", "amount": 350.75, "count": 1 }],
  "fuel": { "liters": 100, "cost": 600, "entries": 1, "avgPricePerLiter": 6,
            "avgConsumption": 8, "consumptionUnit": "km/L" },
  "meters": { "kind": "ODOMETER", "current": 200800, "traveledInPeriod": 800 },
  "timeSeries": [{ "date": "2026-07", "maintenance": 0, "fuel": 600, "expenses": 0, "total": 600 }]
}
```

**`GET /assets/costs`** — ranking entre ativos, ordenado por custo total. Filtros:
período, `kind`, `categoryId`. É a tela de decisão "consertar ou substituir".

```json
{ "period": { "…": "…" }, "data": [{
  "asset": { "id": "…", "code": "MAQ-003", "name": "Retroescavadeira", "kind": "MACHINE", "category": {} },
  "total": 48200.10, "maintenance": 31000, "fuel": 16200.10, "expenses": 1000,
  "maintenanceCount": 12, "correctiveCount": 10, "correctiveRatio": 83.3,
  "downtimeHours": 412.5
}]}
```

`correctiveRatio` é o número a destacar: um ativo cujas manutenções são quase todas
**corretivas** está falhando, não só envelhecendo. Combinado com `downtimeHours`, é o
argumento para substituição.

Valores monetários vêm como `number` já arredondados (2 casas); `availabilityRate`,
`correctiveRatio` e `consumo` já vêm em % / unidade prontos para exibir. Campos sem base
de cálculo vêm `null` — trate como "—", nunca como zero.

---

## 6. Relatórios assíncronos (NOVO) — `/reports` (`@Roles(ADMIN, OPERATOR)`)

Substitui/complementa os exports síncronos. Fluxo com **polling**:

1. **Solicitar:** `POST /reports` com `{ type, filters? }` → **HTTP 202**
   `{ id, type, status: "PENDING" }`.
   - `REQUESTS_EXCEL` → `filters: { startDate, endDate, status }`
   - `APPROVED_PDF` → `filters: { ids: string[] }`
   - `SERVICE_ORDERS_PDF` → `filters: { ids: string[] }` — **obrigatório** (1 a 500 ids de
     OS). Sem `ids`, ou com algo que não seja UUID, a API responde **400** na hora (não
     cria o relatório). É o PDF assíncrono das OS selecionadas na lista.
2. **Consultar:** `GET /reports/:id` →
   `{ id, type, status, filename, error, createdAt, updatedAt, downloadUrl? }`. Faça
   polling (ex.: a cada 2–3s) enquanto `status ∈ {PENDING, PROCESSING}`.
3. Quando `status === "DONE"`, use `downloadUrl` (pre-signed) para baixar. Se `FAILED`,
   mostre `error`.

**Tela:** botão "Gerar relatório" → modal de filtros → item na lista de relatórios com
badge de status atualizando → botão "Baixar" quando pronto.

### 6.1 Listar, baixar e excluir

| Método | Rota | Retorno |
| --- | --- | --- |
| GET | `/reports` | `{ data: [...], totalCount }` — filtros `type`, `status`, `page`, `limit` |
| GET | `/reports/:id` | status + `downloadUrl` (para o polling) |
| GET | `/reports/:id/download-url` | `{ downloadUrl, filename }` |
| DELETE | `/reports/:id` | `{ ok: true }` — remove o registro **e o arquivo no S3** |

⛔ **Não guarde ids de relatório em `localStorage`.** `GET /reports` já devolve só os
relatórios da prefeitura atual — o backend resolve o tenant pelo JWT. Um id cacheado de
outra prefeitura simplesmente não aparece na lista, o que elimina a tentativa de carregar
um relatório alheio (e o 404 que vinha dela). Ao trocar de prefeitura, basta refazer a
listagem.

Cada item da lista:

```json
{
  "id": "…", "type": "REQUESTS_EXCEL", "status": "DONE",
  "filename": "solicitacoes-….xlsx", "error": null,
  "hasFile": true,
  "requestedById": "…", "filters": { "…": "…" },
  "createdAt": "…", "updatedAt": "…"
}
```

- **`hasFile`** diz se há arquivo para baixar — use-o para habilitar o botão, em vez de
  inferir de `status`. A `storageKey` (caminho no S3) **nunca** é exposta.
- **A listagem não traz `downloadUrl`.** URLs pre-signed são credenciais de curta duração;
  assinar uma por linha entregaria acesso a arquivos que ninguém pediu, e elas expirariam
  numa tela aberta há 20 minutos. **Chame `GET /reports/:id/download-url` no clique** e
  navegue para a URL retornada.
- `GET /reports/:id/download-url` devolve `404` com mensagem pronta quando ainda está
  sendo gerado ou quando falhou — exiba a mensagem da API.

**Exclusão** devolve `409` enquanto `status ∈ {PENDING, PROCESSING}`: apagar nesse momento
deixaria o worker subir o arquivo depois do registro sumir, criando um objeto órfão no S3.
Desabilite o botão de excluir nesses dois status e mostre a mensagem da API se o usuário
insistir.

> Os exports **síncronos** legados ainda existem em `/requests/export/excel`,
> `/requests/approved/pdf`, `/requests/abuse/export` (retornam o arquivo direto como
> blob). Prefira o fluxo assíncrono para relatórios pesados.

---

## 7. Serviços e Workflows (NOVO, `@Roles(ADMIN)`)

### Serviços — `/services`

CRUD. **Body de criação:**

```json
{
  "code": "coleta-entulho",
  "name": "Coleta de entulho",
  "description": "…?",
  "group": "Limpeza urbana",
  "workflowId": "uuid?",
  "assetCategoryId": "uuid?",
  "requiresAsset": true
}
```

- ⚠️ **`category` foi renomeado para `group`** (rótulo de agrupamento na tela). O nome
  antigo confundia com a categoria de ativos — que agora é `assetCategoryId`.
- `workflowId`: se omitido, usa/gera o workflow padrão.
- **`assetCategoryId`**: categoria de ativo que o serviço consome. Define quais ativos
  podem ser atribuídos à OS. Como a categoria carrega o tipo, um serviço de caçamba
  nunca lista veículos. Se `null`, qualquer ativo disponível serve.
- **`requiresAsset`**: se `true`, a OS **não avança** para um estado `IN_PROGRESS` sem
  ativo atribuído (a API devolve `400`).
- `allowsCitizenRequest`: se `true`, o serviço aparece no portal do cidadão.
- `PATCH /services/:id` aceita `{ name?, description?, group?, assetCategoryId?, requiresAsset?, allowsCitizenRequest?, isActive? }`.

#### Imagem de capa do serviço (opcional)

Serviços podem ter uma **imagem de capa** exibida no portal do cidadão (ex.: foto de uma
caçamba ou de um veículo). Fluxo em 3 passos, igual ao de anexos de ativos:

1. **`POST /services/:id/image/upload-url`** com `{ filename, contentType }` →
   `{ uploadUrl, storageKey }`. Só aceita `image/*` (senão `400`).
2. **`PUT` do arquivo direto na `uploadUrl`** (sem `Authorization`, com o mesmo
   `Content-Type`). Não passa pela API.
3. **`POST /services/:id/image`** com `{ storageKey, contentType }` para confirmar.

Para tirar a capa: **`DELETE /services/:id/image`**. Trocar a capa (repetir os 3 passos)
já **remove o arquivo anterior** automaticamente.

A leitura é simples: `GET /services`, `GET /services/:id` e `GET /public/services`
retornam **`imageUrl`** — uma URL **pública, estável e cacheável** servida por CDN
(CloudFront), **sem pre-signed URL** e sem expiração. Pode usar direto no `<img src>` e
deixar o browser cachear. Quando o serviço não tem capa, `imageUrl` vem `undefined`.

> O bucket por trás continua **privado**: quem lê é só o CloudFront, via Origin Access
> Control. Em desenvolvimento sem CDN configurada, a API devolve uma URL pre-signada
> temporária no mesmo campo — o front não muda.

**`GET /services/:id/available-assets`** (`ADMIN`/`OPERATOR`) — retorna os ativos que
podem atender o serviço **agora**: já filtrados pela categoria exigida **e** por
disponibilidade real (livres e não presos a outra OS aberta). Use este endpoint para
popular o select de ativo — não é preciso baixar `/assets` inteiro nem replicar a regra
no front.

### Workflows — `/workflows`

`POST` (criar), `GET` (listar), `GET /:id` (detalhe com estados). **Body de criação
(estados + transições configuráveis):**

```json
{
  "name": "Fluxo de coleta",
  "isDefault": false,
  "states": [
    { "key": "solicitacao", "name": "Solicitação", "order": 0, "isInitial": true, "category": "OPEN" },
    { "key": "execucao", "name": "Execução", "order": 1, "category": "IN_PROGRESS" },
    { "key": "finalizacao", "name": "Finalização", "order": 2, "isFinal": true, "category": "DONE" }
  ],
  "transitions": [
    { "fromKey": "solicitacao", "toKey": "execucao", "allowedRoles": ["ADMIN", "OPERATOR"] },
    { "fromKey": "execucao", "toKey": "finalizacao", "allowedRoles": ["ADMIN", "OPERATOR"] }
  ]
}
```

Regras: exatamente **1 estado `isInitial`** e **≥1 `isFinal`**; as `key` são referências
internas para as transições. Cada tenant recebe automaticamente um **workflow padrão**
("Fluxo padrão") na 1ª criação de serviço: Solicitação → Triagem → Aprovação →
Agendamento → Execução → Finalização (+ Cancelado).

#### Editar workflow — `PATCH /workflows/:id`

Permite alterar **nome, estados (inclusive a ordenação) e transições**. Semântica de
**substituição total do grafo**: você envia a lista completa desejada.

```json
{
  "name": "Fluxo de coleta v2",
  "states": [
    { "id": "uuid-existente", "key": "a", "name": "Solicitação", "order": 0, "isInitial": true, "category": "OPEN" },
    { "key": "novo", "name": "Vistoria", "order": 1, "category": "IN_PROGRESS" },
    { "id": "uuid-existente-2", "key": "c", "name": "Finalização", "order": 2, "isFinal": true, "category": "DONE" }
  ],
  "transitions": [
    { "fromKey": "a", "toKey": "novo", "allowedRoles": ["ADMIN", "OPERATOR"] },
    { "fromKey": "novo", "toKey": "c", "allowedRoles": ["ADMIN"] }
  ]
}
```

Como funciona:

- **Estado com `id`** → é **atualizado** (nome, ordem, flags, categoria). O `id` é
  preservado, então **OS em andamento continuam válidas** mesmo após renomear/reordenar.
- **Estado sem `id`** → é **criado**. Use uma `key` qualquer para referenciá-lo nas
  transições do mesmo payload.
- **Estado existente que você omitir** → é **removido**.
- **Transições são sempre substituídas por inteiro** — mande todas que devem existir.
- **Só o nome:** mande apenas `{ "name": "..." }`, sem `states`/`transitions`.
- ⚠️ `states` e `transitions` andam juntos: enviar um sem o outro retorna `400`
  (removeria estados deixando transições órfãs).

Erros a tratar:

| Código | Quando |
| --- | --- |
| `400` | mais de um `isInitial`, nenhum `isFinal`, `key` duplicada, transição apontando para `key` inexistente, ou `states` sem `transitions` |
| `409` | tentou **remover um estado onde ainda existe OS aberta** (a mensagem lista os nomes) — ou nome de workflow/estado duplicado |

A operação é **transacional**: se qualquer regra falhar, nada é aplicado.

**Tela sugerida:** carregue `GET /workflows/:id`, edite a lista (drag-and-drop altera
`order`, botão remove tira da lista, botão adiciona cria item sem `id`) e envie tudo no
`PATCH`. No `409` de estado em uso, aponte quais estados precisam ser esvaziados antes.

**Telas:** CRUD de serviços (toggle "aceita solicitação do cidadão"); editor visual de
workflow (lista de estados com ordem/flags + matriz de transições com papéis
permitidos), salvando via `PATCH /workflows/:id`. Para desenhar o board/kanban de OS,
consuma `GET /workflows/:id` e ordene os estados por `order`.

---

## 8. Ordens de Serviço (NOVO) — `/service-orders` (`@Roles(ADMIN, OPERATOR)`)

| Método | Rota                                                        | Body                     | Descrição                            |
| ------ | ----------------------------------------------------------- | ------------------------ | ------------------------------------ |
| POST   | `/service-orders`                                           | `CreateServiceOrder`     | abre OS                              |
| GET    | `/service-orders?serviceId=&stateId=&assignedToId=&startDate=&endDate=&page=&limit=` | — | lista paginada com filtros no servidor (ver 8.0) |
| GET    | `/service-orders/export/pdf?ids=a,b,c`                      | —                        | PDF das OS selecionadas (arquivo)    |
| GET    | `/service-orders/today/pdf?ids=&serviceId=&stateId=&assignedToId=` | —                 | PDF das OS abertas hoje (arquivo)    |
| GET    | `/service-orders/map?categories=`                           | —                        | OS geocodificadas para o mapa        |
| GET    | `/service-orders/:id`                                       | —                        | detalhe (estado atual + timeline)    |
| PATCH  | `/service-orders/:id/assign`                                | `{ assignedToId }`       | atribui a um **operador**            |
| PATCH  | `/service-orders/:id/asset`                                 | `{ assetId }`            | atribui/troca o **ativo**            |
| DELETE | `/service-orders/:id/asset`                                 | —                        | libera o ativo                       |
| PATCH  | `/service-orders/:id/transition`                            | `{ toStateId, note? }`   | muda de estado (validado pelo workflow)|

### 8.0 Listagem com filtros e PDF das OS

`GET /service-orders` filtra e pagina **no servidor** (não filtre no navegador). Todos
os parâmetros são opcionais:

| Parâmetro      | Valor                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------ |
| `serviceId`    | UUID do serviço                                                                            |
| `stateId`      | UUID do estado atual da OS                                                                 |
| `assignedToId` | UUID do operador, ou o literal **`null`** para só as OS **sem operador**                    |
| `startDate`    | `YYYY-MM-DD` (ou ISO) — filtra `createdAt >= início do dia`                                 |
| `endDate`      | `YYYY-MM-DD` (ou ISO) — **inclusivo**: `createdAt <= 23:59:59.999` desse dia                |
| `page`         | padrão `1`                                                                                 |
| `limit`        | padrão `20`, **máximo `200`** (acima disso → 400). Use `10` para a tabela paginada.         |

- Data sem hora vale no **horário de Brasília** (UTC−3): `endDate=2026-12-06` inclui uma
  OS aberta às 22h do dia 6, mesmo que isso já seja dia 7 em UTC.
- Parâmetro vazio (`?stateId=`) é ignorado. Valor inválido (`assignedToId=abc`,
  `startDate=ontem`, `limit=500`) devolve **400** com `message: string[]`.
- Resposta inalterada: `{ data, totalCount }`. `totalCount` ignora a página, então
  `Math.ceil(totalCount / limit)` dá o número de páginas.
- Mudou de filtro ou de página de filtros? Volte para `page=1` e limpe a seleção.

**PDF (arquivo direto, como `/requests/export/pdf`):**

| Rota | Quando usar |
| ---- | ----------- |
| `GET /service-orders/export/pdf?ids=a,b,c` | as OS selecionadas. **400** sem `ids`, com id que não é UUID ou com mais de 500. |
| `GET /service-orders/today/pdf` | "Pedidos do dia": OS **abertas hoje** (`createdAt` dentro de hoje, horário de Brasília). |
| `GET /service-orders/today/pdf?ids=a,b` | só a seleção **dentro** do dia (uma OS selecionada de outro dia fica de fora). |

`today/pdf` também aceita `serviceId`, `stateId` e `assignedToId` (UUID ou `null`) para
estreitar o PDF aos mesmos filtros da tela.

- Resposta **200** `application/pdf` com `Content-Disposition: attachment`
  (`ordens-de-servico.pdf` / `ordens-de-servico-do-dia.pdf`). Baixe com
  `responseType: "blob"`.
- Erros (400) voltam como **JSON** (`Content-Type: application/json`), não como PDF. Se a
  requisição for `responseType: "blob"`, leia o erro com `await error.response.data.text()`
  e `JSON.parse` antes de mostrar a mensagem.
- Colunas: protocolo, abertura, endereço (normalizado, ou o digitado se ainda não
  geocodificou), solicitante, contato, serviço, status, operador ("Sem operador") e
  observação (`[URGENTE]`, finalidade e descrição). Cabeçalho com o nome da prefeitura
  (`branding.displayName`, senão o nome cadastrado). Ordem: urgentes primeiro, depois as
  mais antigas.
- Escopo por tenant: ids de outra prefeitura simplesmente não aparecem. No máximo 2.000
  linhas por PDF.
- **Assíncrono:** para selecionar muitas OS sem segurar a requisição, use
  `POST /reports` com `{ type: "SERVICE_ORDERS_PDF", filters: { ids } }` (seção 6) — mesmo
  PDF, gerado em segundo plano e baixado pela tela de relatórios.

**Body de abertura:**

```json
{
  "serviceId": "uuid",
  "requesterName": "Fulano",
  "requesterContact": "…?",
  "requesterCpf": "…?",
  "requesterEmail": "…?",
  "address": "Av. Brasil, 500",
  "assetId": "uuid?",
  "activity": "CONSTRUCTION?",
  "priority": "LOW?",
  "description": "…?"
}
```

> ⚠️ **Não envie `latitude`/`longitude`** — esses campos foram removidos do payload. O
> front manda **apenas o endereço digitado** e o backend geocodifica via Mapbox em
> background (ver seção 8.1).

`assetId` é **opcional** e só existe na criação interna (staff). Ver seção 8.3.

**Detalhe (`GET /:id`) retorna** o pedido + `service {id,name}`, `assignedTo {id,name}`,
`currentState { id, name, category, isInitial, isFinal, order }` e `events[]` (timeline)
com `fromState`/`toState` já resolvidos.

**Transições:** só ofereça no UI os destinos válidos a partir do `currentState` (busque
as transições do workflow do serviço via `GET /workflows/:id`). A API rejeita transição
inválida (`400`) ou papel não autorizado (`403`). Ao chegar num estado `category: "DONE"`,
a OS marca `completedAt`.

**Telas:** board/kanban por estado (colunas = estados do workflow ordenados) **ou**
tabela com filtros; página de detalhe com timeline, botão "Atribuir" (select de
operadores) e botão "Avançar status" (mostra só transições permitidas + campo `note`).

### 8.1 Endereço e geocodificação (mudou — não envie coordenadas)

O fluxo é o **mesmo do módulo de solicitações**: o usuário (funcionário ou cidadão)
digita só o endereço; o backend enfileira um job, consulta o **Mapbox** e preenche
automaticamente o endereço padronizado, as coordenadas e a validação de município.

Campos devolvidos na OS (detalhe, listagem e consulta por protocolo):

| Campo              | Significado                                                     |
| ------------------ | --------------------------------------------------------------- |
| `address`          | o que o usuário digitou (**preservado**)                        |
| `addressFormatted` | endereço padronizado pelo Mapbox                                |
| `latitude` / `longitude` | coordenadas resolvidas                                    |
| `geocodeStatus`    | `PENDING` \| `DONE` \| `FAILED` (`null` se a OS não tem endereço)|
| `geocodeProvider`  | `MAPBOX`                                                        |
| `geocodeRelevance` | confiança do match (0–1)                                        |
| `geocodedAt`       | quando foi resolvido                                            |
| `geocodeError`     | motivo da falha, quando `FAILED`                                |
| `insideCity`       | se o ponto caiu dentro do polígono do município                 |

**Comportamento no front:**

1. Ao criar a OS, `geocodeStatus` volta `PENDING` e as coordenadas vêm `null`. Mostre
   um indicador "localizando endereço…".
2. Faça **polling** (ou refetch ao abrir o detalhe) até `geocodeStatus` sair de
   `PENDING` — normalmente segundos.
3. Se `DONE`, exiba `addressFormatted` (mantendo o `address` original disponível) e
   plote o ponto. Se `insideCity === false`, alerte que está fora do município.
4. Se `FAILED`, mostre `geocodeError` e ofereça editar o endereço.

> A cidade usada como referência na busca vem de `Tenant.config.cityName` (e o polígono
> de `Tenant.config.cityGeoJson`) — cada prefeitura geocodifica contra o próprio
> município.

### 8.2 Mapa de acompanhamento (ponto vermelho)

`GET /service-orders/map` devolve as OS geocodificadas para plotar. A regra de
renderizar/retirar do mapa é **controlada pelo status**, como em solicitações (que só
mostra `DELIVERED`): aqui o filtro é a **categoria do estado atual** do workflow —
por padrão `IN_PROGRESS` (a OS está sendo atendida em campo). Quando ela transiciona
para um estado `DONE`/`CANCELLED`, **some do mapa automaticamente**.

Para ampliar: `GET /service-orders/map?categories=OPEN,IN_PROGRESS`.

Retorno (formato map-friendly, mesmo estilo de `/requests/map/delivered`):

```json
[
  {
    "id": "uuid",
    "protocol": "OSAB12",
    "title": "Av. Brasil, 500 - Centro, Moreira Sales - PR",
    "address": "Av. Brasil, 500",
    "addressFormatted": "Av. Brasil, 500 - Centro, Moreira Sales - PR",
    "lat": -24.06,
    "lng": -53.0,
    "insideCity": true,
    "service": { "id": "uuid", "name": "Coleta de entulho" },
    "status": "Execução",
    "statusCategory": "IN_PROGRESS",
    "priority": "LOW",
    "assignedToId": "uuid",
    "scheduledFor": null,
    "createdAt": "…"
  }
]
```

Só entram OS com `geocodeStatus: DONE` e coordenadas preenchidas — não é preciso
filtrar nulos no cliente.

### 8.3 Atividade da caçamba (select condicional)

Serviços de caçamba pedem **para que a caçamba será usada**. O backend informa quando
renderizar o campo — o front não precisa saber quais serviços são de caçamba:

- `GET /services`, `GET /services/:id` e `GET /public/services` retornam
  **`requiresActivity: boolean`**.
- Quando `true`, renderize um **select obrigatório** com os valores do enum `Activity`:

  | Valor | Label |
  | --- | --- |
  | `CLEANING` | Limpeza |
  | `TREE` | Árvore |
  | `CONSTRUCTION` | Construção |
  | `GROUND` | Terra |

- Vale para **os dois fluxos**: OS interna (`POST /service-orders`) e portal do cidadão
  (`POST /public/service-orders`).
- Omitir `activity` num serviço com `requiresActivity: true` → **`400`**.
- Em serviços que não são de caçamba o campo é **ignorado** (gravado como `null`), então
  não precisa limpá-lo ao trocar de serviço no formulário.

> A regra é derivada: `requiresActivity` é `true` quando a categoria de ativo do serviço
> (`assetCategoryId`) é do tipo `DUMPSTER`. Ou seja, basta o ADMIN vincular a categoria
> certa ao serviço — não há um segundo campo para manter em sincronia.

`activity` volta na OS (`findAll`, `findOne`) e também na consulta pública por protocolo.

### 8.4 Ativo da OS (caçamba, caminhão, máquina…)

Uma OS pode ter **um ativo** que a atende. É **opcional na criação** e pode ser
atribuído depois, tipicamente quando o serviço vai ser executado. O **portal do cidadão
não pede ativo** — quem atribui é sempre o staff.

**Fluxo na tela de OS:**

1. Ao escolher o serviço, chame **`GET /services/:id/available-assets`**. A lista já vem
   restrita à categoria do serviço e aos ativos realmente livres.
2. O select de ativo é opcional. Se preenchido, mande `assetId` no `POST /service-orders`;
   senão, atribua depois com `PATCH /service-orders/:id/asset`.
3. Para trocar o ativo, chame o mesmo `PATCH` com outro `assetId` — o anterior é
   liberado automaticamente. Para só remover, `DELETE /service-orders/:id/asset`.

**O que a API garante (e o front deve refletir):**

- Ao atribuir, o ativo passa a `IN_USE` e **some da lista de disponíveis**.
- Ao a OS chegar num estado **`DONE` ou `CANCELLED`**, o ativo volta a `AVAILABLE`
  sozinho — mas o campo `assetId` **permanece na OS** como histórico de qual ativo
  atendeu. Ou seja: `order.asset.status === 'AVAILABLE'` numa OS finalizada é o
  esperado, não um bug.
- O ativo aparece em `findAll`, `findOne` e no mapa como
  `asset: { id, code, name, kind, status }`.

**Erros a tratar:**

| Código | Quando | Mensagem ao usuário |
| --- | --- | --- |
| `400` | ativo de outra categoria | "Este ativo não pertence à categoria exigida pelo serviço." |
| `400` | `requiresAsset` e transição para `IN_PROGRESS` sem ativo | "Atribua um ativo antes de iniciar a execução." |
| `409` | ativo foi tomado por outra OS no meio do caminho | "Ativo não está mais disponível." → **recarregue a lista** |
| `404` | ativo inexistente | — |

O `409` é a proteção contra dois ADMINs pegando a mesma caçamba ao mesmo tempo: o
segundo recebe conflito. Trate recarregando `available-assets`.

### 8.5 E-mails automáticos ao solicitante

Se a OS foi aberta **com e-mail** (`requesterEmail` no fluxo interno, `email` no portal
do cidadão), o solicitante é notificado automaticamente em três momentos:

| Evento | Quando dispara | Conteúdo |
| --- | --- | --- |
| **Abertura** | criação da OS (interna ou pública) | protocolo, serviço e, em caçamba, a atividade + orientações de uso |
| **Conclusão** | transição para estado de categoria `DONE` | confirmação do atendimento |
| **Cancelamento** | transição para categoria `CANCELLED` | **motivo do cancelamento** |

Sem e-mail informado, nada é enviado — o resto do fluxo segue normalmente.

⚠️ **Cancelar agora exige o motivo.** `PATCH /service-orders/:id/transition` para um
estado de categoria `CANCELLED` **requer o campo `note`** (não vazio), pois ele é o texto
enviado ao solicitante. Sem ele a API devolve `400`. Na tela de cancelamento, torne o
campo "motivo" obrigatório.

O envio é assíncrono (fila `mail`) e **best-effort**: uma falha no e-mail nunca desfaz a
criação nem a transição.

### 8.6 Tempo por etapa e divergências (NOVO)

Duas coisas novas na tela de detalhe da OS: **quanto tempo a OS ficou em cada etapa** e a
**divergência**, um bloqueio explícito que impede a transição até ser resolvido.

#### O que renderizar

`GET /service-orders/:id` passou a devolver um objeto `timing`. Nada precisa ser calculado
no cliente:

```jsonc
{
  "timing": {
    "steps": [
      { "stateId": "…", "stateName": "Início",      "category": "OPEN",
        "enteredAt": "2026-08-16T09:00:00.000Z", "leftAt": "2026-08-16T11:00:00.000Z",
        "elapsedHours": 2,    "blockedHours": 0, "isCurrent": false },
      { "stateId": "…", "stateName": "Trabalhando", "category": "IN_PROGRESS",
        "enteredAt": "2026-08-16T11:00:00.000Z", "leftAt": null,
        "elapsedHours": 10.5, "blockedHours": 6, "isCurrent": true },
      { "stateId": "…", "stateName": "Finalizado",  "category": "DONE",
        "elapsedHours": null, "blockedHours": 0, "isCurrent": true }
    ],
    "totalHours": 12.5,
    "totalBlockedHours": 6,
    "isFinished": false
  }
}
```

1. **Na timeline**, ao lado de cada status: `Tempo: {elapsedHours} horas`, lendo
   `timing.steps[]`. Quando `blockedHours > 0`, vale mostrar junto —
   `Tempo: 10,5 horas (6h em divergência)`.
2. **No cabeçalho**, junto de e-mail/CPF: `Tempo total: {timing.totalHours} horas`.

⚠️ **`elapsedHours` vem `null` na etapa final** (`Finalizado`/`Cancelado`). Não é zero: a
OS fica parada nesse estado para sempre, então a duração não se aplica — **não renderize
"Tempo: 0 horas"**, esconda a linha. É por isso também que `totalHours` para de contar
quando a OS chega ao estado final; enquanto ela está aberta, o total cresce até *agora*
(use `timing.isFinished` para decidir se mostra "em andamento").

Outros contratos:

- **Horas corridas**, relógio de parede — sem descontar noite, fim de semana ou feriado.
  Uma OS aberta na sexta e fechada na segunda marca ~72h.
- **`blockedHours` NÃO é descontado de `elapsedHours`.** A etapa mostra o tempo real; o
  bloqueio aparece ao lado. Somar os dois seria contar duas vezes.
- Os tempos são **derivados do histórico**, então OS antigas, anteriores a esta versão,
  já aparecem com os tempos preenchidos.
- `steps[].stateName` pode vir `null` se o estado foi removido do workflow depois. Trate.

#### Divergências

Enquanto houver **uma ou mais** divergências abertas, `PATCH /:id/transition` devolve
**`409`** com a mensagem listando os motivos. Trate esse código na tela de mudança de
status: mostre os motivos e o botão "Resolver divergência".

⚠️ **Cancelar é a exceção**: uma transição para categoria `CANCELLED` passa mesmo com
divergência aberta (senão uma pendência sem solução prenderia a OS para sempre) e
**encerra automaticamente** as divergências abertas.

| Método | Rota | Efeito |
| --- | --- | --- |
| GET | `/service-orders/:id/divergences` | lista, com `durationHours` de cada uma |
| POST | `/service-orders/:id/divergences` | `{ reason }` — bloqueia a OS |
| PATCH | `/service-orders/:id/divergences/:divergenceId/resolve` | `{ resolution? }` — destrava |

`@Roles(ADMIN, OPERATOR)`, como o resto de `/service-orders`.

Cada item traz `isOpen`, `durationHours` (**a duração até a resolução**, ou até agora se
ainda aberta), `reason`, `resolution`, `openedBy`/`resolvedBy` (`{ id, name }`), `state`
(a etapa em que foi aberta) e as datas. `POST` devolve `400` se a OS já estiver encerrada;
resolver duas vezes devolve `409`.

Na **listagem** (`GET /service-orders`), cada item ganhou `hasOpenDivergence: boolean` —
use para um badge de "travada". Os tempos por etapa não vêm na listagem, só no detalhe.

O **portal do cidadão não expõe nada disso**: `GET /public/service-orders/:protocol`
continua igual, sem tempos e sem divergências.

### 8.7 Analytics para o dashboard — `GET /service-orders/analytics`

Equivalente ao `/requests/analytics`, porém para OS. **Uma única chamada** devolve o
dashboard inteiro; monte a tela em cima do payload, sem agregar nada no cliente.

⚠️ Declare a rota **antes** de `/service-orders/:id` no seu client se ele fizer
roteamento por padrão — do lado da API isso já está garantido.

**Filtros (query string, todos opcionais).** Valem para o payload **inteiro**, então o
drill-down permanece coerente entre os cards, os gráficos e o backlog:

| Param             | Valores                                     | Observação                                                        |
| ----------------- | ------------------------------------------- | ----------------------------------------------------------------- |
| `startDate`       | ISO                                         | `createdAt >= startDate`                                          |
| `endDate`         | ISO                                         | `createdAt < endDate` (**exclusivo**)                             |
| `bucket`          | `day` \| `week` \| `month` (default `day`)  | granularidade da série temporal                                   |
| `serviceId`       | uuid                                        | um serviço                                                        |
| `assetCategoryId` | uuid                                        | todos os serviços daquela categoria de ativo (ex.: só caçambas)   |
| `assignedToId`    | uuid                                        | operador responsável                                              |
| `assetId`         | uuid                                        | ativo que atendeu a OS                                            |
| `activity`        | `CLEANING\|TREE\|CONSTRUCTION\|GROUND`      | só faz sentido em serviços de caçamba                             |
| `priority`        | `LOW\|HIGH`                                 |                                                                   |
| `stateCategory`   | `OPEN\|IN_PROGRESS\|DONE\|CANCELLED`        | filtre pela **categoria**, nunca pelo nome do status              |
| `origin`          | `CITIZEN` \| `STAFF`                        | aberta no portal (sem conta) × aberta internamente                |

**Resposta:**

```json
{
  "filters": { "...": "eco dos filtros aplicados, para você exibir os chips ativos" },
  "summary": {
    "total": 128, "open": 31, "inProgress": 12, "done": 74, "cancelled": 11,
    "completionRate": 57.8, "cancellationRate": 8.6,
    "unassigned": 9, "withoutAsset": 22
  },
  "byStatus": [{ "stateId": "…", "state": "Triagem", "category": "OPEN", "order": 1, "count": 18 }],
  "byService": [{ "serviceId": "…", "service": "Coleta de entulho", "count": 64 }],
  "byAssetCategory": [{ "assetCategoryId": "…", "assetCategory": "Caçamba 5m³", "count": 64 }],
  "byPriority": [{ "priority": "HIGH", "count": 20 }],
  "byActivity": [{ "activity": "CONSTRUCTION", "count": 30 }, { "activity": null, "count": 64 }],
  "byAssignee": [{ "assignedToId": "…", "name": "João", "count": 27 }],
  "timeSeries": [{ "date": "2026-07-01", "created": 9, "completed": 6 }],
  "sla": {
    "avgToCompleteHours": 41.2, "medianToCompleteHours": 28.5,
    "p90ToCompleteHours": 96.0, "avgFirstResponseHours": 3.7
  },
  "satisfaction": {
    "average": 4.35, "count": 40, "responseRate": 54.1,
    "distribution": [{ "rating": 3, "count": 5 }, { "rating": 5, "count": 22 }]
  },
  "aging": {
    "openTotal": 43, "upTo3Days": 20, "from3To7Days": 12,
    "from7To30Days": 9, "over30Days": 2, "oldestOpenDays": 47.3
  },
  "geo": { "geocoded": 120, "pending": 3, "failed": 2, "withoutAddress": 3, "insideCity": 118, "outsideCity": 2 }
}
```

**Como ler cada bloco (sugestão de tela):**

- **`summary`** → linha de KPIs. `completionRate`/`cancellationRate` já vêm em % com 1
  casa; `total: 0` faz as taxas virarem `null` (mostre "—", não "0%").
- **`byStatus`** → funil/barras. Já vem **ordenado pela ordem do workflow**, não por
  volume. Use `category` para a cor do badge (o nome do estado é configurável por tenant).
- **`byService` / `byAssetCategory`** → ranking, ordenados por volume desc.
  `byAssetCategory` agrupa os serviços pela categoria de ativo; serviços sem categoria
  caem em `{ assetCategoryId: null, assetCategory: null }`.
- **`byActivity`** → o bucket `activity: null` são as OS de serviços que **não** são de
  caçamba. Mantido para os totais fecharem; esconda-o se o gráfico for só de caçambas
  (ou filtre por `assetCategoryId`).
- **`byAssignee`** → carga por operador. `assignedToId: null` = não atribuídas.
- **`timeSeries`** → duas linhas: `created` (bucket por `createdAt`) e `completed`
  (bucket por `completedAt`). São **perguntas diferentes** — entrada × vazão —, não o
  mesmo conjunto de OS. Buckets sem movimento não aparecem: preencha as lacunas no front
  se o gráfico exigir série contínua.
- **`sla`** → horas. Use a **mediana** como número principal e a média só como apoio:
  meia dúzia de OS esquecidas distorce a média. `null` quando nada foi concluído no
  recorte. `avgFirstResponseHours` = da abertura até a **primeira transição** de status.
- **`satisfaction`** → `responseRate` é a fatia das OS concluídas que voltaram com nota.
- **`aging`** → backlog **ainda aberto** (categorias `OPEN` + `IN_PROGRESS`) dentro do
  recorte. É o bloco de "envelhecimento": destaque `over30Days` em vermelho.
- **`geo`** → qualidade dos dados do mapa. `pending`/`failed` explicam por que uma OS não
  aparece como pino; `outsideCity` sinaliza endereço fora do município.

### 8.8 Relatório de abuso/reincidência — `GET /service-orders/abuse`

Equivalente ao `/requests/abuse`, porém para OS e com mais dimensões. Aponta quem abre
ordens muito acima do normal — por **CPF**, **endereço**, **telefone** e **e-mail**.

| Rota | Retorno |
| --- | --- |
| `GET /service-orders/abuse` | JSON (abaixo) |
| `GET /service-orders/abuse/export` | `.xlsx` — mesmos filtros, 4 abas de ranking + "Ordens sinalizadas" |

**Filtros (query string).** `year` é o filtro que já existe em `/requests/abuse`; o resto
é novo:

| Param | Default | Observação |
| --- | --- | --- |
| `year` | ano corrente | ignorado se `startDate`/`endDate` forem enviados |
| `startDate` / `endDate` | — | período livre; `endDate` é **exclusivo** |
| `serviceId` | — | analisa um serviço |
| `assetCategoryId` | — | analisa os serviços de uma categoria de ativo (caçamba é onde o abuso acontece) |
| `activity` | — | `CLEANING\|TREE\|CONSTRUCTION\|GROUND` |
| `origin` | — | `CITIZEN` (portal) × `STAFF` (interna) |
| `includeCancelled` | `true` | ⚠️ diferente do `/requests/abuse`, que sempre descarta canceladas |
| `cpfThreshold` | `6` | sinaliza acima deste total no período |
| `addressThreshold` | `4` | |
| `contactThreshold` | `4` | |
| `emailThreshold` | `4` | |
| `burstThreshold` | `3` | rajada: N aberturas **ou mais** dentro da janela |
| `burstWindowHours` | `24` | janela da rajada |

Os limites são query params porque o que é "muito" muda com o tamanho do município e com
o tamanho do período: um relatório anual e um mensal não podem usar o mesmo corte.
Exponha-os como controles na tela (um "nível de sensibilidade" já resolve).

**Resposta:**

```json
{
  "period": { "startDate": "2026-01-01T00:00:00.000Z", "endDate": "2027-01-01T00:00:00.000Z", "year": 2026 },
  "thresholds": { "cpf": 6, "address": 4, "contact": 4, "email": 4, "burst": 3, "burstWindowHours": 24 },
  "summary": {
    "totalOrders": 1840,
    "flaggedOrders": 63,
    "flagged": { "cpf": 4, "address": 7, "contact": 3, "email": 2 }
  },
  "rankingCpf":     [ /* AbuseRankingItem */ ],
  "rankingAddress": [ /* AbuseRankingItem */ ],
  "rankingContact": [ /* AbuseRankingItem */ ],
  "rankingEmail":   [ /* AbuseRankingItem */ ]
}
```

Os quatro rankings têm **exatamente a mesma forma** (`AbuseRankingItem`), então uma única
tabela/componente serve para as 4 abas:

```json
{
  "key": "11122233344",
  "label": "111.222.333-44",
  "total": 9,
  "cancelled": 4,
  "cancellationRate": 44.4,
  "distinct": { "cpfs": 1, "addresses": 5, "contacts": 2, "emails": 1, "services": 2 },
  "maxInWindow": 3,
  "firstAt": "2026-02-11T13:02:00.000Z",
  "lastAt": "2026-06-30T09:41:00.000Z",
  "reasons": ["VOLUME", "BURST"],
  "orders": [ { "id": "…", "protocol": "OS7K2P1Q", "createdAt": "…", "requesterName": "…",
               "requesterCpf": "…", "requesterContact": "…", "requesterEmail": "…",
               "address": "…", "service": "…", "status": "Triagem", "statusCategory": "OPEN",
               "activity": "CONSTRUCTION", "insideCity": true, "origin": "CITIZEN" } ]
}
```

**Como ler:**

- **`key` × `label`** — `key` é o valor **normalizado** (CPF e telefone viram só dígitos;
  endereço e e-mail viram minúsculas sem espaço duplicado). É o que agrupa: `111.222.333-44`
  e `11122233344` são a mesma pessoa. `label` é como o solicitante digitou — use-o na tela.
- **`reasons`** — badge de por que entrou na lista:
  - `VOLUME` → passou do limite do período;
  - `BURST` → abriu `burstThreshold` OS ou mais dentro de `burstWindowHours`, mesmo sem
    atingir o total. É o que pega o caso "5 pedidos no mesmo dia" que o relatório anual
    de `/requests` deixa passar.
- **`distinct`** — o sinal cruzado, e o mais útil na prática. Em `rankingContact`, um
  `distinct.cpfs > 1` é **o mesmo telefone sob CPFs diferentes**. Em `rankingCpf`, um
  `distinct.addresses` alto é o mesmo CPF pedindo caçamba para meia cidade.
  Cada aba mostra as colunas do lado oposto da sua chave (a coluna da própria dimensão é
  sempre `1` — não a exiba).
- **`cancellationRate`** — abrir e abandonar é padrão de abuso. Por isso `includeCancelled`
  vem `true` por padrão aqui; passe `false` para reproduzir o comportamento do
  `/requests/abuse`.
- **`orders`** — o detalhamento já vem junto, para a linha expandir sem nova chamada.
  `summary.flaggedOrders` é a união **sem repetição** (a mesma OS pode ser sinalizada em
  mais de uma dimensão).
- **`origin`** em cada OS distingue portal × interna, útil para não acusar o próprio
  atendimento de "abuso" ao lançar pedidos em lote.

---

## 9. Portal do Cidadão (NOVO, **público**, exige `x-tenant`) — `/public`

| Método | Rota                                        | Body                                                                                     | Retorno                        |
| ------ | ------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------ |
| GET    | `/public/services`                          | —                                                                                        | catálogo de serviços com `allowsCitizenRequest` (`[{ id, name, description, group, requiresActivity, imageUrl }]`) |
| POST   | `/public/service-orders`                    | `{ serviceId, name, contact?, cpf?, email?, address?, activity?, description? }` (**sem coordenadas**) | `{ protocol, status, address, geocodeStatus }` |
| GET    | `/public/service-orders/:protocol`          | —                                                                                        | andamento + timeline (abaixo)  |
| POST   | `/public/service-orders/:protocol/rating`   | `{ rating: 1..5, comment? }`                                                              | `{ ok: true }`                 |

**Consulta por protocolo retorna:**

```json
{
  "protocol": "OSAB12",
  "service": "Coleta de entulho",
  "status": "Triagem",
  "statusCategory": "OPEN",
  "requesterName": "…",
  "activity": "CONSTRUCTION",
  "address": "Av. Brasil, 500",
  "addressFormatted": "Av. Brasil, 500 - Centro, Moreira Sales - PR",
  "latitude": -24.06,
  "longitude": -53.0,
  "geocodeStatus": "DONE",
  "insideCity": true,
  "scheduledFor": null,
  "completedAt": null,
  "rating": null,
  "canRate": false,
  "createdAt": "…",
  "timeline": [{ "at": "…", "state": "Solicitação", "note": null }]
}
```

Só habilite o formulário de avaliação quando `canRate === true` (OS finalizada e ainda
sem nota).

**Telas públicas:** catálogo de serviços da prefeitura → formulário de solicitação
(**só o endereço digitado, sem mapa/coordenadas**; mostra o **protocolo** ao final,
oriente a guardar) → "Acompanhar por protocolo" (timeline + status + **ponto no mapa**
quando `geocodeStatus === "DONE"`) → avaliação (estrelas 1–5 + comentário). Também existe a solicitação
pública de caçamba legada em `POST /requests/public` e consulta em
`GET /requests/:protocol/protocol`.

---

## 10. Solicitações de caçamba (EXISTENTE, mudou o RBAC/tenant)

Continua em `/requests`, mas agora: rotas de gestão exigem `@Roles(ADMIN, OPERATOR)`;
`DELETE /requests/:id` exige `ADMIN`; a criação pública (`POST /requests/public`) e a
consulta por protocolo (`GET /requests/:protocol/protocol`) exigem `x-tenant`. Endpoints
de staff relevantes: `GET /requests` (filtros `startDate,endDate,status,accountId,page,limit`),
`/requests/analytics?bucket=day|week|month`, `/requests/map/delivered`,
`/requests/abuse?year=`, `PATCH /requests/:id`, `PATCH /requests/:id/soft-delete`.
**Ajuste no front:** ocultar ações de gestão para `USER` e garantir `x-tenant` no fluxo
público.

---

## 11. Observabilidade (infra — normalmente não é consumido pelo front)

- `GET /health` (liveness) e `GET /health/ready` (readiness) — usados por load
  balancer/orquestrador.
- `GET /metrics` — formato Prometheus, para scraping interno.

Não precisam de UI, mas ficam registrados para conhecimento.

---

## 12. Checklist de implementação no front

- [ ] Camada HTTP com interceptors: `Authorization`, `x-tenant` (público), refresh 401 com fila.
- [ ] Store de sessão: `accessToken`, `refreshToken`, `role`, `tenantId` (do JWT).
- [ ] Resolução de tenant no fluxo público (slug via subdomínio, env ou seletor) → `x-tenant`.
- [ ] Guarda de rotas por `role` (matriz da seção 3).
- [ ] Componentes utilitários: paginação `{data,totalCount}`, badges de enums, tratamento `400/401/403/409/429`.
- [ ] Fluxo de upload S3 em 3 passos (ativos).
- [ ] Polling de relatórios assíncronos + download por `downloadUrl`.
- [ ] Board/timeline de OS dirigido pelo workflow (`GET /workflows/:id`).
- [ ] Formulários de OS **sem campos de coordenadas** + polling de `geocodeStatus` (seção 8.1).
- [ ] Mapa de OS via `GET /service-orders/map` (pino sai sozinho ao finalizar/cancelar).
- [ ] Select de ativo na OS via `GET /services/:id/available-assets` + tratamento de `409` (seção 8.3).
- [ ] Cadastro de serviço com `assetCategoryId` e `requiresAsset`; renomear `category` → `group`.
- [ ] Editor de workflow (renomear, reordenar, add/remover estados e transições) via `PATCH /workflows/:id`.
- [ ] Upload da capa do serviço (3 passos) + card do portal usando `imageUrl` direto no `<img>`.
- [ ] Select de atividade condicional a `requiresActivity` (seção 8.3), nos dois fluxos.
- [ ] Campo "motivo" obrigatório na tela de cancelamento de OS (seção 8.5).
- [ ] Telas novas: Tenants, Ativos+Anexos, Categorias, Serviços, Workflows, Ordens de Serviço, Portal do Cidadão.
- [ ] Referência final sempre no **Swagger `/docs`**.
