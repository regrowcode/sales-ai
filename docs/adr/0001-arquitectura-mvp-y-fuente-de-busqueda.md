# ADR 0001 · REG-46 — Arquitectura y fuente del MVP

Fecha de evaluación: 2026-12-11. Alcance: decisión de planificación; no autoriza compras, instalación, despliegue ni bootstrap.

**Estado:** recomendación condicionada. Gen 3 es la primera opción para validar localmente. **Brave Search estándar queda descartado para alimentar la BD persistente del MVP.** **Wikidata (CC0) se identifica como fuente abierta de referencia para la semilla factual**, pendiente de verificar cobertura y relevancia en el nicho; no se ha consultado. No hay fuente externa aprobada; los fixtures propios son la única entrada autorizada para pruebas. No representan oportunidades comerciales verificadas. La única ejecución autorizada es **manual y síncrona**, sin continuación diferida ni auto-escalado.

## Decisión de infraestructura

Preferir **Amplify Gen 3** para el MVP privado: una aplicación Next.js con App Router sobre Node (sin Edge), auth, PostgreSQL y Data API gestionados. Mantener un solo worker Lambda modular; EventBridge Scheduler deshabilitado hasta autorización. Región propuesta: **eu-west-1 (Irlanda)**, sujeta a comprobar disponibilidad conjunta y residencia de datos antes de desplegar; elegir una región UE no determina dónde procesan datos Brave u OpenAI.

| Criterio | Gen 3 | Gen 2 |
|---|---|---|
| Tiempo de implementación | Un backend con auth, SQL y Data API; menos integraciones propias. | Auth con Cognito y Data con AppSync/DynamoDB. Cambiar a DynamoDB requiere revisar el modelo; mantener PostgreSQL exige integrar y operar otra BD. |
| Trabajo sin gasto | Auth, Postgres y Data API locales con Docker o Finch; no reproduce IAM de AWS. | El sandbox personal de `ampx` crea recursos en la nube, no es equivalente a una prueba local sin gasto. |
| Economía y recuperación | Basic sin cuota fija, pero sin PITR y con pausas. Para datos reales preferir Pro, USD 20/mes, PITR de 7 días, sobreconsumo apagado. | Pago por servicio; puede convenir con DynamoDB y cargas pequeñas. No se presume una cuota fija ni se estima como si incluyera PostgreSQL. |

La preferencia responde al modelo relacional, al trabajo local y al coste predecible, no al número de generación. Reabrir Gen 2 si Gen 3 no permite restringir el worker, falta soporte regional o se necesitan capacidades fuera de presupuesto. No incorporar SQS, Step Functions ni nuevos servicios para resolver hipótesis.

Documentación oficial consultada: [planes, cuotas y costes no incluidos](https://docs.aws.amazon.com/amplify/latest/userguide/pricing.html), [compatibilidad Next.js](https://docs.aws.amazon.com/amplify/latest/userguide/ssr-amplify-support.html), [Node local (Next.js SSR)](https://docs.aws.amazon.com/amplify/latest/userguide/getting-started-next.html), [Gen 3 vs Amplify Hosting (Node en build)](https://docs.aws.amazon.com/amplify/latest/userguide/amplify-gen3-vs-amplify-hosting.html), [anuncio Gen 3 (regiones)](https://aws.amazon.com/about-aws/whats-new/2026/11/reintroducing-aws-amplify-for-web-apps), [CLI Gen 2](https://docs.amplify.aws/react/reference/cli-commands/), [flujo local Gen 3](https://docs.aws.amazon.com/amplify/latest/userguide/backend-local.html), [conexión de Lambda](https://docs.aws.amazon.com/amplify/latest/userguide/backend-lambda.html).

## Límites oficiales de framework, runtime y región

Verificado en documentación oficial AWS (consultada 2026-12-11), sin llamadas a API de producción:

- **Next.js.** "Amplify supports Next.js through a single adapter that works across all supported Next.js versions (**15.5.15 and later, with 16.2 and later recommended**)." La 16.2+ habilita `proxy.ts` y `revalidateTag` con perfil de caché; en 15.5.15–16.1 la revalidación es solo por tag/path. Fuente: [ssr-amplify-support](https://docs.aws.amazon.com/amplify/latest/userguide/ssr-amplify-support.html).
- **Node local (≥24).** El tutorial oficial exige "**Node.js 24 or later**. We recommend the latest long-term support release. To check, run `node --version`." Fuente: [getting-started-next](https://docs.aws.amazon.com/amplify/latest/userguide/getting-started-next.html). El **build gestionado** usa Node 24 según [Gen 3 vs Amplify Hosting](https://docs.aws.amazon.com/amplify/latest/userguide/amplify-gen3-vs-amplify-hosting.html). No se infiere de aquí el runtime SSR de producción ni la versión Node en la nube.
- **Irlanda (eu-west-1).** El anuncio público de reintroducción de Amplify lista "Europe (Ireland)" entre las 9 regiones de Gen 3. Fuente: [AWS What's New — Reintroducing AWS Amplify for web apps](https://aws.amazon.com/about-aws/whats-new/2026/11/reintroducing-aws-amplify-for-web-apps) (30-11-2026). La disponibilidad concreta para la cuenta y las integraciones sigue pendiente.

**Separar tres validaciones pendientes** (no resolverlas con esta lectura):

1. **Cuenta/región.** Que el backend Gen 3 (Postgres + Auth + Data API) esté disponible para la cuenta concreta en eu-west-1. El anuncio público confirma la región en general, no la disponibilidad para una cuenta dada. Confirmar en consola/cuenta antes de decidir.
2. **Integraciones.** Que las integraciones requeridas y el modelo elegido (p. ej. Bedrock) estén disponibles en la misma región.
3. **Residencia de datos.** Elegir una región UE (eu-west-1) no determina dónde procesan los datos los terceros (Brave, OpenAI); la residencia de terceros se valida por contrato/DPA, no por región de AWS.

La evidencia local registrada es `node --version` → `v26.14.0`, que satisface el requisito local "Node 24 o posterior"; **no se infiere** de ese número el runtime SSR de producción ni la versión Node en la nube (el build gestionado es Node 24). La compatibilidad efectiva con la 15.5.15/16.2+ y la disponibilidad de eu-west-1 para la cuenta siguen sin probarse por falta de herramientas AWS y de autorización.

## Evidencia local

**Ejecutado:** `node -v` → `v26.14.0`; comprobación de `PATH`: `aws`, `docker` y `finch` ausentes. **No ejecutado:** backend local, consultas SQL, login, Lambda, IAM o RLS. Ninguna instalación global, despliegue o llamada a API de producción. No se inspeccionaron cuentas, claves ni facturas.

Para reproducir **tras autorizar las herramientas**, en directorio temporal y sin credenciales AWS: iniciar Docker o Finch; verificar `aws --version` y `aws amplifygen3 help` con una AWS CLI compatible; ejecutar `aws amplifygen3 local init --type fullstack`, instalar solo las dependencias del ejemplo en ese directorio, `aws amplifygen3 local run` y al terminar `aws amplifygen3 local stop`. Con datos ficticios, probar lectura propia y denegación de lectura/escritura anónima y cruzada, incluido cambio de propietario. Registrar resultados antes de usar datos reales. Esta prueba no sustituye la de la fuente.

## Fuente de prospección: qué permite Brave y qué bloquea el piloto

Base documental: [términos oficiales de Search API](https://api-dashboard.search.brave.com/terms-of-service) (actualizados el 1-09-2026), [producto, planes y FAQ](https://brave.com/search/api/) y [aviso de privacidad](https://api-dashboard.search.brave.com/documentation/resources/privacy-notice). La página comercial no sustituye el contrato.

| Operación prevista | Lectura para este MVP |
|---|---|
| Conservar prospectos, URLs, fragmentos y evidencia devueltos por la API | §1(j) incluye las salidas de la API; §3(b)(i) prohíbe “store, cache, or create a database of Search Results, in whole or in part” salvo almacenamiento transitorio necesario. **No persistir**, tampoco en logs, cachés o fixtures. Reducirlo a URL o parafrasear un fragmento no demuestra permiso. §13(c) contempla borrado al terminar. |
| Procesar con IA | Brave ofrece contexto para inferencia transitoria; esto no concede derechos para conservar entradas, puntuaciones o borradores derivados. §3(b)(ii), (xii) y (xiii) restringen obras derivadas, redistribución y uso para evaluar, entrenar o mejorar modelos. Antes de transferir a un proveedor de IA, exigir cobertura contractual para ese flujo y verificar su retención y uso de datos. |
| Prospección comercial | §3(a) licencia el uso en aplicaciones del cliente; no equivale a una licencia para construir una BD comercial. §3(b)(xv) prohíbe correo masivo no solicitado. No hay envíos en el MVP. §3(b)(vii) y §9(d) preservan derechos de terceros: ni una URL pública ni una licencia de búsqueda autorizan automáticamente copiar la página enlazada. |

**Prueba de la fuente: bloqueada, no ejecutada.** El servicio real requiere credenciales y peticiones medidas, no autorizadas; los términos estándar tampoco cubren la persistencia requerida. No se solicitó una clave, ni se usó crédito gratuito ni se midió relevancia en España. Un fixture no elimina ninguno de esos bloqueos.

**Decisión siguiente:** antes de activar Hunter, obtener por escrito alcance y precio de derechos de almacenamiento, inferencia con tercero y uso comercial de derivados, incluyendo retención, borrado, atribución y derechos sobre el contenido original. Si no encaja, la fuente abierta de referencia es **Wikidata (CC0)** para la semilla factual (sección siguiente); la evidencia de intención sigue exigiendo una fuente autorizada adicional con derechos sobre el contenido enlazado. No sustituir al proveedor silenciosamente ni reducir los requisitos de evidencia. Sin autorización, seguir solo con datos ficticios.

## Fuente abierta de referencia: Wikidata (CC0) — comparación y límites

Brave no es la única vía. La fuente externa concreta evaluada es **Wikidata** (Wikimedia): datos estructurados publicados bajo **CC0 1.0 "No rights reserved"**. Base: [Wikidata:Data access](https://www.wikidata.org/wiki/Wikidata:Data_access) (revisión 2579263658, editada 8-12-2026), [Wikidata:Licensing](https://www.wikidata.org/wiki/Wikidata:Licensing) y el pie de licencia del propio sitio.

Citas oficiales de licencia:

- "All that data is licensed CC0, 'No rights reserved', for the public domain. Wikidata currently contains over 120 million Items and over 1,3 million Lexemes." ([Data access](https://www.wikidata.org/wiki/Wikidata:Data_access))
- Pie del sitio: "All structured data from the main, Property, Lexeme, and EntitySchema namespaces is available under the Creative Commons CC0 License."

CC0 permite el uso comercial y la reutilización **de los datos cubiertos**, sin afectar otros derechos u obligaciones: marcas y logotipos, derechos de terceros sobre el contenido de las páginas enlazadas, y las obligaciones contractuales del servicio. Las vías de acceso a Wikidata están sujetas a los términos y límites del servicio correspondiente, **no autorizadas por CC0**.

| Dimensión | Brave (estándar) | Wikidata (CC0) |
|---|---|---|
| Persistencia / crear BD | Prohibida salvo transitoria (§3(b)(i)) | CC0 permite copiar, almacenar y crear BDs derivadas de los datos cubiertos, dentro de los términos del servicio de acceso |
| Uso comercial | Licencia de uso, no para construir una BD (§3(a)) | Permitido sobre los datos cubiertos por CC0, sin afectar otros derechos u obligaciones |
| Inferencia / IA | Grounding permitido; entrenar/evaluar prohibido (§3(b)(xiii)) | Permitido sobre los datos cubiertos por CC0, incluido entrenamiento |
| Obras derivadas | Prohibidas (§3(b)(ii)) | Permitidas sobre los datos cubiertos por CC0 |
| Reventa / redistribución | Prohibida (§3(b)(xii)) | Permitida sobre los datos cubiertos por CC0 |
| Atribución | "POWERED BY BRAVE" si se elige (§4(d)) | No obligatoria bajo CC0 (apreciada) |
| Derechos de terceros | Riesgo en el cliente (§9(d), §3(b)(vii)) | CC0 cubre los datos estructurados; marcas, logotipos y el contenido de las páginas enlazadas NO están cubiertos |
| Coste | Tarifa por petición + licencia de almacenamiento (coste desconocido) | Gratuito en endpoints comunitarios; Wikimedia Enterprise de pago para SLA/volumen |
| Límites | 50 qps en plan Search; créditos prepago | 429 + `Retry-After`; WDQS para consultas acotadas; Action API ≤50 entidades/petición; sin SLA en el gratuito; dumps para volumen |
| Cobertura agencias España | Sin medición autorizada | Múltiples entidades españolas (P17) y por industria; cobertura real del nicho **no verificada** |

**Semilla factual vs evidencia de intención.** Wikidata entrega la **semilla factual** de una empresa: existencia, nombre, dominio/sitio (P856), industria (P452/P31), sede, tamaño y enlaces. NO entrega **evidencia de intención** (señales de compra: ofertas, vacantes, licitaciones/RFP, noticias recientes, crecimiento). El scoring del PRD pondera intención 40/100 y exige fuente y fecha: una semilla de Wikidata por sí sola **no alcanza el umbral** ni distingue intención de inferencia. Por tanto:

- **Semilla factual (Wikidata CC0):** puede poblar `Prospect` (nombre, dominio normalizado, industria) lícitamente sobre los datos cubiertos por CC0, dentro de los términos del servicio de acceso. Requiere una consulta acotada y verificación de cobertura del nicho.
- **Evidencia de intención:** Wikidata **no la provee**; sigue bloqueada igual que con Brave y exige una fuente adicional con derechos de uso del contenido enlazado.

**No-go del piloto si no cumple.** El Hunter del piloto requiere intención verificable (URL + fecha + evidencia). Wikidata solo cubre la semilla. Si la fuente de intención no cumple (licencia de persistencia + derechos de terceros + relevancia en España), **el piloto no se activa** y se mantiene en fixtures; no se relaja el criterio de evidencia para salvar la demo, ni se sustituye la intención por una semilla factual.

**Solo fixtures por ahora.** Ninguna de las dos fuentes se ha consultado en producción: sin clave de Brave y sin consulta SPARQL real. Los únicos datos autorizados para pruebas siguen siendo fixtures ficticios. Antes de usar Wikidata de verdad: consulta SPARQL acotada sobre el nicho, medir cobertura y relevancia en España, y registrar el resultado como evidencia en el ADR. Vías de acceso (sujetas a los términos y límites del servicio, **no autorizadas por CC0**): SPARQL en [query.wikidata.org/sparql](https://query.wikidata.org/sparql), búsqueda de entidades (`wbsearchentities`) y [Special:EntityData/Q???.json](https://www.wikidata.org/wiki/Special:EntityData).

## Acceso del worker y límites de seguridad

Según [IAM del backend](https://docs.aws.amazon.com/amplify/latest/userguide/security_iam_backend.html), una petición firmada con `amplifygen3:Connect` obtiene `service_role`: **omite RLS en toda la rama**, incluso en operaciones administrativas. Acotar el ARN reduce el alcance a una rama, no a una tabla, fila u organización. Una conexión directa como propietario tampoco resuelve esto.

- Flujo manual: validar sesión en servidor, actuar con token del usuario y RLS en la operación autorizada; no guardar ese token para reintentos ni usarlo como credencial permanente. Derivar organización desde identidad/membresía; no confiar en IDs de organización enviados por el cliente.
- Flujo sin usuario: no habilitar el scheduler hasta disponer de una **identidad genuinamente restringida** (controles de datos verificables: RLS efectiva por organización/ejecución que no pueda omitirse) **o** aprobar por escrito un **rol privilegiado**. Un rol IAM con `amplifygen3:Connect` por rama **no es una identidad restringida**: es `service_role`, omite RLS y es una opción privilegiada que solo se acepta por escrito. Si se acepta el rol privilegiado: Lambda privada, rol de ejecución propio en misma cuenta/región, permiso solo sobre ARN exacto de la rama, sin permisos de despliegue, sin URL pública ni credenciales en navegador. El rol del scheduler solo podrá invocar esa función. Separar entornos. Recibir un identificador de ejecución, cargar la campaña desde estado autorizado, comprobar organización, estado e idempotencia antes de escribir; sin SQL o filtros arbitrarios desde eventos o contenido web. Estas comprobaciones **no protegen la BD de un worker comprometido**.
- Validar payloads, tamaño, duración y concurrencia; credenciales solo en servidor, sin tokens, PII ni resultados en logs. No dar herramientas privilegiadas al modelo. Si se leen URLs en una fase posterior, limitar a HTTP(S) público y revalidar DNS/IP en cada salto. Pruebas pendientes: acceso cruzado y anónimo denegado, rol incorrecto/otra rama denegados y repetición sin duplicados. El emulador local no verifica firmas SigV4 como AWS: restringirlo a loopback; un éxito local no demuestra aislamiento IAM real.

## Identidad de ejecución y reintentos

**Decisión: la única ejecución autorizada hoy es manual y síncrona.** La inicia el usuario autenticado en su propia sesión; el proceso se identifica con el token de sesión de ese usuario y opera bajo RLS en cada operación. No existe una identidad de ejecución autónoma aprobada.

**Bloqueo de continuación diferida y reintentos.** No se guarda el token de sesión ni ninguna credencial para continuar o reintentar una ejecución en diferido (cola, scheduler, webhook, backfill o retry asíncrono). Un reintento o continuación sin usuario requiere, alternativamente:

1. una **identidad genuinamente restringida**, con controles de datos verificables (RLS efectiva que no pueda omitirse y que acote cada operación a la organización/ejecución autorizada), o
2. un **rol privilegiado** (`service_role` vía `amplifygen3:Connect`), **solo con aceptación expresa y por escrito del riesgo residual** por parte del fundador — un rol IAM por rama **no** es una identidad restringida.

Sin una de las dos, el fallo de una ejecución se devuelve al usuario y se reintenta manualmente en una nueva petición síncrona. **Ante un token de sesión expirado no se escala ni se reintenta con otra credencial**: se redirige al usuario a reautenticar y reiniciar manualmente. El scheduler permanece apagado hasta que exista esa identidad restringida o esa aceptación por escrito.

**Jamás escalar automáticamente.** La concurrencia queda en una ejecución a la vez. Cualquier aumento de concurrencia, volumen o servicios (SQS, Step Functions, más trabajadores) es una decisión explícita y aprobada, no una respuesta automática a la carga. Un error de cuota, un timeout o un pico **deniega** nuevas ejecuciones; no se auto-escala ni se encolan peticiones fuera del flujo síncrono.

## Presupuesto mensual de referencia (USD, antes de impuestos)

Hipótesis de piloto, no consumo observado: 30 días × 20 resultados/día = 600; hasta 10 búsquedas/día = 300 peticiones. Por resultado, **total entre todas las etapas y reintentos**, máximo 3.000 tokens de entrada y 1.000 de salida. Un worker diario, 1 GiB durante 120 s. Sin NAT Gateway, dominio de pago ni otros complementos. No se descuentan créditos promocionales.

| Partida | Cálculo mensual de referencia |
|---|---:|
| Hosting, auth y BD | Pro 20,00; Basic 0,00 solo para pruebas que toleren pausa y pérdida del punto de restauración |
| Búsqueda | 300 × 5/1.000 = 1,50 a tarifa Search publicada; **no incluye una licencia especial de almacenamiento**, cuyo coste no conocemos |
| IA | Ejemplo `gpt-4o-mini`, no selección de modelo: 1,8 M × 0,15 + 0,6 M × 0,60 = 0,63 |
| Recursos fuera del plan | Reserva provisional de 5,00 para Lambda, Scheduler, logs y secretos. Como referencia, 3.600 GB-s × 0,0000166667 ≈ 0,06 solo en duración Lambda; verificar tarifas regionales y uso compartido de la cuenta antes de activar. |
| **Total de referencia** | **27,13 con Pro**; **7,13 con Basic**. No es una cotización del piloto autorizado. |

Con doble volumen de búsqueda y tokens y la misma reserva: USD 29,26 en Pro. Si el precio contractual de la búsqueda reemplaza los USD 1,50, quedarían como máximo **USD 24,37/mes** para esa licencia y búsquedas con Pro para no superar USD 50 en el escenario base. No contratar si el coste total, incluidos impuestos aplicables y margen, no cabe. Gastar menos de USD 30 no es un problema. No depender de créditos ni asumir que la suscripción de programación paga la IA.

Antes de cada petición futura, reservar consultas y tokens máximos contra un contador diario/mensual persistente; incluir errores y reintentos. Limitar concurrencia a una ejecución y duración; denegar nuevas ejecuciones al agotar cuota, usar retención corta y muestreo de logs, sobreconsumo de Amplify apagado y alertas complementarias. Una alerta no es un límite de facturación; las reservas estimadas tampoco.

Fuentes tarifarias: [Brave](https://brave.com/search/api/), [OpenAI](https://platform.openai.com/docs/pricing), [AWS Lambda](https://aws.amazon.com/lambda/pricing/), [EventBridge](https://aws.amazon.com/eventbridge/pricing/) y [CloudWatch](https://aws.amazon.com/cloudwatch/pricing/). Revalidar precios y disponibilidad del modelo antes de comprometer gasto.
